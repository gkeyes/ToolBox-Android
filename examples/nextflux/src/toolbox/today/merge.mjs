// Compatibility entry point. Both Today and All Unread use the same title-first
// protocol, capacity checks, evidence stages and validation.
export { progressiveMerge as mergeToday } from "../backlog/progressive.mjs";
export { backlogLimits, localHeadline, plain, readGroups, Truncated } from "../backlog/protocol.mjs";
