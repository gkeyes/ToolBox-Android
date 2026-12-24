import { atom } from "nanostores";

// Null outside Today. The usual filteredArticles store remains the source of
// truth for the original records, including currently collapsed siblings.
export const todayOrder = atom(null);
