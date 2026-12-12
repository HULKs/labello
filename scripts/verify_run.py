"""Run verification and retain only successful, reproducible command selections."""

import argparse
import json
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile


VERIFY = "./scripts/verify.sh"
SPEC = re.compile(r"apps/labello-web/e2e/(?:[\w-]+\.e2e|live/[\w-]+\.live)\.ts", re.ASCII)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def git(*args):
    return output("git", *args)


def full_id(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", value)


def directory(head):
    require(full_id(head), "expected a full commit ID")
    return Path(git("rev-parse", "--absolute-git-dir")) / "labello-evidence" / head


def read_record(path):
    data = json.loads(path.read_text())
    require(isinstance(data, dict) and type(data.get("version")) is int and data["version"] == 1,
            "unsupported verification schema version")
    return data


def write_json(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as file:
        json.dump(data, file, indent=2)
        file.write("\n")
    Path(file.name).replace(path)


def clean_head():
    head = git("rev-parse", "HEAD")
    require(not git("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"),
            "verification evidence requires a clean checkout")
    return head


def base_id(ref):
    require(isinstance(ref, str) and (full_id(ref) or ref.startswith("refs/")),
            "expected a full comparison SHA or ref")
    if not full_id(ref):
        git("check-ref-format", ref)
    return git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")


def check(head, *args):
    return {"head": head, "command": shlex.join([VERIFY, *args]), "result": "passed"}


def canonical(ref, head):
    base = base_id(ref)
    return {
        "version": 1, "baseRef": ref, "base": base, "head": head,
        "mergeBase": git("merge-base", base, head),
        "profiles": output(VERIFY, "_profiles", base, head).splitlines(),
        "verification": [check(head, "changed", ref)],
    }


def delta_commands(previous, head):
    require(full_id(previous) and previous != head, "expected a distinct full baseline SHA")
    require(git("merge-base", previous, head) == previous, "baseline is not an ancestor")
    # Classify the delta as well as the entire PR, even if a path disappeared
    # from the final PR diff. Never narrow a move, copy, deletion or type change.
    output(VERIFY, "_profiles", previous, head)
    changes = iter(subprocess.check_output([
        "git", "diff", "-z", "--raw", "-M", "-C", "--find-copies-harder", "--ignore-submodules=none",
        previous, head, "--",
    ]).split(b"\0")[:-1])
    paths = []
    for header in changes:
        _, mode, _, _, status = header.split()
        require(status in (b"A", b"M"), "path movement, deletion or type change requires changed")
        path = next(changes).decode()
        # With core.symlinks=false a committed symlink appears as ordinary text.
        require(mode in (b"100644", b"100755") and stat.S_ISREG(Path(path).lstat().st_mode),
                "delta requires regular files in Git and the checkout")
        paths.append(path)
    require(paths, "empty delta, run changed")
    non_docs = [p for p in paths if p not in ("README.md", "CONTRIBUTING.md")
                and not (p.startswith("docs/") and p.endswith(".md"))]
    if not non_docs:
        return [("docs",)]
    if all(SPEC.fullmatch(p) for p in non_docs):
        commands = [("_delta-web",)]
        for path in non_docs:
            suite = "live" if path.endswith(".live.ts") else "scenarios"
            # Playwright file arguments are regexes. Run separately so a
            # missing match cannot hide behind another passing spec.
            pattern = "/" + re.escape(path.removeprefix("apps/labello-web/")) + "$"
            commands.append(("browser", suite, "--forbid-only", pattern))
        return commands
    return []


def delta_plan(previous, head):
    commands = delta_commands(previous, head)
    baseline = receipt(previous, canonical_only=True)
    current = canonical(baseline["baseRef"], head)
    require(current["mergeBase"] == baseline["mergeBase"], "merge base changed, run changed")
    if commands:
        current["previous"] = previous
        current["verification"] = [
            *baseline["verification"], check(head, "delta", previous),
            *(check(head, *c) for c in commands),
        ]
    return current, commands


def receipt(head, canonical_only=False):
    path = directory(head) / "verification.json"
    require(path.is_file(), "missing successful verification for this revision, run changed")
    data = read_record(path)
    if "previous" in data:
        require(not canonical_only, "delta requires a canonical changed baseline")
        expected, _ = delta_plan(data["previous"], head)
    else:
        expected = canonical(data.get("baseRef"), head)
    require(data == expected, "stale or invalid verification receipt, rerun changed")
    return expected


def run_changed(base):
    # Dirty worktrees and revision expressions still get the normal checks.
    # Run the existing Bash stage directly, with no tee or log capture.
    try:
        head = clean_head()
        # Even a revision expression that cannot issue a receipt starts a new run.
        path = directory(head) / "verification.json"
        path.unlink(missing_ok=True)
        ref = base if full_id(base) else git("rev-parse", "--verify", "--symbolic-full-name",
                                             "--end-of-options", base)
        pinned = base_id(ref)
    except (ValueError, subprocess.CalledProcessError):
        print("No baseline recorded. Use a clean checkout and a named ref or full SHA.", file=sys.stderr)
        subprocess.run([VERIFY, "_changed", base], check=True)
        return
    subprocess.run([VERIFY, "_changed", pinned], check=True)
    record = canonical(ref, head)
    require(clean_head() == head and record["base"] == pinned == base_id(ref),
            "head or comparison base moved during verification")
    write_json(path, record)


def run_delta(previous):
    head = clean_head()
    record, commands = delta_plan(previous, head)
    if not commands:
        print("Running changed on the original base. Additionally run and document relevant "
              "journeys, production regressions and profile-specific manual checks.", flush=True)
        subprocess.run([VERIFY, "changed", record["baseRef"]], check=True)
        require(clean_head() == head and receipt(head) == record, "comparison changed during verification")
    else:
        path = directory(head) / "verification.json"
        path.unlink(missing_ok=True)
        if any(c[0] == "browser" for c in commands):
            require(shutil.which("flock"), "focused delta requires flock")
        for command in commands:
            subprocess.run([VERIFY, *command], check=True)
        require(clean_head() == head and delta_plan(previous, head)[0] == record,
                "comparison changed during verification")
        write_json(path, record)
    print("Complete the full PR's manual evidence, hosted Testing and independent review.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["changed", "delta"])
    parser.add_argument("revision", help="comparison base for changed, full verified head SHA for delta")
    args = parser.parse_args()
    try:
        (run_changed if args.command == "changed" else run_delta)(args.revision)
    except subprocess.CalledProcessError as error:
        sys.exit(error.returncode)
    except (ValueError, OSError) as error:
        sys.exit(f"verification: {error}")
