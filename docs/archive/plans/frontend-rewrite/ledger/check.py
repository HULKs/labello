"""Check the package 01 ledger against the pinned inventory tables."""

import csv
import re
from pathlib import Path


COLUMNS = (
    "id", "baseline", "disposition", "decision", "role", "current_caller",
    "fixture", "successor_case", "expectation", "source",
)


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

    seen = set()
    with (directory / "parity.tsv").open(encoding="utf-8", newline="") as ledger:
        reader = csv.DictReader(ledger, delimiter="\t", quoting=csv.QUOTE_NONE)
        if tuple(reader.fieldnames or ()) != COLUMNS:
            raise ValueError(f"Expected ledger columns {COLUMNS}, got {reader.fieldnames}")
        for row in reader:
            case = row["id"]
            if case in seen or not all(row.values()) or None in row:
                raise ValueError(f"Duplicate or incomplete row {case}")
            if row["disposition"] not in {"keep", "change", "drop", "defer"}:
                raise ValueError(f"Invalid disposition for {case}")
            if inventory.get(case) != row["baseline"]:
                raise ValueError(f"Inventory observation differs for {case}")
            seen.add(case)
    if seen != inventory.keys():
        raise ValueError(f"Missing ledger entries {sorted(inventory.keys() - seen)}")
    if {case for case in seen if case.startswith("API-")} != {
        f"API-{number:03}" for number in range(1, 110)
    }:
        raise ValueError("Expected API-001 through API-109")
    print(f"Checked {len(seen)} inventory IDs, including 109 method/path rows.")


if __name__ == "__main__":
    check()
