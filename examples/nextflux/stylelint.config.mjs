import designTokens from "./scripts/stylelint-nextflux-plugin.mjs";

export default {
  plugins: [designTokens],
  rules: {
    "nextflux/design-tokens": true,
  },
  ignoreFiles: ["dist/**", "node_modules/**", "test/browser/node_modules/**"],
};
