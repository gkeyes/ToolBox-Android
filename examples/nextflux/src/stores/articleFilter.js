import { atom } from "nanostores";

// Today is the signed-in landing view. A fresh launch (or a direct Today
// link) starts on its unread tab; explicit home, feed and category links keep
// the existing all-articles default.
const locationHash = typeof window !== "undefined" ? window.location?.hash ?? null : null;
const startsOnToday = locationHash !== null && (
  !locationHash || locationHash === "#" || /^#\/today(?:\/|$|\?)/.test(locationHash)
);

// Counts and the article query share this filter without importing each other.
export const filter = atom(startsOnToday ? "unread" : "all");
