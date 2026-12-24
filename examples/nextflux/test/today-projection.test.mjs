import test from "node:test";
import assert from "node:assert/strict";
import { detachGroup, emptyMerge, fingerprint, groupKey, mergeCandidates, projectToday, refreshMerge, validMerge } from "../src/toolbox/today/projection.mjs";

const article = id => ({ id, feedId: id, title: `Story ${id}`, status: "unread", starred: 0 });
const folder = (...members) => ({ title: "Common fact", members });
const ids = rows => rows.map(item => item.id ?? item.key);
const rows = [1, 2, 3, 4, 5, 6, 7].map(article);
const groups = [folder(5, 2, 4), folder(7, 6)];
const old = refreshMerge(emptyMerge(), rows, groups);
const first = groupKey(groups[0]), second = groupKey(groups[1]);

test("folders take the first member's slot; each eligible original occurs exactly once, whatever the filter and expansion", () => {
  const mixed = rows.map(row => ({ ...row, starred: row.id % 2, status: row.id % 3 ? "unread" : "read" }));
  for (const order of [mixed, [...mixed].reverse()]) {
    for (const expanded of [[], [first], [second], [first, second]]) {
      for (const filter of ["all", "unread", "starred"]) {
        const { items, reading } = projectToday(order, groups, new Set(expanded), filter);
        const exposed = items.flatMap(item => item.id ? [item.id] : item.expanded ? [] : ids(item.members));
        const expected = order.filter(row => filter === "all" || (filter === "unread" ? row.status === "unread" : row.starred));
        assert.deepEqual(exposed.sort(), ids(expected).sort());
        assert.ok(reading.every(row => expected.includes(row)));
        assert.equal(new Set(reading).size, reading.length);
        assert.ok(items.every(item => !item.members || item.members.length >= 2));
      }
    }
  }
  const collapsed = projectToday(rows, groups, new Set(), "all", 5);
  assert.deepEqual(ids(collapsed.items), [1, first, 3, second]);
  assert.deepEqual(ids(collapsed.reading), [1, 5, 3, 6]);
  const expanded = projectToday(rows, groups, new Set([first]), "all");
  assert.deepEqual(ids(expanded.reading), [1, 2, 4, 5, 3, 6]);
  assert.deepEqual([...expanded.children], [2, 4, 5]);
});

test("edits and removals invalidate only affected membership; reading does not change the input signature", () => {
  const changed = rows.map(row => ({ ...row, title: row.id === 2 ? "Updated pricing" : row.title, status: "read", starred: 1 }));
  assert.deepEqual(validMerge(old, changed.slice(0, 6)).groups, [folder(5, 4)]);
  assert.equal(fingerprint(rows[0]), fingerprint(changed[0]));
  assert.notEqual(fingerprint(rows[0]), fingerprint({ ...changed[0], bodyDigest: "new" }));
  assert.deepEqual(mergeCandidates(changed, old), []);
  assert.deepEqual(projectToday(changed, groups, new Set(), "unread", 5).reading, [changed[4]]);
  assert.deepEqual(projectToday(changed, groups, new Set(), "unread").items, []);
});

test("read originals stay local; updates require agreement and never inherit read status or revive a split", () => {
  const updated = [...rows.map(row => [2, 6, 7].includes(row.id) ? { ...row, status: "read" } : row), article(8)];
  const input = mergeCandidates(updated, old);
  assert.deepEqual(ids(input), [1, 3, 4, 5, 8]);
  assert.deepEqual(refreshMerge(old, input, [folder(4, 8)]).groups, groups);
  const next = refreshMerge(old, input, [folder(4, 5, 8)]);
  assert.deepEqual(next.groups, [folder(5, 2, 4, 8), groups[1]]);
  const split = detachGroup(next, groupKey(next.groups[0]));
  assert.deepEqual(split.groups, [groups[1]]);
  assert.deepEqual(ids(mergeCandidates(updated, split)), [1, 3]);
  assert.equal(updated[7].status, "unread");
  assert.deepEqual(old.groups, groups);
});

test("sync removes an edited representative's label even when its group has older read members", () => {
  const latest = rows.map(row => row.id === 2 ? { ...row, status: "read" } : row);
  const mixed = refreshMerge(old, mergeCandidates(latest, old), [{ members: [4, 5, 3], title: "Story 4" }]);
  const remaining = latest.filter(row => row.id !== 4);
  const cache = validMerge(mixed, remaining.values());
  assert.deepEqual(cache.groups, [{ members: [5, 2, 3], title: "Story 5" }]);
  assert.equal(cache.fingerprints[4], undefined);
});
