"""Check the package 01 ledger against the pinned inventory tables."""

import csv
import json
import re
from pathlib import Path


COLUMNS = (
    "id", "baseline", "disposition", "decision", "role", "current_caller",
    "fixture", "successor_case", "expectation", "source", "qualification_target",
)


# Keep cases may refer back to their pinned baseline. Changed behavior and
# HTTP operations need an assertion that identifies the observable result.
GENERIC_ASSERTIONS = {
    "Verify the generated operation preserves the inventory access, result and failure semantics.",
    "Exercise the operation under the new resource contract; revalidate owned progress after reconnect.",
    "Run role and lease checks against the server projection; reject stale revisions and verify retry behavior.",
    "Exercise the operation for the job creator; deny a second bootstrap admin and preserve the durable job on retry.",
    "Exercise the attributed job as a second dataset admin and reject an admin from a different dataset.",
    "Check unsupported actions are absent from the released capability manifest and UI.",
}


# Non-HTTP retirement cases have a named source entry point or an ingress
# operation. HTTP entries are also sent to the production router by openapi.rs.
REMOVED_ENTRY_POINTS = {
    "AUTH-02": "apps/labello-wasm/src/config.rs",
    "AUTH-04": "crates/labello-ui/src/setup.rs",
    "AUTH-35": "crates/labello-ui/src/app/shortcuts.rs",
    "ADM-34": "GET /keybindings/legacy",
    "ASN-33": "POST /datasets/{dataset_id}/offline-sync",
    "CNV-27": "crates/labello-ui/src/missing_objects.rs",
    "CNV-28": "POST /datasets/{dataset_id}/images/{image_id}/missing-object-rejections",
    "REV-25": "POST /datasets/{dataset_id}/images/{image_id}/missing-object-rejections",
    "PRE-24": "POST /datasets/{dataset_id}/prelabel-browser-result",
    "CST-21": "crates/labello-ui/Cargo.toml",
    "CST-22": "crates/labello-client/src/demo.rs",
    "CST-23": "apps/egui-mcp-inspector/Cargo.toml",
    "CST-24": "GET /datasets/{dataset_id}/offline-bundle",
    "CST-25": "POST /datasets/{dataset_id}/offline-sync",
    "UX-07": "apps/labello-wasm/src/config.rs",
}


def check_presets(directory, root):
    rows = (directory / "presets.md").read_text(encoding="utf-8").splitlines()
    presets = []
    for row in rows:
        if not row.startswith("| `"):
            continue
        names, evidence = row.split("|")[1:3]
        presets.extend(re.findall(r"`([a-z-]+)`", names))
        for path in re.findall(r"`((?:e2e|src|crates)/[^`]+)`", evidence):
            base = root if path.startswith("crates/") else root / "apps/labello-web"
            if not (base / path).is_file():
                raise ValueError(f"Unknown preset evidence {path}")
    if len(presets) != 80 or len(set(presets)) != len(presets):
        raise ValueError("Expected 80 distinct inspector presets")
    catalog = root / "crates/labello-ui/src/inspector_presets.rs"
    if catalog.exists():
        native = set(re.findall(r'Self::\w+ => "([a-z-]+)"', catalog.read_text()))
        if native != set(presets):
            raise ValueError(f"Inspector presets differ: {sorted(native ^ set(presets))}")


def check():
    directory = Path(__file__).resolve().parent
    root = directory.parents[4]
    check_presets(directory, root)
    api = root / "crates/labello-api"
    paths = json.loads((api / "openapi.json").read_text())["paths"]
    operations = {
        f"{method.upper()} {path}": operation["operationId"]
        for path, methods in paths.items() for method, operation in methods.items()
    }
    legacy = set((api / "legacy-operations.txt").read_text().splitlines())
    retired = set((api / "retired-operations.txt").read_text().splitlines())
    if retired.intersection(legacy | operations.keys()):
        raise ValueError("A retired operation remains mounted")
    targets = set(operations.values()) | {"mounted-legacy", "WP44", "retired", "pending-consumer"}
    inventory = {}
    for report in sorted((directory.parent / "inventory").glob("*.md")):
        for line in report.read_text(encoding="utf-8").splitlines():
            match = re.match(r"^\| ([A-Z]+-\d+) \| ([^|]+) \|", line)
            if match:
                case, baseline = match.groups()
                if case in inventory:
                    raise ValueError(f"Duplicate inventory ID {case}")
                inventory[case] = baseline.strip().strip("`")

    defect_ids = {f"W02-D{number:02}" for number in range(1, 20)}
    witnesses = re.findall(
        r"^\| (W02-D\d+) \|", (directory / "defects.md").read_text(encoding="utf-8"), re.M
    )
    if sorted(witnesses) != sorted(defect_ids):
        raise ValueError("Expected one witness entry for each of D01 through D19")
    for case, entry in REMOVED_ENTRY_POINTS.items():
        if " " in entry:
            if entry not in retired:
                raise ValueError(f"{case} needs a production-route absence probe for {entry}")
        elif (root / entry).exists():
            raise ValueError(f"{case} still exposes {entry}")
    removed = set()
    referenced_witnesses = set()
    seen = set()
    with (directory / "parity.tsv").open(encoding="utf-8", newline="") as ledger:
        reader = csv.DictReader(ledger, delimiter="\t", quoting=csv.QUOTE_NONE)
        if tuple(reader.fieldnames or ()) != COLUMNS:
            raise ValueError(f"Expected ledger columns {COLUMNS}, got {reader.fieldnames}")
        for row in reader:
            case = row["id"]
            if case in seen or None in row or not all(value and value.strip() for value in row.values()):
                raise ValueError(f"Duplicate or incomplete row {case}")
            if row["disposition"] not in {"keep", "change", "drop", "defer"}:
                raise ValueError(f"Invalid disposition for {case}")
            assertion = row["expectation"].strip()
            baseline_only = assertion == "Match the inventory observation."
            if assertion in GENERIC_ASSERTIONS or (
                baseline_only and (row["disposition"] != "keep" or case.startswith("API-"))
            ):
                raise ValueError(f"Generic successor assertion for {case}")
            if inventory.get(case) != row["baseline"]:
                raise ValueError(f"Inventory observation differs for {case}")
            scope = row["qualification_target"].split()
            for target in scope:
                if target.startswith("web/"):
                    valid = (root / "apps/labello-web" / target[4:]).is_file()
                elif target.startswith("rust/"):
                    valid = (root / "crates" / target[5:]).is_file()
                else:
                    valid = target in targets
                if not valid:
                    raise ValueError(f"Unknown qualification target {target} in {case}")
            if case.startswith("API-"):
                route = row["baseline"].replace("{*file_path}", "{file_path}")
                registered = operations.get(route)
                if registered is None and route in legacy:
                    registered = "mounted-legacy"
                if route in retired:
                    registered = "retired"
                if registered != scope[0]:
                    raise ValueError(f"Review route registration for {case}: {route}")
            if row["disposition"] == "drop" and "retired" not in scope:
                raise ValueError(f"Review removal evidence for {case}")
            if row["disposition"] == "drop":
                removed.add(case)
            referenced_witnesses.update(
                ref for ref in row["successor_case"].split() if ref.startswith("W02-")
            )
            seen.add(case)
    if len(removed) != 36 or {case for case in removed if not case.startswith("API-")} != set(REMOVED_ENTRY_POINTS):
        raise ValueError("Expected 36 retirement cases, each with explicit evidence")
    if seen != inventory.keys():
        raise ValueError(f"Missing ledger entries {sorted(inventory.keys() - seen)}")
    if {case for case in seen if case.startswith("API-")} != {
        f"API-{number:03}" for number in range(1, 110)
    }:
        raise ValueError("Expected API-001 through API-109")
    if referenced_witnesses != defect_ids:
        raise ValueError("Defect witnesses and parity case references differ")
    print(f"Checked {len(seen)} inventory IDs, including 109 method/path rows, and 80 inspector presets.")


if __name__ == "__main__":
    check()
