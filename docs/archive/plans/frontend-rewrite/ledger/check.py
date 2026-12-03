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
    targets = set(operations.values()) | {"mounted-legacy", "WP44", "WP45", "pending-consumer"}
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
                if registered != scope[0]:
                    raise ValueError(f"Review route registration for {case}: {route}")
            if row["disposition"] == "drop" and "WP45" not in scope:
                raise ValueError(f"Review removal evidence for {case}")
            referenced_witnesses.update(
                ref for ref in row["successor_case"].split() if ref.startswith("W02-")
            )
            seen.add(case)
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
