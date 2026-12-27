// Deterministic data and page preparation for the visual-regression baseline.
//
// Nothing here changes product styling. The app is booted through the same
// native boundary as the other browser tests, then seeded with fixed local
// articles, feeds and icons. Exactly like the real app, only the local origin
// is reachable; ToolBox.network is stubbed so opening an article never talks
// to Miniflux.

import { STORED_SETTINGS, STORED_THEME } from "./startup-native.js";

export const PRODUCTION_URL = "http://127.0.0.1:4176/";
export const VISUAL_NOW = "2026-06-13T16:48:00+08:00";

// The screenshot matrix. Names are the same ones used in every snapshot.
export const VIEWPORTS = [
  { name: "compact", width: 390, height: 844 },
  { name: "medium", width: 700, height: 900 },
  { name: "expanded", width: 1300, height: 900 },
];
export const THEMES = ["light", "dark"];

// The visual baseline uses the product's out-of-the-box defaults, with only
// the state required to make the fixture self-contained:
//  - syncInterval 0: no background sync can race a screenshot
//  - the fixture's own fixed account / AI / speech keys
//  - cardImageSize small, so list-card thumbnails are part of the baseline
export const VISUAL_SETTINGS = {
  ...STORED_SETTINGS,
  syncInterval: "0",
  fontSize: 16,
  aiModel: "gpt-4o-mini",
  speechVoiceId: "presenter_male",
  aiPrompt: undefined,
  cardImageSize: "small",
};
export const VISUAL_THEME = STORED_THEME;

export const VISUAL_AUTH = {
  serverUrl: "https://miniflux.xiaochen.win",
  username: "visual-reader",
  password: "",
  userId: 7,
  token: "fixed-visual-test-token",
  authType: "token",
};

export const VISUAL_CACHE_ROOT = {
  version: 3,
  revision: 1,
  account: { serverUrl: VISUAL_AUTH.serverUrl, userId: "7" },
  transaction: null,
  lastSyncTime: null,
  tables: { articles: null, feeds: null, categories: null, feedIcons: null },
};

const icon = (color, shape) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/>${shape}</svg>`,
).toString("base64");

export const VISUAL_CATEGORY = { id: 7, title: "城市与生活" };
export const VISUAL_FEEDS = [
  { id: 1, title: "海岸线交通报", categoryId: 7, hide_globally: false },
  { id: 2, title: "海湾科技评论", categoryId: 7, hide_globally: false },
  { id: 3, title: "慢行生活", categoryId: 7, hide_globally: false },
  { id: 4, title: "城市观察", categoryId: 7, hide_globally: false },
  { id: 5, title: "书店来信", categoryId: 7, hide_globally: false },
  { id: 6, title: "夜读计划", categoryId: 7, hide_globally: false },
];
export const VISUAL_FEED_ICONS = [
  { feedId: 1, mime_type: "image/svg+xml", data: icon("#1156bf", '<rect x="8" y="9" width="16" height="11" rx="3" fill="#fff"/><rect x="10" y="12" width="4" height="4" rx="1" fill="#1156bf"/><rect x="16" y="12" width="6" height="4" rx="1" fill="#1156bf"/><circle cx="11" cy="22" r="1.6" fill="#fff"/><circle cx="21" cy="22" r="1.6" fill="#fff"/>') },
  { feedId: 2, mime_type: "image/svg+xml", data: icon("#d34436", '<path d="M7 16h4l2-5 3 10 3-7 2 2h5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>') },
  { feedId: 3, mime_type: "image/svg+xml", data: icon("#01826a", '<circle cx="16" cy="16" r="7" fill="none" stroke="#fff" stroke-width="2.5"/><path d="M9 16h14M16 9v14" fill="none" stroke="#fff" stroke-width="2"/>') },
  { feedId: 4, mime_type: "image/svg+xml", data: icon("#955226", '<rect x="8" y="13" width="5" height="11" fill="#fff"/><rect x="14" y="8" width="5" height="16" fill="#fff"/><rect x="20" y="15" width="4" height="9" fill="#fff"/>') },
  { feedId: 5, mime_type: "image/svg+xml", data: icon("#8a3980", '<path d="M8 9h7a2 2 0 0 1 2 2v12H10a2 2 0 0 1-2-2V9Zm9 2a2 2 0 0 1 2-2h5v12h-5a2 2 0 0 0-2 2V11Z" fill="#fff"/>') },
  { feedId: 6, mime_type: "image/svg+xml", data: icon("#526396", '<path d="M20 7a9 9 0 1 0 5 16 8 8 0 0 1-5-16Z" fill="#fff"/>') },
];

const minutesBefore = (minutes) => new Date(Date.parse(VISUAL_NOW) - minutes * 60_000).toISOString();

// The long unbroken URL and the tall unbroken link text are deliberate: the
// reading baseline must show how both wrap (or do not wrap) at every width.
const LONG_URL = "https://example.invalid/coast-line/2026/06/13/late-night-trains-and-night-bus-transfers-at-south-station-2026";

// __IMG_ONE__, __IMG_TWO__ and __IMG_POSTER__ are replaced with deterministic
// canvas PNGs inside the page. Data URLs keep the fixture offline.
const articles = [
  {
    id: 9101, feedId: 1, author: "海岸线交通报", reading_time: 4, status: "read", starred: 0,
    title: "海岸线城际本周六起加开两班夜车，末班车延至 23:30",
    content: "<p>周六开始，海岸线城际晚间加开两个班次，末班车延至 23:30。</p>"
      + '<img src="__IMG_ONE__" width="240" height="135" alt="傍晚的南站站台">'
      + '<video src="https://media.example.invalid/coast-line/2026/06/13/late-night-train.mp4" poster="__IMG_POSTER__"></video>'
      + `<p><a href="${LONG_URL}">${LONG_URL}</a></p>`,
    url: "https://example.invalid/coast-line/2026/06/13/late-night-trains",
  },
  {
    id: 9102, feedId: 1, author: "海岸线交通报", reading_time: 2, status: "unread", starred: 0,
    title: "海岸线城际延时运营，周六起每晚增开两班",
    content: '<p>周二上午，运营方公布了新的夜间时刻表，末班车从 22:40 延后到 23:30。</p>'
      + '<img src="__IMG_TWO__" width="240" height="135" alt="车站站台">'
      + "<p>停靠次序没有变化，换乘信息以站内公告为准。</p>",
    url: "https://example.invalid/coast-line/2026/06/13/extended-hours",
  },
  {
    id: 9103, feedId: 2, author: "海湾科技评论", reading_time: 3, status: "unread", starred: 0,
    title: "我坐了趟海岸线末班车，实测三处换乘要走多久",
    content: "<p>从剧场到南站，三处换乘分别用时四、六、九分钟。</p><p>夜里步行比地图上看起来更远。</p>",
    url: "https://example.invalid/bay-tech/2026/06/13/last-train-transfer",
  },
  {
    id: 9104, feedId: 4, author: "城市观察", reading_time: 1, status: "unread", starred: 0,
    title: "Coast Line adds two late trains starting Saturday",
    content: "<p>The last train leaves South Station at 23:30 starting this Saturday.</p><p>Bus connections keep their existing schedule.</p>",
    url: "https://example.invalid/city-watch/2026/06/13/coast-line-late-trains",
  },
  {
    id: 9105, feedId: 1, author: "海岸线交通报", reading_time: 2, status: "unread", starred: 0,
    title: "海岸线更新票价表，周末往返票降至 48 元",
    content: "<p>新的周末往返票从周六起生效，纸质票与电子票同价。</p><p>儿童票与常旅客折扣不变。</p>",
    url: "https://example.invalid/coast-line/2026/06/13/weekend-fare",
  },
  {
    id: 9106, feedId: 4, author: "城市观察", reading_time: 3, status: "unread", starred: 0,
    title: "城南美术馆新展：用三十张底片拼出老街的夏天",
    content: "<p>展览把老街的夏天分成三段：清晨、午后和收摊后的灯光。</p><p>底片按拍摄位置而不是时间排列。</p>",
    url: "https://example.invalid/city-watch/2026/06/13/museum-exhibition",
  },
  {
    id: 9107, feedId: 6, author: "夜读计划", reading_time: 5, status: "unread", starred: 0,
    title: "换上电子纸一个月，我还会随身带纸质书吗？",
    content: "<p>一个月里读完四本书，电量还剩六成，但批注仍然不方便。</p><p>纸书的重量不再只是负担。</p>",
    url: "https://example.invalid/night-reading/2026/06/13/e-reader-month",
  },
  {
    id: 9108, feedId: 2, author: "海湾科技评论", reading_time: 4, status: "unread", starred: 0,
    title: "把最后一班车往后挪，真的能留住夜归人吗？",
    content: "<p>沿线的公交末班并没有同步延后，换乘难仍然存在。</p><p>乘客更在意的是能否赶上回家的那班车。</p>",
    url: "https://example.invalid/bay-tech/2026/06/13/last-train-or-not",
  },
  {
    id: 9109, feedId: 3, author: "慢行生活", reading_time: 2, status: "unread", starred: 0,
    title: "雨后骑行笔记：绕湖绿道的三个新入口",
    content: "<p>雨后绕湖绿道新增三个入口，分别接驳地铁和社区公交。</p><p>低洼路段仍有积水。</p>",
    url: "https://example.invalid/slow-life/2026/06/13/lakeside-ride",
  },
  {
    id: 9110, feedId: 5, author: "书店来信", reading_time: 2, status: "unread", starred: 1,
    title: "港口书店的灯，终于亮到了午夜",
    content: "<p>港口书店把营业时间延长到午夜，并为夜班读者留了一排座位。</p><p>店主说，灯不是为了卖书。</p>",
    url: "https://example.invalid/book-letters/2026/06/13/midnight-bookstore",
  },
  {
    id: 9111, feedId: 4, author: "城市观察", reading_time: 3, status: "read", starred: 1,
    title: "城市更新中的一条旧街：从菜市场到夜间书房",
    content: "<p>旧街的菜市场搬走后，空出来的摊位成了夜间书房。</p><p>街坊仍在适应新的灯光和营业时间。</p>",
    url: "https://example.invalid/city-watch/2026/06/13/old-street",
  },
  {
    id: 9112, feedId: 5, author: "书店来信", reading_time: 6, status: "unread", starred: 0,
    title: "一份周末阅读清单：交通、书店与城市的十二个片段",
    content: "<p>十二个片段从早班车一直排到最后一盏书店的灯。</p><p>每个片段都附上一本可以继续读下去的书。</p>",
    url: "https://example.invalid/book-letters/2026/06/13/weekend-list",
  },
  {
    id: 9113, feedId: 6, author: "夜读计划", reading_time: 4, status: "unread", starred: 0,
    title: "夜读：当最后一班车驶过海湾",
    content: "<p>末班车驶过海湾时，车窗外的灯只剩下一半。</p><p>夜读栏目从这趟车开始。</p>",
    url: "https://example.invalid/night-reading/2026/06/13/over-the-bay",
  },
].map((article, index) => ({
  ...article,
  published_at: minutesBefore(20 + index * 27),
  created_at: minutesBefore(18 + index * 27),
}));

export const VISUAL_ARTICLES = articles;

export async function seedVisualData(page, { articles = VISUAL_ARTICLES } = {}) {
  await page.evaluate(async ({ category, feeds, icons, articles }) => {
    const db = await import("/src/db/storage.js");

    // Three deterministic PNG plates. Shapes only, no text: no installed font
    // or hinting difference can change the pixels between runs.
    const paint = ({ sky, ground, accent, body, window, rail }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 540;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 960, 540);
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(760, 140, 82, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ground;
      ctx.fillRect(0, 330, 960, 210);
      ctx.fillStyle = rail;
      ctx.fillRect(0, 372, 960, 10);
      ctx.fillStyle = rail;
      ctx.fillRect(0, 404, 960, 6);
      ctx.fillStyle = body;
      ctx.fillRect(96, 214, 420, 142);
      ctx.fillRect(110, 190, 392, 34);
      ctx.fillStyle = window;
      for (let index = 0; index < 5; index += 1) ctx.fillRect(122 + index * 78, 240, 54, 48);
      ctx.fillStyle = window;
      ctx.fillRect(520, 300, 250, 62);
      ctx.fillStyle = accent;
      ctx.fillRect(530, 310, 230, 8);
      return canvas.toDataURL("image/png");
    };
    const images = {
      __IMG_ONE__: paint({ sky: "#f1c48a", ground: "#31465c", accent: "#ffedbe", body: "#f7f4ee", window: "#3f6a8e", rail: "#1f2d3a" }),
      __IMG_TWO__: paint({ sky: "#bfd9f2", ground: "#25435c", accent: "#fff6d8", body: "#e9eef4", window: "#2f5775", rail: "#172835" }),
      __IMG_POSTER__: paint({ sky: "#d7b9d9", ground: "#2b3750", accent: "#fff7ef", body: "#e6e9f0", window: "#3a4d6d", rail: "#1b2434" }),
    };
    const withImages = (value) => Object.entries(images).reduce(
      (text, [token, data]) => text.split(token).join(data), String(value),
    );

    await db.addCategory(category);
    await db.addFeeds(feeds);
    for (const entry of icons) await db.setFeedIcon(entry);
    await db.addArticles(articles.map((article) => ({ ...article, content: withImages(article.content) })));

    const { loadFeeds } = await import("/src/stores/feedsStore.js");
    await loadFeeds();
    const sync = await import("/src/stores/syncStore.js");
    sync.error.set(null);
    sync.isSyncing.set(false);
    sync.isOnline.set(true);
  }, { category: VISUAL_CATEGORY, feeds: VISUAL_FEEDS, icons: VISUAL_FEED_ICONS, articles });
}

// Replace the network boundary only after the native fixture has installed it.
// PUT /v1/entries (marking an article read) succeeds locally; everything else
// behaves like the synthetic offline native boundary. Board tests install
// their own deterministic openStream/readStream on top of this.
export async function installVisualNetwork(page) {
  await page.evaluate(() => {
    window.__visualNetwork = { writes: [] };
    const network = window.ToolBox.network;
    network.request = async (payload) => {
      const url = String(payload?.url || "");
      if (payload?.method === "PUT" && url.endsWith("/v1/entries")) {
        window.__visualNetwork.writes.push({ url, body: payload.body });
        return { status: 204, headers: {}, body: "" };
      }
      throw Object.assign(new Error("Synthetic visual network unavailable"), { code: "NETWORK_UNAVAILABLE" });
    };
  });
}
