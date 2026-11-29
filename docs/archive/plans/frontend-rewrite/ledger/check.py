"""Check the package 01 ledger against the pinned inventory tables."""

import csv
import re
from pathlib import Path


COLUMNS = (
    "id", "baseline", "disposition", "decision", "role", "current_caller",
    "fixture", "successor_case", "expectation", "source",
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


def check():
    directory = Path(__file__).resolve().parent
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
    print(f"Checked {len(seen)} inventory IDs, including 109 method/path rows.")


if __name__ == "__main__":
    check()
