const time = (value) => {
  const parsed = Date.parse(value || "");
  return Number.isFinite(parsed) ? parsed : 0;
};

// When an article reached the reader: the later of published and fetched,
// ignoring a timestamp in the future (a feed with a wrong clock or time zone).
export function arrivedAt(row, now = Date.now()) {
  const times = [time(row?.published_at), time(row?.created_at)].filter((at) => at && at <= now);
  return times.length ? Math.max(...times) : 0;
}
