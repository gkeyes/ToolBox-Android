import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("tbx", ROOT / "scripts/ci/tbx.py")
tbx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tbx)


class TbxScopeTest(unittest.TestCase):
    def test_version_only(self):
        a = {"version": "1.0.0", "packages": {"": {"version": "1.0.0"}, "node_modules/a": {"version": "2"}}}
        b = json.loads(json.dumps(a))
        b["version"] = b["packages"][""]["version"] = "1.0.1"
        self.assertTrue(tbx.version_metadata_only(json.dumps(a), json.dumps(b)))
        b["packages"]["node_modules/a"]["version"] = "3"
        self.assertFalse(tbx.version_metadata_only(json.dumps(a), json.dumps(b)))

    def test_css_scope(self):
        result = tbx.selected_tests("nextflux", ["examples/nextflux/src/design/reader.css"], "", False)
        self.assertFalse(result["full_tests"])
        self.assertEqual("", result["unit_test_filter"])
        self.assertIn("test/browser/startup.spec.js", result["browser_test_filter"])
        self.assertNotIn("media-compat", result["browser_test_filter"])

    def test_dependency_change_stays_full(self):
        self.assertTrue(tbx.selected_tests("nextflux", ["examples/nextflux/package-lock.json"], "", False)["full_tests"])

    def test_unknown_source_keeps_all_cases(self):
        result = tbx.selected_tests("nextflux", ["examples/nextflux/src/unknown.js"], "", False)
        self.assertIn("media-compat", result["browser_test_filter"])
        self.assertTrue(result["unit_test_filter"])

    def test_targeted_nextflux_source_narrows_browser_specs(self):
        board = tbx.selected_tests("nextflux", ["examples/nextflux/src/toolbox/board/board.js"], "", False)
        self.assertFalse(board["full_tests"])
        self.assertTrue(board["unit_test_filter"])
        self.assertEqual("test/browser/board.spec.js,test/browser/interval-board.spec.js", board["browser_test_filter"])

        cache = tbx.selected_tests("nextflux", ["examples/nextflux/src/toolbox/native-cache.js"], "", False)
        self.assertEqual(
            "test/browser/packaged-startup.spec.js,test/browser/startup.spec.js,test/browser/today.spec.js",
            cache["browser_test_filter"],
        )

        fixture = tbx.selected_tests("nextflux", ["examples/nextflux/test/browser/fixtures/controls-state.js"], "", False)
        self.assertEqual("", fixture["unit_test_filter"])
        self.assertEqual("test/browser/controls.spec.js", fixture["browser_test_filter"])

        ui = tbx.selected_tests("nextflux", ["examples/nextflux/src/ui/ListView.jsx"], "", False)
        self.assertFalse(ui["full_tests"])
        self.assertTrue(ui["unit_test_filter"])
        self.assertEqual(
            "test/browser/new-ui-gestures.spec.js,test/browser/new-ui-hig.spec.js,test/browser/new-ui-icons.spec.js,"
            "test/browser/new-ui-smoke.spec.js,test/browser/new-ui-sync.spec.js",
            ui["browser_test_filter"],
        )

        reading = tbx.selected_tests("nextflux", ["examples/nextflux/src/reading/fulltext.mjs"], "", False)
        self.assertFalse(reading["full_tests"])
        self.assertTrue(reading["unit_test_filter"])
        self.assertEqual(
            "test/browser/new-ui-gestures.spec.js,test/browser/new-ui-hig.spec.js,test/browser/new-ui-icons.spec.js,"
            "test/browser/new-ui-smoke.spec.js,test/browser/new-ui-sync.spec.js",
            reading["browser_test_filter"],
        )

        media = tbx.selected_tests("nextflux", ["examples/nextflux/src/reading/media/proxy.js"], "", False)
        self.assertEqual("test/browser/media-compat.spec.js", media["browser_test_filter"])
        handlers = tbx.selected_tests("nextflux", ["examples/nextflux/src/handlers/articleHandlers.js"], "", False)
        self.assertFalse(handlers["full_tests"])
        self.assertTrue(handlers["unit_test_filter"])
        self.assertEqual(
            "test/browser/new-ui-gestures.spec.js,test/browser/new-ui-hig.spec.js,test/browser/new-ui-icons.spec.js,"
            "test/browser/new-ui-smoke.spec.js,test/browser/new-ui-sync.spec.js",
            handlers["browser_test_filter"],
        )


    def test_nextflux_docs_do_not_select_legacy_browser_suite(self):
        result = tbx.selected_tests("nextflux", ["examples/nextflux/docs/hig-acceptance.md"], "", False)
        self.assertFalse(result["full_tests"])
        self.assertEqual("", result["unit_test_filter"])
        self.assertEqual("", result["browser_test_filter"])

    def test_shared_host_change_uses_nextflux_smoke_browser_suite(self):
        result = tbx.selected_tests("nextflux", ["core-data/src/main/kotlin/io/toolbox/core/data/ToolRecords.kt"], "", False)
        self.assertFalse(result["full_tests"])
        self.assertTrue(result["unit_test_filter"])
        self.assertEqual("test/browser/new-ui-smoke.spec.js", result["browser_test_filter"])

    def test_manual_full_stays_full(self):
        self.assertTrue(tbx.selected_tests("nextflux", [], "", True)["full_tests"])

    def plan_push(self, changed, failure=None):
        event = {"before": "a" * 40, "after": "b" * 40, "ref": "refs/heads/main"}
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "push.json"
            path.write_text(json.dumps(event))
            env = {"GITHUB_EVENT_PATH": str(path), "GITHUB_EVENT_NAME": "push"}
            log = io.StringIO()
            with patch.dict(os.environ, env, clear=True), patch.object(tbx, "git_changes", return_value=changed), \
                 patch.object(tbx.subprocess, "run", side_effect=failure) as check, contextlib.redirect_stdout(log):
                tbx.plan("changed", "targeted")
        return check, json.loads(log.getvalue())["include"]

    def test_nextflux_push_checks_the_exact_revision_pair_before_scheduling(self):
        changed = ["examples/nextflux/src/index.js"]
        check, rows = self.plan_push(changed)
        self.assertEqual(["nextflux"], [row["tool"] for row in rows])
        check.assert_called_once_with([tbx.sys.executable, "scripts/ci/version_bump.py", "--push",
                                       "--base", "a" * 40, "--head", "b" * 40, "--only", "nextflux", "--quiet"],
                                      cwd=ROOT, check=True, stdout=tbx.sys.stderr)
        with self.assertRaises(subprocess.CalledProcessError):
            self.plan_push(changed, subprocess.CalledProcessError(1, "version_bump.py"))

    def test_shared_push_still_schedules_each_tool_independently(self):
        check, rows = self.plan_push(["scripts/ci/tbx.py", "examples/nextflux/src/index.js"])
        check.assert_not_called()
        self.assertEqual(sorted(tbx.targets()), [row["tool"] for row in rows])


class NextFluxPreviewTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        source = self.root / "examples/nextflux"
        self.dist = source / "dist"
        self.dist.mkdir(parents=True)
        self.entry = self.dist / "index.html"
        self.entry.write_bytes(b"entry")
        (self.dist / "app.js").write_bytes(b"code")
        package = self.root / "build/tbx/nextflux/delivery/nextflux-v1.0.0.tbx"
        package.parent.mkdir(parents=True)
        files = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in self.dist.iterdir()}
        files.update(dict.fromkeys(("manifest.json", "LICENSE", "THIRD_PARTY_NOTICES.txt"), "metadata"))
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr("integrity.json", json.dumps({"files": files}))
        sha = "a" * 40
        self.env = {"GITHUB_SHA": sha, "NEXTFLUX_TBX_PREVIEW": sha + ":" + hashlib.sha256(package.read_bytes()).hexdigest()}
        self.metadata = (source, {"version": "1.0.0", "entry": "index.html"}, "")

    def verify(self):
        with patch.dict(os.environ, self.env), patch.object(tbx, "ROOT", self.root), \
             patch.object(tbx, "metadata", return_value=self.metadata), contextlib.redirect_stdout(io.StringIO()):
            tbx.verify_nextflux_preview()

    def test_preview_requires_the_current_job_package(self):
        self.verify()
        for key in self.env:
            with patch.dict(self.env, {key: "different"}), self.assertRaisesRegex(ValueError, "verified package"):
                self.verify()

    def test_preview_rejects_changed_extra_or_missing_chunks(self):
        chunk = self.dist / "app.js"
        for path in [self.dist / "extra.js", chunk]:
            path.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "dist changed"):
                self.verify()
            path.unlink()
        with self.assertRaisesRegex(ValueError, "dist changed"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
