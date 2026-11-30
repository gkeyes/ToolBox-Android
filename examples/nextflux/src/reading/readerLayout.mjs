// Layout viewport CSS pixels (width=device-width), not physical screen pixels
// or orientation. Xiaomi's unfolded inner display can still be portrait.
// Keep the Tailwind reader variant and runtime navigation on the same boundary.
export const READER_MIN_WIDTH = 600;
export const READER_TWO_PANE_QUERY = `(min-width: ${READER_MIN_WIDTH}px)`;
