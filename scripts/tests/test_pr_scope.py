import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("pr_scope", ROOT / "scripts/ci/pr_scope.py")
pr_scope = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pr_scope)

REGISTRY = json.dumps({"quick-notes": {"bundled": True}, "nextflux": {}})


def gradle(code, name, extra=""):
    return f'android {{\n    defaultConfig {{\n        versionCode = {code}\n        versionName = "{name}"\n{extra}    }}\n}}\n'


def run(changed, base_build=None, head_build=None):
    base = {"scripts/ci/tbx-targets.json": REGISTRY, "app/build.gradle.kts": base_build or gradle(66, "0.8.33")}
    head = {"scripts/ci/tbx-targets.json": REGISTRY, "app/build.gradle.kts": head_build or gradle(66, "0.8.33")}
    return pr_scope.scope(changed, base.get, head.get)


class PrScopeTest(unittest.TestCase):
    def test_ci_scripts_docs_and_unbundled_tools_skip_gradle(self):
        self.assertEqual({"gradle": False, "webview": False, "browser_filter": False},
                         run([".github/workflows/version-bump.yml", "scripts/ci/version_bump.py",
                              "scripts/tests/test_version_bump.py", "CHANGELOG.md", "CONTRIBUTING.md",
                              "examples/nextflux/src/App.jsx", "examples/quick-notes/tests/app.test.cjs"]))

    def test_code_bundled_tools_manual_and_android_workflow_need_gradle(self):
        for path in ("app/src/main/kotlin/io/toolbox/host/MainActivity.kt", "core-ui/build.gradle.kts",
                     "gradle/libs.versions.toml", "examples/quick-notes/app.js", "sdk/help/manual.md", "sdk/help/faq.md",
                     ".github/workflows/android.yml", "scripts/package-examples.sh"):
            self.assertTrue(run([path])["gradle"], path)

    def test_a_version_bump_alone_needs_neither_build_nor_emulator(self):
        result = run(["app/build.gradle.kts", "CHANGELOG.md"], head_build=gradle(67, "0.9.0"))
        self.assertEqual({"gradle": False, "webview": False, "browser_filter": False}, result)

    def test_registry_changes_need_gradle(self):
        self.assertTrue(run(["scripts/ci/tbx-targets.json"])["gradle"])

    def test_invalid_version_values_are_not_exempted(self):
        for head in (gradle(2147483648, "0.9.0"), gradle(0, "0.9.0"), gradle("0000000070", "0.9.0"), gradle(67, "0.9")):
            self.assertTrue(run(["app/build.gradle.kts"], head_build=head)["gradle"], head)

    def test_removed_version_lines_are_not_exempted(self):
        head = 'android {\n    defaultConfig {\n        versionName = "0.9.0"\n    }\n}\n'
        self.assertTrue(run(["app/build.gradle.kts"], head_build=head)["gradle"])

    def test_moved_version_lines_are_not_exempted(self):
        head = ('android {\n    defaultConfig {\n    }\n    versionCode = 67\n    versionName = "0.9.0"\n}\n')
        self.assertTrue(run(["app/build.gradle.kts"], head_build=head)["gradle"])

    def test_markdown_packaged_from_a_source_set_needs_gradle(self):
        self.assertTrue(run(["app/src/main/assets/licenses/THIRD_PARTY_NOTICES.md"])["gradle"])

    def test_other_build_file_changes_need_both(self):
        head = gradle(67, "0.9.0", '        minSdk = 30\n')
        self.assertEqual({"gradle": True, "webview": True, "browser_filter": False}, run(["app/build.gradle.kts"], head_build=head))

    def test_webview_files_need_the_emulator_check(self):
        result = run(["tool-runtime/src/main/kotlin/io/toolbox/tool/runtime/RuntimeWebViewDebugging.kt"])
        self.assertEqual({"gradle": True, "webview": True, "browser_filter": False}, result)
        self.assertEqual({"gradle": False, "webview": True, "browser_filter": False}, run([".github/workflows/webview-debugging.yml"]))

    def test_browser_filter_changes_run_the_real_webview_save_regressions(self):
        for path in pr_scope.BROWSER_FILTER_PATHS:
            with self.subTest(path=path):
                self.assertEqual({"gradle": True, "webview": False, "browser_filter": True}, run([path]))
        self.assertFalse(run(["app/src/main/kotlin/io/toolbox/host/browser/BrowserToolbar.kt"])["browser_filter"])


class ExtendedScopeTest(unittest.TestCase):
    def select(self, *paths):
        files = {"scripts/ci/tbx-targets.json": REGISTRY}
        return pr_scope.extended_scope(paths, files.get, files.get)

    def test_app_only(self):
        result = self.select("app/src/main/kotlin/io/toolbox/host/MainActivity.kt")
        self.assertEqual("app", result["unit_modules"])
        self.assertTrue(result["screenshots"])
        self.assertFalse(result["browser_scripts"])

    def test_data_runs_downstream(self):
        result = self.select("core-data/src/main/kotlin/Database.kt")
        self.assertEqual("core-data,tool-package,tool-runtime,app", result["unit_modules"])

    def test_dependency_and_workflow_changes_run_everything(self):
        for path in ("gradle/libs.versions.toml", ".github/workflows/android.yml", "unknown.txt"):
            result = self.select(path)
            self.assertEqual(",".join(pr_scope.MODULES), result["unit_modules"])
            self.assertTrue(result["screenshots"])
            self.assertTrue(result["browser_scripts"])
            self.assertTrue(result["ci_scripts"])

    def test_ci_script_only(self):
        result = self.select("scripts/ci/gradle-with-retry.sh")
        self.assertEqual("", result["unit_modules"])
        self.assertTrue(result["ci_scripts"])
        self.assertFalse(result["screenshots"])

    def test_browser_scope(self):
        result = self.select("app/src/main/assets/browser/element-picker.js")
        self.assertTrue(result["browser_scripts"])
        self.assertTrue(result["browser_filter"])

    def test_full_scope(self):
        self.assertEqual(",".join(pr_scope.MODULES), pr_scope.full_scope()["unit_modules"])


if __name__ == "__main__":
    unittest.main()
