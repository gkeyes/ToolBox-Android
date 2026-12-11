import importlib.util
import json
from pathlib import Path
import unittest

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

    def test_manual_full_stays_full(self):
        self.assertTrue(tbx.selected_tests("nextflux", [], "", True)["full_tests"])


if __name__ == "__main__":
    unittest.main()
