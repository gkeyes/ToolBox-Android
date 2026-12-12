import { atom } from "nanostores";

// Counts and the article query share this filter without importing each other.
export const filter = atom("all");
