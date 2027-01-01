import test from "node:test";
import assert from "node:assert/strict";
import { selectPrefetchTargets } from "../src/reading/prefetch.js";

const row = (id, status = "unread") => ({ id, status });
const folder = (...members) => ({ key: "group", members });

test("prefetch targets take the first two unread rows in display order", () => {
  const items = [row(1), row(2), row(3)];
  assert.deepEqual(selectPrefetchTargets(items).map((item) => item.id), [1, 2]);
});

test("prefetch targets skip folders, read rows and empty entries", () => {
  const items = [null, folder(row(1), row(2)), row(3, "read"), row(4), row(5), row(6)];
  assert.deepEqual(selectPrefetchTargets(items).map((item) => item.id), [4, 5]);
});

test("prefetch targets return nothing when every row is read or grouped", () => {
  assert.deepEqual(selectPrefetchTargets([]), []);
  assert.deepEqual(selectPrefetchTargets([row(1, "read"), row(2, "read")]), []);
  assert.deepEqual(selectPrefetchTargets([folder(row(1), row(2)), folder(row(3))]), []);
});

test("prefetch targets reach rows at the tail without reordering groups", () => {
  const items = [row(1, "read"), folder(row(2), row(3)), row(4, "read"), row(5), row(6)];
  assert.deepEqual(selectPrefetchTargets(items).map((item) => item.id), [5, 6]);
  assert.deepEqual(selectPrefetchTargets(items, 1).map((item) => item.id), [5]);
  assert.deepEqual(selectPrefetchTargets(items, 0), []);
});
