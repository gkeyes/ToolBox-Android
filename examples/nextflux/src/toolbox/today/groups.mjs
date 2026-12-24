// Both service replies and saved groups are untrusted. Never silently pick a
// winner for overlapping groups: a wrong membership can mark a story read.
export const validId = id => Number.isSafeInteger(id) && id > 0;
export class MergeError extends Error {}

export function checkedGroups(groups, allowed) {
  if (!Array.isArray(groups)) throw new MergeError("模型没有按要求返回 groups 数组，请重试或更换模型。");
  const seen = new Set();
  return groups.map(group => {
    const { title, members } = group ?? {};
    if (typeof title !== "string" || !title.trim() || title.length > 120 ||
        /[<>\p{Cc}\u202a-\u202e\u2066-\u2069]|https?:\/\/|www\./iu.test(title) ||
        !Array.isArray(members) || members.length < 2) throw new MergeError("分组标题无效或成员不足两篇，请重试。");
    for (const id of members) {
      if (!validId(id) || !allowed(id)) throw new MergeError("模型返回了本批以外的文章编号，请重试。");
      if (seen.has(id)) throw new MergeError("模型重复分配了同一篇文章，已放弃本次分组。请重试。");
      seen.add(id);
    }
    return { title: title.trim(), members: [...members] };
  });
}
