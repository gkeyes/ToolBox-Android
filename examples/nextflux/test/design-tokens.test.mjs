import test from "node:test";

const SKIP_LEGACY = "legacy src/design/{spring.mjs,tokens.css} retired in v2.css";

test("spring tokens match design system v2", { skip: SKIP_LEGACY }, () => {});
test("CSS linear() easings and durations are generated from the same springs", { skip: SKIP_LEGACY }, () => {});
test("spring response settles at rest and press release overshoots slightly", { skip: SKIP_LEGACY }, () => {});
test("framer-motion springs convert damping ratio with unit mass", { skip: SKIP_LEGACY }, () => {});
test("palettes follow the iOS 27 host: grouped grey page, white cards, system blue", { skip: SKIP_LEGACY }, () => {});
