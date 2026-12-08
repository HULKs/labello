import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


class VerificationPlan(unittest.TestCase):
    contract = "crates/labello-contract/api.d.ts"
    web = "apps/labello-web/src/main.ts"
    docs = "docs/verification.md"

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cmd("git", "init", "-q")
        script = self.root / "scripts/verify.sh"
        script.parent.mkdir()
        shutil.copy2(Path(__file__).with_name("verify.sh"), script)
        for path in (self.contract, self.web, self.docs):
            file = self.root / path
            file.parent.mkdir(parents=True)
            file.write_text(path)
        self.cmd("git", "add", ".")
        self.commit()
        self.cmd("git", "tag", "base")

    def cmd(self, *args):
        return subprocess.check_output(args, cwd=self.root, text=True).splitlines()

    def commit(self):
        self.cmd("git", "-c", "user.name=Tester", "-c", "user.email=test@example.org",
                 "commit", "-qm", "fixture")

    def assert_plan(self, *profiles, baseline, web):
        self.assertEqual(self.cmd("./scripts/verify.sh", "classify", "base"), list(profiles))
        self.assertEqual(self.cmd("./scripts/verify.sh", "ci", "base", "plan"),
                         [f"baseline={baseline}", f"web={web}"])
        # Locally, only docs/web-only changes defer the broad browser suites
        # to hosted Testing; any change that needs the baseline runs them.
        local_web = "none" if web == "false" else "full" if baseline == "true" else "static"
        self.assertEqual(self.cmd("./scripts/verify.sh", "plan", "base"),
                         [f"baseline={baseline}", f"web={local_web}"])

    def test_contract_deletion_and_web_edit(self):
        (self.root / self.contract).unlink()
        (self.root / self.web).write_text("changed")
        self.assert_plan("api", "web", baseline="true", web="true")

    def test_contract_moved_into_web(self):
        self.cmd("git", "mv", self.contract, self.web + ".new")
        self.assert_plan("api", "web", baseline="true", web="true")

    def test_web_moved_into_contract(self):
        destination = "crates/labello-contract/fixtures/web-example.md"
        (self.root / destination).parent.mkdir()
        self.cmd("git", "mv", self.web, destination)
        self.commit()
        self.assert_plan("api", "web", baseline="true", web="true")

    def test_contract_copied_into_web(self):
        shutil.copyfile(self.root / self.contract, self.root / (self.web + ".new"))
        self.cmd("git", "add", ".")
        self.commit()
        self.assert_plan("api", "web", baseline="true", web="true")

    def test_web_only(self):
        (self.root / self.web).write_text("changed")
        self.assert_plan("web", baseline="false", web="true")
        self.cmd("git", "rm", "-f", self.web)
        self.assert_plan("web", baseline="false", web="true")

    def test_docs_only(self):
        self.cmd("git", "rm", self.docs)
        self.commit()
        self.assert_plan("docs", baseline="false", web="false")
