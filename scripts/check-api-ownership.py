"""Check the API registration boundary from the repository root."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys


OWNER = Path("crates/labello-api/src/handlers/registration.rs")
# Lint attributes contain a comma-separated list of Rust paths. Read from
# each allow/expect token, including tokens nested in cfg_attr or a macro.
TOKEN = re.compile(r"\s+|//[^\n]*|/\*|(?:r#)?\w+|::|.", re.S)
BLOCK_COMMENT = re.compile(r"/\*|\*/")
LINT = re.compile(r"(?:^|,)clippy::disallowed_(?:methods|types)(?:,|$)")


def suppresses_registration_lint(source, offset):
    arguments = []
    opened = False
    while offset < len(source):
        token = TOKEN.match(source, offset)
        value = token.group()
        offset = token.end()
        if value == "/*":
            depth = 1
            for delimiter in BLOCK_COMMENT.finditer(source, offset):
                depth += 1 if delimiter.group() == "/*" else -1
                if depth == 0:
                    offset = delimiter.end()
                    break
            else:
                return False
        elif value.isspace() or value.startswith("//"):
            continue
        elif not opened:
            if value != "(":
                return False
            opened = True
        elif value == ")" or value == "=":
            # The optional reason string follows the lint list.
            return bool(LINT.search("".join(arguments)))
        elif value in {",", "::"} or value.removeprefix("r#").isidentifier():
            arguments.append(value.removeprefix("r#"))
        else:
            return False
    return False


def check_sources():
    files = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.rs"]
    )
    for name in files.split(b"\0"):
        path = Path(os.fsdecode(name))
        if not path.is_file() or path == OWNER:
            continue
        source = path.read_text()
        if "disallowed_" not in source:
            continue
        # Start at each candidate attribute name so slashes in a preceding Rust
        # string (for example a URL) cannot hide an attribute on the same line.
        for start in re.finditer(r"\b(?:allow|expect)\b", source):
            if suppresses_registration_lint(source, start.end()):
                line = source.count("\n", 0, start.start()) + 1
                yield f"{path}:{line}: API registration lint suppression outside {OWNER}"


def check_server():
    metadata = json.loads(subprocess.check_output(
        ["cargo", "metadata", "--locked", "--format-version", "1", "--no-deps"]
    ))
    server = next(p for p in metadata["packages"] if p["name"] == "labello-server")
    for dependency in server["dependencies"]:
        # Cargo reports the package name separately from any local alias.
        if dependency["name"] in {"axum", "tower", "tower-http", "hyper"}:
            yield f"labello-server directly depends on {dependency['name']}"


if __name__ == "__main__":
    errors = [*check_sources(), *check_server()]
    for error in errors:
        print(error, file=sys.stderr)
    sys.exit(bool(errors))
