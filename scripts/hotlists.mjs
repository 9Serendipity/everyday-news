import { load } from "cheerio";

const githubOrigin = "https://github.com";
const clsOrigin = "https://www.cls.cn";
const itemLimit = 30;
let snapshot = { expiresAt: 0, boards: [] };
let pending;

async function publicPage(url) {
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(7_000),
    headers: { "User-Agent": "PolicyRadar/1.0", Accept: "text/html, application/rss+xml" }
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

async function githubToday() {
  const $ = load(await publicPage(githubOrigin + "/trending?since=daily"));
  return $("main article h2 a[href]").toArray().flatMap(link => {
    const path = $(link).attr("href");
    if (!/^\/[\w.-]+\/[\w.-]+$/.test(path)) return [];
    return [{ title: path.slice(1), url: githubOrigin + path }];
  });
}

async function kaopuNews() {
  const $ = load(await publicPage("https://kaopunews.com/feed.xml"), { xml: true });
  return $("channel > item").toArray().map(item => ({
    title: $(item).children("title").text().trim(),
    url: $(item).children("link").text().trim()
  }));
}

async function clsHot() {
  const $ = load(await publicPage(clsOrigin + "/"));
  const { props } = JSON.parse($("#__NEXT_DATA__").text());
  return props.pageProps.hotArticleData.flatMap(article => {
    if (!Number.isSafeInteger(article.id) || article.id <= 0) return [];
    return [{ title: article.title?.trim() || article.brief?.trim(), url: clsOrigin + "/detail/" + article.id }];
  });
}

const sources = [
  { id: "github", collect: githubToday },
  { id: "kaopu", collect: kaopuNews },
  { id: "cls", collect: clsHot }
];

async function collectBoard({ id, collect }) {
  const urls = new Set();
  const items = (await collect()).filter(({ title, url }) => {
    if (!title || !url.startsWith("https://") || urls.has(url)) return false;
    urls.add(url);
    return true;
  }).slice(0, itemLimit);
  if (!items.length) throw new Error("Hotlist source returned no entries");
  return { id, status: "ok", updatedAt: new Date().toISOString(), items };
}

async function updateBoards() {
  const results = await Promise.allSettled(sources.map(collectBoard));
  const boards = results.map((result, index) => {
    if (result.status === "fulfilled") return result.value;
    const id = sources[index].id;
    console.warn("热榜读取失败", id, result.reason?.message);
    const previous = snapshot.boards.find(board => board.id === id);
    return previous?.items.length
      ? { ...previous, status: "stale" }
      : { id, status: "error", items: [] };
  });
  snapshot = { expiresAt: Date.now() + 60_000, boards };
  return boards;
}

export async function readHotlists() {
  if (Date.now() < snapshot.expiresAt) return snapshot.boards;
  pending ??= updateBoards().finally(() => { pending = undefined; });
  return pending;
}
