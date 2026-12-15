import os
import re
import shutil
import subprocess
import tempfile
import textwrap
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

    def hosted_plan(self, target):
        return subprocess.check_output(
            ["./scripts/verify.sh", "ci", "base", "plan"], cwd=self.root, text=True,
            env={**os.environ, "GITHUB_BASE_REF": target}, stderr=subprocess.STDOUT,
        ).splitlines()

    def assert_plan(self, *profiles, baseline, web):
        self.assertEqual(self.cmd("./scripts/verify.sh", "classify", "base"), list(profiles))
        self.assertEqual(self.hosted_plan("integration"), [f"baseline={baseline}", f"web={web}"])
        self.assertEqual(self.hosted_plan("main"), ["baseline=true", "web=true"])
        # Locally, only docs/web-only changes defer the broad browser suites
        # to hosted Testing; any change that needs the baseline runs them.
        local_web = "none" if web == "false" else "full" if baseline == "true" else "static"
        self.assertEqual(self.cmd("./scripts/verify.sh", "plan", "base"),
                         [f"baseline={baseline}", f"web={local_web}"])

    def test_release_checks_the_approved_commit_before_building(self):
        path = Path(__file__).resolve().parents[1] / ".github/workflows/release.yml"
        workflow = path.read_text()
        identity = workflow.split("id: identity\n", 1)[1].split("\n      - name:", 1)[0]
        script = textwrap.dedent(identity.split("run: |\n", 1)[1])
        self.cmd("git", "branch", "-M", "main")
        self.cmd("git", "remote", "add", "origin", ".")
        approved, = self.cmd("git", "rev-parse", "HEAD")
        (self.root / self.docs).write_text("next main")
        self.cmd("git", "add", self.docs)
        self.commit()
        current, = self.cmd("git", "rev-parse", "HEAD")
        for pin, dispatched, ok in [
            (approved, current, False), (current, current, True), ("", current, True),
            (current[:7], current, False), (current, approved, False),
        ]:
            with self.subTest(pin=pin, dispatched=dispatched), tempfile.TemporaryDirectory() as tmp:
                output = Path(tmp) / "output"
                env = dict(os.environ, GITHUB_SHA=dispatched, GITHUB_OUTPUT=str(output),
                           VERSION="v2.0.0", APPROVED_COMMIT=pin)
                result = subprocess.run(["bash", "-e", "-c", script], cwd=self.root, env=env,
                                        capture_output=True)
                self.assertEqual(result.returncode == 0, ok)
                if ok:
                    self.assertEqual(output.read_text(), f"version=v2.0.0\nsource_commit={current}\n")
                else:
                    self.assertFalse(output.exists())
        self.assertIn("APPROVED_COMMIT: ${{ inputs.approved_commit }}", identity)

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

    def test_export_reader_font(self):
        font = self.root / "assets/fonts/inter/Inter-Regular.ttf"
        font.parent.mkdir(parents=True)
        font.write_text("fixture")
        self.cmd("git", "add", "assets")
        self.assert_plan("storage", baseline="true", web="false")

    def test_docs_only(self):
        self.cmd("git", "rm", self.docs)
        self.commit()
        self.assert_plan("docs", baseline="false", web="false")

    def test_main_plan_still_rejects_unclassified_paths(self):
        (self.root / "unexpected.bin").touch()
        with self.assertRaises(subprocess.CalledProcessError) as error:
            self.hosted_plan("main")
        self.assertIn("unclassified path: unexpected.bin", error.exception.output)

    def test_documentation_check_runs_on_every_pull_request(self):
        workflow = (Path(__file__).parents[1] / ".github/workflows/wiki.yml").read_text()
        self.assertIn("\n  pull_request:\n  push:\n", workflow)
        self.assertIn("name: Check documentation", workflow)
        self.assertIn("github.event_name != 'pull_request'", workflow)

    def test_plan_uses_checked_out_merge_when_event_base_is_stale(self):
        stale = self.cmd("git", "rev-parse", "HEAD")[0]
        self.cmd("git", "checkout", "-qb", "topic")
        self.cmd("git", "rm", "-q", self.docs)
        self.commit()
        self.cmd("git", "checkout", "-qb", "integration", stale)
        self.cmd("git", "rm", "-q", self.web)
        self.commit()
        self.cmd("git", "-c", "user.name=Tester", "-c", "user.email=test@example.org",
                 "merge", "-q", "--no-edit", "topic")

        workflow = (Path(__file__).parents[1] / ".github/workflows/ci.yml").read_text()
        plan = workflow.split("\n  plan:\n")[1].split("\n  formatting:\n")[0]
        depth = re.search(r"fetch-depth: (\d+)", plan).group(1)
        script = textwrap.dedent(plan.split("id: plan\n")[1].split("run: |\n")[1])
        with tempfile.TemporaryDirectory() as temp:
            checkout = Path(temp) / "checkout"
            self.cmd("git", "clone", "-q", "--depth", depth, "--no-tags",
                     self.root.as_uri(), str(checkout))
            output = Path(temp) / "outputs"
            subprocess.run(["bash", "-e", "-c", script], cwd=checkout, check=True,
                           env={**os.environ, "CI_BASE_SHA": stale, "GITHUB_BASE_REF": "integration",
                                "GITHUB_OUTPUT": str(output)})
            # Only the topic's docs deletion belongs to the PR, not the base's web deletion.
            self.assertEqual(output.read_text().splitlines(), ["baseline=false", "web=false"])

    def web_stage(self, stage, fail=""):
        # Exercise the actual dispatch and wait logic without building in the audit job.
        # Build and browser setup write to stdout concurrently. Record invocations
        # separately from shell tracing, including calls that return a failure.
        calls = Path(tempfile.mkdtemp(dir=self.root))
        for tool in ("npm", "npx", "cargo", "frozen-reader.sh"):
            stub = self.root / "scripts" / tool
            stub.write_text("""#!/bin/bash
echo "${0##*/} $*" >> "$CALLS/${0##*/}"
if [[ "${0##*/} $*" == "$FAIL"* && -n "$FAIL" ]]; then exit 42; fi
""")
            stub.chmod(0o755)
        result = subprocess.run(
            ["./scripts/verify.sh", "ci", "base", "web-" + stage],
            cwd=self.root, text=True, capture_output=True,
            env={**os.environ, "PATH": f"{self.root}/scripts:{os.environ['PATH']}",
                 "FAIL": fail, "CALLS": str(calls)},
        )
        self.invocations = [line for path in calls.iterdir() for line in path.read_text().splitlines()]
        return result

    def test_web_matrix_runs_each_check_and_shard_once(self):
        workflow = (Path(__file__).parents[1] / ".github/workflows/ci.yml").read_text()
        web = workflow.split("\n  web:\n")[1].split("\n  testing:\n")[0]
        self.assertIn("fail-fast: false", web)
        self.assertIn("WEB_STAGE: ${{ matrix.stage }}", web)
        self.assertNotIn("continue-on-error", web)
        stages = re.search(r"stage: \[([^\]]+)\]", web).group(1).split(", ")
        commands = []
        for stage in stages:
            result = self.web_stage(stage)
            self.assertEqual(result.returncode, 0, result.stderr)
            lines = self.invocations
            self.assertIn("npm ci", lines)
            if stage != "lint":
                self.assertIn("npx playwright install chromium", lines)
            self.assertEqual("frozen-reader.sh --ci" in lines, stage.startswith("live-"))
            self.assertEqual(any(line.startswith("cargo build --locked ") for line in lines),
                             stage.startswith("live-"))
            commands.extend(line for line in lines if line.startswith("npm run "))
        self.assertCountEqual(commands, [
            "npm run check", "npm run lint", "npm run test:unit",
            "npm run build", "npm run check:bundle",
            *(f"npm run test:e2e -- --fully-parallel --shard={i}/5" for i in range(1, 6)),
            *(f"npm run test:e2e:live -- --shard={i}/3" for i in range(1, 4)),
        ])

    def test_parallel_build_and_install_record_each_invocation(self):
        for _ in range(10):
            result = self.web_stage("live-1")
            self.assertEqual(result.returncode, 0, result.stderr)
            for command in ("frozen-reader.sh --ci", "npm ci", "npx playwright install chromium",
                            "npm run test:e2e:live -- --shard=1/3"):
                self.assertEqual(self.invocations.count(command), 1, self.invocations)
            self.assertEqual(sum(call.startswith("cargo build --locked ")
                                 for call in self.invocations), 1)

    def test_live_build_failure_blocks_browser_and_fails_stage(self):
        for fail in ("frozen-reader.sh", "cargo build"):
            result = self.web_stage("live-1", fail)
            self.assertEqual(result.returncode, 42, result.stderr)
            self.assertFalse(any(call.startswith("npm run test:e2e:live")
                                 for call in self.invocations))

    def test_browser_failure_and_invalid_shard_fail_closed(self):
        self.assertEqual(self.web_stage("live-1", "npm ci").returncode, 42)
        self.assertEqual(self.web_stage("scenarios-1", "npm run test:e2e").returncode, 42)
        self.assertEqual(self.web_stage("live-4").returncode, 2)

    def test_testing_requires_success_from_the_whole_selected_matrix(self):
        workflow = (Path(__file__).parents[1] / ".github/workflows/ci.yml").read_text()
        gate = workflow.split("\n  testing:\n")[1]
        self.assertIn("WEB_RESULT: ${{ needs.web.result }}", gate)
        script = gate.split("run: |\n")[1]
        env = dict(PLAN_RESULT="success", BASELINE_REQUIRED="false", FORMATTING_RESULT="skipped",
                   CLIPPY_RESULT="skipped", WORKSPACE_TESTS_RESULT="skipped", DOCTESTS_RESULT="skipped")
        for required in ("true", "false"):
            for result in ("success", "failure", "skipped", "cancelled"):
                with self.subTest(required=required, result=result):
                    run = subprocess.run(["bash", "-e", "-c", script], capture_output=True,
                                         env=dict(env, WEB_REQUIRED=required, WEB_RESULT=result))
                    expected = "success" if required == "true" else "skipped"
                    self.assertEqual(run.returncode == 0, result == expected)


class DeploymentRequest(unittest.TestCase):
    def test_only_validated_release_identity_reaches_production_approval(self):
        path = Path(__file__).resolve().parents[1] / ".github/workflows/deploy.yml"
        validation, deploy = path.read_text().split("\n  deploy:\n")
        self.assertIn("runs-on: ubuntu-latest", validation)
        self.assertIn("permissions: {}", validation)
        self.assertNotIn("environment: production", validation)
        self.assertIn("needs: identity", deploy)
        self.assertIn("environment: production", deploy)
        self.assertNotIn("github.event.client_payload", deploy)
        self.assertIn("name: Deploy ${{ needs.identity.outputs.tag }} at "
                      "${{ needs.identity.outputs.commit }}", deploy)
        for key, variable in (("tag", "RELEASE_TAG"), ("commit", "SOURCE_COMMIT")):
            self.assertIn(key + ": ${{ steps.validate.outputs." + key + " }}", validation)
            self.assertIn(variable + ": ${{ needs.identity.outputs." + key + " }}", deploy)

        script = textwrap.dedent(validation.split("run: |\n", 1)[1])
        commit = "a" * 40
        for tag, sha, ok in [
            ("v2.0.0", commit, True), ("v02.0.0", commit, False),
            ("v2.0.0-rc.1", commit, False), ("v2.0.0\nother", commit, False),
            ("v2.0.0", commit[:7], False), ("v2.0.0", commit.upper(), False),
        ]:
            with self.subTest(tag=tag, sha=sha), tempfile.TemporaryDirectory() as tmp:
                output = Path(tmp) / "output"
                summary = Path(tmp) / "summary"
                env = dict(RELEASE_TAG=tag, SOURCE_COMMIT=sha,
                           GITHUB_OUTPUT=str(output), GITHUB_STEP_SUMMARY=str(summary))
                result = subprocess.run(["bash", "-e", "-c", script], env=env, capture_output=True)
                self.assertEqual(result.returncode == 0, ok)
                if ok:
                    self.assertEqual(output.read_text(), f"tag={tag}\ncommit={sha}\n")
                    self.assertIn(tag, summary.read_text())
                    self.assertIn(sha, summary.read_text())
                else:
                    self.assertFalse(output.exists() or summary.exists())
