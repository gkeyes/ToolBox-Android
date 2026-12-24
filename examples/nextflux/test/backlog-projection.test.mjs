import test from "node:test";
import assert from "node:assert/strict";
import { indexBacklog, planBacklog, projectBacklog, loadBacklogMembers } from "../src/toolbox/backlog/projection.mjs";
import { fingerprint, groupKey } from "../src/toolbox/today/projection.mjs";
import { findNextUnreadArticle } from "../src/toolbox/continuous-reading-motion.mjs";

const row = id => ({ id, titleText: `Article ${id}`, feedId: 1, status: "unread", published_at: 1000 - id, starred: 0 });
const group = { members: [71, 2, 31], title: "Saved representative" };
const key = groupKey(group);
const ids = rows => rows.map(item => item.id ?? item.key);
const saved = { groups: [group], detached: [], fingerprints: Object.fromEntries(group.members.map(id => [id, fingerprint(row(id))])) };
const index = indexBacklog(saved);
const checked = new Map(group.members.map(id => [id, { row: row(id), revision: 10 }]));
const render = (options = {}) => projectBacklog({ saved, index, groups: saved.groups, checked,
  rows: [1, 2, 3].map(row), settings: {}, session: new Set(), visibleFeeds: new Set([1]),
  expanded: new Set(), acknowledged: () => undefined, ...options });

test("Only anchored groups require metadata, including in a 20,000-entry archive", () => {
  const groups = Array.from({ length: 10000 }, (_, i) => ({ members: [2 * i + 1, 2 * i + 2] }));
  const large = indexBacklog({ groups, detached: [] });
  const first = planBacklog(Array.from({ length: 30 }, (_, i) => row(i + 1)), large, new Map());
  assert.equal(first.groups.length, 15);
  assert.equal(first.ids.length, 30);
  assert.deepEqual(planBacklog([row(1)], index, new Map()).ids, []);
  assert.deepEqual(planBacklog([row(2), row(31)], index, new Map()).ids, group.members);
  assert.deepEqual(planBacklog([row(2), row(31)], index, checked).ids, []);
});

test("Collapsed headers do not participate in reader, shortcut, continuous or range selection", () => {
  const view = render();
  assert.deepEqual(ids(view.items), [1, key, 3]);
  assert.deepEqual(ids(view.reading), [1, 3]);
  assert.equal(findNextUnreadArticle(view.reading, 1, true).id, 3);
  assert.equal(findNextUnreadArticle(view.reading, 2, true), null);
  assert.equal(view.count, 1);
  assert.equal(view.items[1].title, group.title);
  assert.deepEqual(ids(view.items[1].members), [2, 31, 71]);
  assert.deepEqual([...view.children], []);
});

test("Opening cross-page siblings preserves sorted order and does not duplicate them as pages arrive", () => {
  const expanded = new Set([key]);
  for (const loaded of [[1, 2, 3], [1, 2, 3, 31], [1, 2, 3, 31, 71]]) {
    const rows = loaded.map(row);
    const view = render({ expanded, rows });
    assert.deepEqual(ids(view.items), [1, key, 2, 31, 71, 3]);
    assert.deepEqual(ids(view.reading), [1, 2, 31, 71, 3]);
    assert.deepEqual([...view.children], [2, 31, 71]);
    assert.deepEqual(ids(render({ rows, expanded, original: true }).items), loaded);
    assert.deepEqual(ids(render({ rows, groups: [] }).items), loaded);
  }
  const ascending = render({ expanded, rows: [71, 31, 3, 2, 1].map(row), settings: { sortDirection: "asc" } });
  assert.deepEqual(ids(ascending.reading), [71, 31, 2, 3, 1]);
});

test("An acknowledged sibling stays put; the group write and continuous reader only target remaining unread rows", () => {
  const expanded = new Set([key]);
  const acknowledged = id => id === 31 ? { status: "read", starred: 1, revision: 11 } : undefined;
  const view = render({ session: new Set([31]), acknowledged, expanded });
  assert.deepEqual(ids(view.reading), [1, 2, 31, 71, 3]);
  assert.deepEqual(ids(view.items[1].members.filter(item => item.status === "unread")), [2, 71]);
  assert.equal(view.reading[2].starred, 1);
  assert.equal(findNextUnreadArticle(view.reading, 2, true).id, 71);
  const page = [1, 2, 3, 31].map(row);
  page[3].status = "read";
  const next = render({ session: new Set([31]), expanded, rows: page });
  assert.equal(next.reading[2], page[3]);
  assert.equal(next.reading[2].status, "read");
});

test("Missing, hidden, previously read, detached and edited members cannot supply the displayed title or write selection", () => {
  for (const change of [null, { feedId: 99 }, { status: "read" }, { titleText: "Replacement" }]) {
    const members = new Map(checked);
    members.set(71, change && { row: { ...row(71), ...change }, revision: 11 });
    const view = render({ checked: members });
    assert.equal(view.items[1].title, row(2).titleText);
    assert.equal(view.items[1].key, "folder:2:31");
    assert.deepEqual(ids(view.items[1].members), [2, 31]);
    members.set(31, null);
    assert.deepEqual(ids(render({ checked: members }).items), [1, 2, 3]);
  }
  const detached = indexBacklog({ ...saved, detached: [71] });
  assert.deepEqual(ids(render({ index: detached }).items[1].members), [2, 31]);
  const edited = [row(1), { ...row(2), titleText: "Changed" }, row(3)];
  assert.deepEqual(ids(render({ rows: edited }).items), [1, 2, 3]);
  assert.deepEqual(ids(render({ visibleFeeds: new Set() }).items), []);
});

test("A separate, bounded metadata query always closes and discards interrupted results", async () => {
  let active = true, pages = 0, closes = 0;
  const query = {
    open(options) {
      assert.deepEqual(options.ids, group.members);
      assert.equal(options.type, "all");
      assert.equal(options.hideDuplicates, true);
      assert.equal(options.catalogScope, "visible");
      assert.equal(options.pageSize, 128);
      return { queryId: "siblings" };
    },
    read(id, page) {
      assert.equal(id, "siblings"); pages++;
      return { items: [row(page === 1 ? 2 : 31)], hasMore: page === 1, revision: 8 };
    },
    close(id) { assert.equal(id, "siblings"); closes++; },
  };
  const run = () => loadBacklogMembers(group.members, {}, () => active, query);
  const members = await run();
  assert.equal(pages, 2);
  assert.equal(members.get(71), null);
  assert.equal(members.get(31).revision, 8);
  assert.equal(closes, 1);
  query.read = () => { active = false; return { items: [row(2)], hasMore: true }; };
  assert.equal(await run(), null);
  assert.equal(closes, 2);
  assert.equal(await run(), null);
  assert.equal(closes, 2);
  active = true;
  query.read = () => { throw new Error("failed"); };
  await assert.rejects(run(), /failed/);
  assert.equal(closes, 3);
});
