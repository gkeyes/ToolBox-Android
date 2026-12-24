import { atom, computed } from "nanostores";

// Only the last complete, enabled account snapshot reaches list subscribers.
// Index progress and checkpoints must not invalidate the reading session.
export const backlogPublished = atom(null);

// Volatile UI only. The list observes visibility for its scroll-read guard;
// only the progress widgets subscribe to individual stream updates.
export const backlogProgress = atom(null);
export const backlogStreaming = computed(backlogProgress, Boolean);
