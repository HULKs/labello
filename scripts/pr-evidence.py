"""Assemble PR evidence for a clean, verified checkout. Never runs supplied commands.

collect prints the draft path. Edit the JSON there or import a completed copy
with collect --input FILE. Keep the machine fields unchanged. Use redacted
single-line summaries only, never secrets, logs, request data or runtime data.
Fill behavior, ownership, regression, environment, browser, documentation,
risks, limitations and visual. For no visual change use "Not applicable" with
a reason. Other manual fields:
  acceptance        [{criterion, evidence}] (required)
  checks            [{command, result}] (additional manual results)
  visualEvidence    [{file, revision, caption, url, sha256}]
  reviewFindings    [{finding, status: open|fixed|deferred, evidence}]
  ci                {head, status: pending|success|failure|cancelled, url}
  independentReview {head, status: pending|passed|blocked, source}

Place synthetic captures under visual/ beside the draft. Use a basename, full
base or head SHA, caption with state/browser/viewport/DPR/zoom and direct HTTPS
link without credentials, query or fragment. Import computes omitted hashes.
validate checks consistency, not remote links, CI, review or completeness of
coverage. render validates and writes Markdown with unchecked handoff gates.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

from verify_run import clean_head, directory, receipt, require, write_json


NOTES = ("behavior", "ownership", "regression", "environment", "browser",
         "documentation", "risks", "limitations", "visual")


def draft(run):
    return {
        **run, **dict.fromkeys(NOTES, ""),
        "acceptance": [], "checks": [], "visualEvidence": [], "reviewFindings": [],
        "ci": {"head": run["head"], "status": "pending", "url": ""},
        "independentReview": {"head": run["head"], "status": "pending", "source": ""},
    }


def fields(obj, keys):
    require(isinstance(obj, dict) and set(obj) == set(keys),
            "expected fields " + ", ".join(sorted(keys)))


def summary(value, name):
    require(isinstance(value, str) and value.strip() and len(value) <= 1000 and value.isprintable(),
            f"{name} requires a short single-line summary")
    require(not re.search(r"://|(?:cookie|authorization|password|secret|token|csrf|idempotency-key)"
                          r"\s*[:=]|bearer\s+|github_pat_|gh[pousr]_", value, re.I),
            f"remove URLs or sensitive data from {name}")


def link(url):
    require(isinstance(url, str) and re.fullmatch(
        r"https://[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/[a-zA-Z0-9._~%/-]+", url),
        "provide a direct HTTPS link without credentials, query or fragment")


def artifact_hash(head, file):
    require(isinstance(file, str) and re.fullmatch(r"[\w-][\w.-]*\.(png|jpe?g|gif|webp|webm|mp4)", file),
            "expected a capture basename")
    folder = directory(head) / "visual"
    path = folder / file
    require(not folder.is_symlink() and not path.is_symlink() and path.is_file() and path.stat().st_size,
            "missing or unsafe visual artifact")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate(data, run, importing=False):
    fields(data, draft(run))
    require(all(data[k] == v for k, v in run.items()), "verification provenance mismatch")
    for key in NOTES:
        summary(data[key], key)
    for name, keys in (("acceptance", ("criterion", "evidence")), ("checks", ("command", "result")),
                       ("reviewFindings", ("finding", "status", "evidence"))):
        require(isinstance(data[name], list), f"expected an array for {name}")
        for item in data[name]:
            fields(item, keys)
            for key in keys:
                summary(item[key], key)
    require(data["acceptance"], "map at least one acceptance criterion to evidence")
    for finding in data["reviewFindings"]:
        require(finding["status"] in ("open", "fixed", "deferred"), "invalid finding status")

    captures = data["visualEvidence"]
    require(isinstance(captures, list), "expected an array for visualEvidence")
    for item in captures:
        require(isinstance(item, dict), "expected a visual artifact")
        digest = artifact_hash(run["head"], item.get("file"))
        if importing:
            item.setdefault("sha256", digest)
        fields(item, ("file", "revision", "caption", "url", "sha256"))
        require(item["sha256"] == digest, "capture hash mismatch")
        require(item["revision"] in (run["base"], run["head"]), "stale capture revision")
        summary(item["caption"], "caption")
        link(item["url"])
    if captures:
        require(any(c["revision"] == run["head"] for c in captures), "missing head capture")
    else:
        require(re.match(r"Not applicable\b.+\w", data["visual"], re.I),
                "provide captures or explain why visual evidence is Not applicable")

    ci, review = data["ci"], data["independentReview"]
    fields(ci, ("head", "status", "url"))
    fields(review, ("head", "status", "source"))
    require(ci["head"] == review["head"] == run["head"], "stale Testing or review head")
    require(ci["status"] in ("pending", "success", "failure", "cancelled"), "invalid Testing status")
    if ci["status"] != "pending" or ci["url"] != "":
        link(ci["url"])
    require(review["status"] in ("pending", "passed", "blocked"), "invalid review status")
    if review["status"] != "pending" or review["source"] != "":
        summary(review["source"], "independent review source")
    if review["status"] == "passed":
        require(not any(f["status"] == "open" for f in data["reviewFindings"]),
                "open finding conflicts with reported review pass")


def md(text):
    return re.sub(r"([\\`*_<>\[\]|])", r"\\\1", text)


def render(data):
    def section(title, *lines):
        print(f"## {title}\n")
        print(*lines, "", sep="\n")

    section("Behavior or contract", md(data["behavior"]))
    section("Production ownership path", md(data["ownership"]))
    section("Acceptance criteria and evidence", "| Acceptance criterion | Evidence |", "| --- | --- |",
            *(f"| {md(a['criterion'])} | {md(a['evidence'])} |" for a in data["acceptance"]))
    section("Regression protection", md(data["regression"]))
    section("Verification", f"Base `{data['base']}` · Head `{data['head']}`",
            f"Profiles {', '.join(data['profiles'])}", md(data["environment"]), "",
            *(f"- {md(c['command'])} — {c['result']} on `{c['head']}`" for c in data["verification"]),
            *(f"- Reported {md(c['command'])} — {md(c['result'])}" for c in data["checks"]))
    section("Visual or browser evidence", md(data["browser"]), "", md(data["visual"]), "",
            *(f"- [{md(c['caption'])}]({c['url']}) · `{c['revision']}` · SHA-256 `{c['sha256']}`"
              for c in data["visualEvidence"]))
    section("Documentation", md(data["documentation"]))
    section("Risks and omitted checks", md(data["risks"]), "", md(data["limitations"]),
            *(f"- {f['status']} — {md(f['finding'])} — {md(f['evidence'])}" for f in data["reviewFindings"]))
    template = Path(".github/pull_request_template.md").read_text()
    start = template.index("## Worktree integrity")
    print(template[start:])
    ci, review = data["ci"], data["independentReview"]
    testing = f"[{ci['status']}]({ci['url']})" if ci["url"] else ci["status"]
    print(f"Reported Testing {testing} · Independent review {review['status']} {md(review['source'])}")
    print("Manual reports only. Confirm both on the current head before handoff.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="action", required=True)
    collect = commands.add_parser("collect", help="create or locate the draft for this revision")
    collect.add_argument("--input", type=Path, help="validate and import a completed draft")
    commands.add_parser("validate", help="check the completed draft against Git and local files")
    commands.add_parser("render", help="validate and print PR Markdown")
    args = parser.parse_args()
    head = clean_head()
    run = receipt(head)
    path = directory(head) / "evidence.json"
    if args.action == "collect" and not args.input:
        if not path.exists():
            write_json(path, draft(run))
        else:
            data = json.loads(path.read_text())
            require(isinstance(data, dict) and all(data.get(k) == v for k, v in run.items()),
                    "stale draft, move it aside and collect again")
        print(path)
        return
    source = getattr(args, "input", None) or path
    require(source.is_file(), "missing draft, run collect first")
    data = json.loads(source.read_text())
    validate(data, run, args.action == "collect")
    if args.action == "collect":
        write_json(path, data)
        print(path)
    elif args.action == "render":
        render(data)
    else:
        print("Evidence consistent with local verification. Hosted checks and review require confirmation.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"evidence: {error}")
