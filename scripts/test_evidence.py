"""Integration tests with real Git history and disposable check executables."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class Evidence(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.org")
        scripts = self.root / "scripts"
        scripts.mkdir()
        for name in ("verify.sh", "verify_run.py", "pr-evidence.py"):
            shutil.copy2(Path(__file__).with_name(name), scripts)
        # Keep the actual dispatch, classification, lock and error handling.
        # Avoid recursively invoking the audit suite in its own fixture.
        verify = scripts / "verify.sh"
        verify.write_text(verify.read_text().replace("audit() {", "audit() {\n    run stub audit\n    return"))
        for tool in ("stub", "npm", "npx", "cargo"):
            path = scripts / tool
            path.write_text("""#!/bin/bash
echo "${0##*/} $*" >> "$(git rev-parse --absolute-git-dir)/calls"
if [[ "$1 $2" == "run test:e2e"* ]]; then
    flock -n "$(git rev-parse --absolute-git-dir)/labello-browser-suite.lock" true && exit 57
fi
if [[ -n "$FAIL" && "$*" == *"$FAIL"* ]]; then exit 42; fi
if [[ -n "$DIRTY" ]]; then touch dirty.md; fi
""")
            path.chmod(0o755)
        template = Path(".github/pull_request_template.md")
        self.put(template, (Path(__file__).parents[1] / template).read_text())
        self.put("README.md", "old")
        self.put("apps/labello-web/e2e/review.e2e.ts", "original")
        self.base = self.commit()
        self.git("tag", "base")
        self.put("README.md", "changed")
        self.first = self.commit()

    def put(self, path, text):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)

    def git(self, *args):
        return subprocess.check_output(["git", *args], text=True, cwd=self.root).strip()

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def verify(self, *args, success=True, **env):
        result = subprocess.run(["./scripts/verify.sh", *args], text=True, cwd=self.root,
                                capture_output=True, env={**os.environ, **env,
                                "PATH": f"{self.root}/scripts:{os.environ['PATH']}"})
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        return result.stdout.strip()

    def test_only_clean_success_issues_baselines(self):
        self.verify("evidence", success=False)
        self.verify("changed", "base", success=False, FAIL="audit")
        self.verify("evidence", success=False)
        self.verify("changed", "base", success=False, DIRTY="1")
        self.verify("changed", "base")  # Dirty checks still work.
        (self.root / "dirty.md").unlink()
        self.verify("evidence", success=False)
        self.verify("changed", "base")
        self.verify("evidence")
        self.verify("changed", "base", success=False, FAIL="audit")
        self.verify("evidence", success=False)

    def test_docs_delta_requires_real_stable_baseline_and_disallows_chaining(self):
        self.verify("changed", "base")
        self.put("docs/guide.md", "added")
        self.verify("delta", self.first, success=False)
        second = self.commit()
        self.verify("delta", self.base, success=False)
        self.verify("delta", self.first[:10], success=False)
        self.verify("delta", self.first)
        data = json.loads(Path(self.verify("evidence")).read_text())
        self.assertEqual([c["head"] for c in data["verification"]], [self.first, second, second])
        self.assertEqual(data["verification"][-1]["command"], "./scripts/verify.sh docs")
        self.put("docs/guide.md", "edited")
        self.commit()
        self.verify("delta", second, success=False)
        self.git("tag", "-f", "base", self.first)
        self.verify("delta", self.first, success=False)

    def test_delta_rejects_movement_unknown_paths_and_non_ancestors(self):
        self.verify("changed", "base")
        self.git("mv", "README.md", "CONTRIBUTING.md")
        self.commit()
        self.verify("delta", self.first, success=False)
        self.git("mv", "CONTRIBUTING.md", "README.md")
        self.put("unknown", "unknown")
        self.commit()
        self.verify("delta", self.first, success=False)
        self.git("checkout", "--detach", "-q", self.base)
        self.put("README.md", "diverged")
        self.commit()
        self.verify("delta", self.first, success=False)

    def test_delta_rejects_deletion_copy_and_symlink(self):
        self.verify("changed", "base")
        for change in ("delete", "copy", "replace", "link"):
            with self.subTest(change=change):
                self.git("checkout", "--detach", "-q", self.first)
                if change in ("delete", "replace"):
                    (self.root / "README.md").unlink()
                if change == "copy":
                    self.put("CONTRIBUTING.md", "changed")
                if change in ("replace", "link"):
                    file = "README.md" if change == "replace" else "CONTRIBUTING.md"
                    (self.root / file).symlink_to("scripts/verify.sh")
                self.commit()
                self.verify("delta", self.first, success=False)
                self.verify("evidence", success=False)

    def test_delta_rejects_non_regular_git_modes(self):
        self.verify("changed", "base")
        self.git("config", "core.symlinks", "false")
        for mode, oid in (("120000", self.git("rev-parse", "HEAD:README.md")),
                          ("160000", self.first)):
            with self.subTest(mode=mode):
                self.git("checkout", "--detach", "-q", self.first)
                path = "docs/archive/linked.md"
                self.git("update-index", "--add", "--cacheinfo", f"{mode},{oid},{path}")
                self.git("checkout-index", "-f", "--", path)
                self.git("commit", "-qm", "unsupported entry")
                self.assertEqual(self.git("status", "--porcelain"), "")
                self.assertEqual((self.root / path).is_file(), mode == "120000")
                self.verify("delta", self.first, success=False)
                self.verify("evidence", success=False)

    def test_failed_revision_expression_rerun_invalidates_prior_evidence(self):
        path, data = self.completed()
        path.write_text(json.dumps(data))
        self.verify("evidence", "validate")
        self.assertEqual(self.git("rev-parse", "HEAD^"), self.base)
        self.verify("changed", "HEAD^", success=False, FAIL="audit")
        self.verify("evidence", "validate", success=False)
        self.verify("evidence", "render", success=False)

    def test_schema_version_must_be_an_integer(self):
        path, data = self.completed()
        path.write_text(json.dumps(data))
        for file in (path, path.with_name("verification.json")):
            original = file.read_text()
            for version in (True, 1.0):
                with self.subTest(file=file.name, version=version):
                    file.write_text(json.dumps({**json.loads(original), "version": version}))
                    self.verify("evidence", "validate", success=False)
                    self.verify("evidence", "collect", success=False)
            file.write_text(original)

    def test_edited_receipt_cannot_choose_commands(self):
        self.verify("changed", "base")
        path = Path(self.verify("evidence")).with_name("verification.json")
        data = json.loads(path.read_text())
        data["verification"][0]["command"] = "touch unexpected"
        path.write_text(json.dumps(data))
        self.put("docs/guide.md", "added")
        self.commit()
        self.verify("delta", self.first, success=False)
        self.assertFalse((self.root / "unexpected").exists())

    @unittest.skipUnless(shutil.which("flock"), "browser serialization requires flock")
    def test_delta_spec_filters_run_individually_under_lock(self):
        self.verify("changed", "base")
        self.put("docs/guide.md", "also changed")
        self.put("apps/labello-web/e2e/review.e2e.ts", "new")
        self.put("apps/labello-web/e2e/live/review.live.ts", "live")
        self.commit()
        self.verify("delta", self.first, success=False, FAIL="test:e2e:live")
        self.verify("evidence", success=False)
        calls = self.root / ".git/calls"
        calls.unlink()
        self.verify("delta", self.first)
        commands = calls.read_text().splitlines()
        self.assertEqual(commands[:5], ["stub audit", "npm ci", "npm run check", "npm run lint",
                                       "npx playwright install chromium"])
        self.assertEqual([c for c in commands if c.startswith("npm run test")], [
            r"npm run test:e2e:live -- --forbid-only /e2e/live/review\.live\.ts$",
            r"npm run test:e2e -- --forbid-only /e2e/review\.e2e\.ts$",
        ])
        self.verify("evidence")

    def test_application_falls_back_to_original_base(self):
        self.verify("changed", "base")
        self.put("apps/labello-web/src/main.ts", "app")
        self.commit()
        self.assertIn("journeys", self.verify("delta", self.first))
        data = json.loads(Path(self.verify("evidence")).read_text())
        self.assertEqual(data["base"], self.base)
        self.assertEqual(data["profiles"], ["docs", "web"])
        self.assertIn("npm run check:bundle", (self.root / ".git/calls").read_text())

    def completed(self):
        self.verify("changed", "base")
        path = Path(self.verify("evidence"))
        self.verify("evidence", "validate", success=False)
        data = json.loads(path.read_text())
        for key in ("behavior", "ownership", "documentation", "environment", "regression",
                    "browser", "limitations", "risks"):
            data[key] = "Example"
        data["acceptance"] = [{"criterion": "one | two", "evidence": "tested"}]
        data["visual"] = "Not applicable for documentation"
        return path, data

    def test_template_and_provenance(self):
        path, data = self.completed()
        data["checks"] = [{"command": "touch unexpected", "result": "not run"}]
        path.write_text(json.dumps(data))
        text = self.verify("evidence", "render")
        self.assertIn(r"one \| two", text)
        self.assertNotIn("[x]", text)
        self.assertFalse((self.root / "unexpected").exists())
        for line in (self.root / ".github/pull_request_template.md").read_text().splitlines():
            if line.startswith("## "):
                self.assertIn(line, text)
        for key, bad in (("ci", {**data["ci"], "head": self.base}), ("profiles", ["web"]),
                         ("independentReview", {**data["independentReview"], "status": "passed"}),
                         ("verification", []), ("acceptance", []), ("logs", "text"),
                         ("risks", "multiline\ntext")):
            with self.subTest(key=key):
                path.write_text(json.dumps({**data, key: bad}))
                self.verify("evidence", "render", success=False)
        path.write_text(json.dumps(data))
        self.put("docs/guide.md", "updated")
        self.commit()
        self.verify("evidence", "validate", success=False)

    def test_capture_import_hash_link_and_revision(self):
        path, data = self.completed()
        capture = path.parent / "visual/example.png"
        self.put(capture, "synthetic")
        item = {"file": "example.png", "revision": self.first, "caption": "Chromium 800x600 1x 100%",
                "url": "https://example.org/capture.png"}
        data.update(visual="New screen", visualEvidence=[item])
        path.write_text(json.dumps(data))
        self.verify("evidence", "collect", "--input", path)
        self.assertIn("SHA-256", self.verify("evidence", "render"))
        saved = json.loads(path.read_text())
        for key, bad in (("file", "../example.png"), ("url", "https://example.org/view?query"),
                         ("revision", self.base), ("revision", "0" * 40)):
            path.write_text(json.dumps({**saved, "visualEvidence": [{**saved["visualEvidence"][0], key: bad}]}))
            self.verify("evidence", "validate", success=False)
        path.write_text(json.dumps(saved))
        capture.write_text("changed")
        self.verify("evidence", "validate", success=False)
