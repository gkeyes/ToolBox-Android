import test from "node:test";

const SKIP_LEGACY = "legacy src/design/{ios27.css,lens-host.css,lens.js,glass-buttons.css} retired; glass lives in v2.css + liquid-glass.js, covered by browser visual checks";

test("glass chrome uses the edge lens with a frosted fallback", { skip: SKIP_LEGACY }, () => {});
test("the app installs the lens", { skip: SKIP_LEGACY }, () => {});
test("every sheet, alert and toast floats on glass", { skip: SKIP_LEGACY }, () => {});
test("buttons press with scale only and stay flat", { skip: SKIP_LEGACY }, () => {});
