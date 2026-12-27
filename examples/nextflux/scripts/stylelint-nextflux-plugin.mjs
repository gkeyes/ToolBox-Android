// Transitional stylelint rule for the NextFlux design system.
//
// New declarations outside tokens.css may not use literal font-size,
// border-radius, z-index, colour or transition-duration values, nor add
// !important. Existing declarations are grandfathered by
// test/design-audit.allowlist.json; remove them from that file as the
// component convergence work lands.

import stylelint from "stylelint";
import { ALLOWLIST_PATH, PROJECT_ROOT, TOKEN_FILE, literalViolation, loadAllowlist, normalizeValue, posix } from "./design-audit-lib.mjs";
import { relative } from "node:path";

const ruleName = "nextflux/design-tokens";
const messages = stylelint.utils.ruleMessages(ruleName, {
  literal: (property, value) => `Use a --ds-* token instead of the literal ${property}: ${value}`,
  important: (property, value) => `Do not add !important (${property}: ${value})`,
});

const rule = (primary) => (root, result) => {
  const valid = stylelint.utils.validateOptions(result, ruleName, { actual: primary, possible: [true] });
  if (!valid) return;
  const filePath = root.source?.input?.file;
  if (!filePath) return;
  const file = posix(relative(PROJECT_ROOT, filePath));
  if (!file.startsWith("src/") || file.endsWith(TOKEN_FILE)) return;
  const allowed = loadAllowlist();
  const used = new Map();
  const allowedCount = (kind, category, value) => {
    const key = `${kind}\u0000${category}\u0000${value}`;
    const limit = allowed[kind]?.[file]?.[category]?.[value] ?? 0;
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    return count <= limit;
  };
  root.walkDecls((decl) => {
    const value = normalizeValue(decl.value);
    const literal = literalViolation(decl.prop, decl.value);
    if (literal && !allowedCount("literals", literal.category, value)) {
      stylelint.utils.report({
        ruleName,
        result,
        node: decl,
        message: messages.literal(decl.prop, value),
      });
    }
    if (decl.important && !allowedCount("important", decl.prop.toLowerCase(), value)) {
      stylelint.utils.report({
        ruleName,
        result,
        node: decl,
        message: messages.important(decl.prop, value),
      });
    }
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default stylelint.createPlugin(ruleName, rule);
