import { analyze, saveAllowlist, ALLOWLIST_PATH } from "./design-audit-lib.mjs";

const result = analyze();
const counts = {
  duplicateClasses: Object.keys(result.duplicates).length,
  literalEntries: Object.values(result.literals).reduce((sum, groups) =>
    sum + Object.values(groups).reduce((inner, values) => inner + Object.keys(values).length, 0), 0),
  importantEntries: Object.values(result.important).reduce((sum, groups) =>
    sum + Object.values(groups).reduce((inner, values) => inner + Object.keys(values).length, 0), 0),
};
saveAllowlist(result);
console.log(`Wrote ${ALLOWLIST_PATH}`, counts);
