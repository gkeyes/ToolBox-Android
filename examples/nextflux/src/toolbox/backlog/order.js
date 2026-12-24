import { atom } from "nanostores";

// Only real cards in the current grouped list, never headers or representatives
// of closed groups. Null keeps every ordinary reader on filteredArticles.
export const backlogOrder = atom(null);
