import test from "node:test";
import assert from "node:assert/strict";
import stylelint from "stylelint";
import { analyze, compareToAllowlist, loadAllowlist, PROJECT_ROOT } from "../scripts/design-audit-lib.mjs";

test("CSS class ownership stays consolidated within the transition baseline", () => {
  const violations = compareToAllowlist(analyze(), loadAllowlist());
  assert.deepEqual(
    violations.filter((item) => item.startsWith("duplicate class")),
    [],
    "A component class was defined in a new CSS file. Consolidate it or update the transition ledger deliberately.",
  );
});

const SKIP_LEGACY = "legacy tokens.css design-token guard retired; v2.css is the design system";
test("tokens.css remains the only source of literal design values", { skip: SKIP_LEGACY }, () => {
  const violations = compareToAllowlist(analyze(), loadAllowlist());
  assert.deepEqual(
    violations.filter((item) => !item.startsWith("duplicate class")),
    [],
    "A new literal font-size, radius, z-index, colour, duration or !important appeared outside tokens.css.",
  );
});

test("stylelint runs the design-token guard over every source stylesheet", { skip: SKIP_LEGACY }, async () => {
  const result = await stylelint.lint({
    files: "src/**/*.css",
    cwd: PROJECT_ROOT,
    formatter: "compact",
  });
  assert.equal(result.errored, false, result.report || "stylelint design-token guard failed");
});
