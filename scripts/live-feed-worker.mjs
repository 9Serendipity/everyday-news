import { beijingDays, collect, sources } from "./sources.mjs";
import { analyzeWithTicket, findArticleAnalyses, prepareAnalyses } from "./article-analysis.mjs";
import { bearerMatches } from "./access.mjs";
import { readHotlists } from "./hotlists.mjs";
import { runGithubAnalysis } from "./github-analysis.mjs";

export const feedOrigin = "https://9serendipity.github.io";
const archiveUrl = "https://raw.githubusercontent.com/9Serendipity/everyday-news/feed-archive/archive.json";
const apiHeaders = { "Access-Control-Allow-Origin": feedOrigin, "Cache-Control": "no-store" };
const analysisLimit = 50;

export async function isAnalysisServiceRequest(request, env) {
  if (request.headers.has("Origin")) return false;
  const path = new URL(request.url).pathname;
  const allowed = request.method === "GET" && path === "/latest"
    || request.method === "POST" && ["/refresh", "/analysis-tickets", "/analyse"].includes(path);
  return allowed && bearerMatches(request.headers.get("Authorization"), env.ANALYSIS_SERVICE_TOKEN_SHA256);
}

function sourceState({ id, name, shortName, url }, status, checkedAt) {
  return { id, name, shortName, url, status, checkedAt };
}

async function storedSnapshot(db) {
  const data = await db.prepare("SELECT snapshot_json FROM feed_snapshot WHERE id = 1").first("snapshot_json");
  return data ? JSON.parse(data) : null;
}

async function archivedSnapshot(useArchive = true) {
  if (!useArchive) {
    return {
      checkedAt: null,
      days: beijingDays(),
      sources: sources.map(source => sourceState(source, "pending", null)),
      items: []
    };
  }
  const response = await fetch(archiveUrl, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error("无法读取上次发布的资讯");
  const { items } = await response.json();
  const lastDay = items.map(item => item.day).sort().at(-1);
  const days = lastDay ? beijingDays(Date.parse(lastDay + "T12:00:00+08:00")) : [];
  const retained = items.filter(item => days.includes(item.day));
  return {
    checkedAt: null,
    days,
    sources: sources.map(source => sourceState(source, retained.some(item => item.sourceId === source.id) ? "ok" : "pending", null)),
    items: retained
  };
}

async function withSavedAnalyses(db, snapshot, aiEnabled) {
  const pending = snapshot.items.filter(item => !item.analysis);
  if (!pending.length) return { ...snapshot, aiEnabled };
  const rows = await findArticleAnalyses(db, pending).all();
  const saved = new Map(rows.results.filter(row => row.result_json).map(row => [row.article_id, JSON.parse(row.result_json)]));
  const items = snapshot.items.map(item => saved.has(item.id) ? { ...item, analysis: saved.get(item.id) } : item);
  return { ...snapshot, aiEnabled, items };
}

async function refreshSnapshot(db, aiEnabled, useArchive) {
  const checkedAt = new Date().toISOString();
  const days = beijingDays(Date.parse(checkedAt));
  const results = await Promise.allSettled(sources.map(source => collect(source, days)));
  const sourceStates = sources.map((source, index) => {
    const result = results[index];
    if (result.status === "rejected") console.warn(source.id + " 查询失败", result.reason?.message);
    return sourceState(source, result.status === "fulfilled" ? "ok" : "error", checkedAt);
  });
  if (sourceStates.every(source => source.status === "error")) return null;

  const previous = await storedSnapshot(db) ?? await archivedSnapshot(useArchive).catch(() => null);
  const retained = previous?.items.filter(item => days.includes(item.day)) ?? [];
  const collected = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
  const merged = new Map(retained.map(item => [item.id, item]));
  for (const item of collected) {
    const older = merged.get(item.id);
    merged.set(item.id, older?.title === item.title && older.day === item.day ? older : item);
  }
  const items = [...merged.values()].sort(
    (first, second) => second.day.localeCompare(first.day) || first.sourceId.localeCompare(second.sourceId)
  );
  const snapshot = { checkedAt, days, sources: sourceStates, items };
  const saved = await db.prepare(
    "INSERT INTO feed_snapshot (id, checked_at, snapshot_json) VALUES (1, ?, ?) " +
    "ON CONFLICT (id) DO UPDATE SET checked_at = excluded.checked_at, snapshot_json = excluded.snapshot_json " +
    "WHERE feed_snapshot.checked_at < excluded.checked_at RETURNING id"
  ).bind(checkedAt, JSON.stringify(snapshot)).first("id");
  const current = await withSavedAnalyses(db, saved ? snapshot : await storedSnapshot(db), aiEnabled);
  const collectedIds = new Set(collected.map(item => item.id));
  const analysisCandidates = aiEnabled
    ? current.items.filter(item => collectedIds.has(item.id) && !item.analysis).map(item => item.id)
    : [];
  return {
    ...current,
    versionedAnalyses: true,
    analysisIds: analysisCandidates.slice(0, analysisLimit),
    ...(analysisCandidates.length > analysisLimit ? { analysisCandidates } : {})
  };
}

async function analysisTickets(url, db) {
  const ids = new Set((url.searchParams.get("ids") ?? "").split(","));
  if (ids.size > analysisLimit || ![...ids].every(id => /^[a-f0-9]{16}$/.test(id))) {
    return Response.json({ error: "invalid article ids" }, { status: 400, headers: apiHeaders });
  }
  const snapshot = await storedSnapshot(db);
  const days = beijingDays();
  const items = snapshot?.items.filter(item => ids.has(item.id) && days.includes(item.day)) ?? [];
  const ready = items.filter(item => item.analysis).map(({ id, title, day, analysis }) => ({ id, title, day, analysis }));
  const pending = items.filter(item => !item.analysis);
  return Response.json(await prepareAnalyses(db, pending, ready), { headers: apiHeaders });
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    const route = url.pathname;
    if (!["/latest", "/refresh", "/analysis-tickets", "/analyse", "/hotlists", "/github-analysis"].includes(route)) return new Response(null, { status: 404 });
    const requestOrigin = request.headers.get("Origin");
    if (requestOrigin && requestOrigin !== feedOrigin) return new Response(null, { status: 403 });
    if (route === "/hotlists") {
      if (request.method !== "GET") return new Response(null, { status: 405, headers: apiHeaders });
      return Response.json({ boards: await readHotlists() }, { headers: apiHeaders });
    }
    if (route === "/github-analysis" && request.method === "OPTIONS" && requestOrigin === feedOrigin) {
      return new Response(null, {
        status: 204,
        headers: { ...apiHeaders, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Authorization" }
      });
    }
    if (route === "/analyse" && request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { ...apiHeaders, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "X-Analysis-Ticket" }
      });
    }
    if (!env.DB) return new Response(null, { status: 503, headers: apiHeaders });
    const key = env.DEEPSEEK_API_KEY?.trim();
    try {
      if (route === "/latest" && request.method === "GET") {
        const snapshot = await storedSnapshot(env.DB) ?? await archivedSnapshot(env.useArchive);
        return Response.json(await withSavedAnalyses(env.DB, snapshot, Boolean(key)), { headers: apiHeaders });
      }
      if (request.method !== "POST") return new Response(null, { status: 405, headers: apiHeaders });
      if (requestOrigin !== feedOrigin && !await isAnalysisServiceRequest(request, env)) {
        return new Response(null, { status: 403, headers: apiHeaders });
      }
      if (route === "/refresh") {
        const result = await refreshSnapshot(env.DB, Boolean(key), env.useArchive);
        return result ? Response.json(result, { headers: apiHeaders }) : new Response(null, { status: 503, headers: apiHeaders });
      }
      if (route === "/github-analysis") {
        if (!await bearerMatches(request.headers.get("Authorization"), env.GITHUB_ANALYSIS_ACCESS_SHA256)) {
          return new Response(null, { status: 403, headers: apiHeaders });
        }
        if (!key) return new Response(null, { status: 503, headers: apiHeaders });
        const job = runGithubAnalysis(env.DB, url.searchParams.get("repo"), { key });
        context.waitUntil(job.catch(() => {}));
        return Response.json(await job, { headers: apiHeaders });
      }
      if (!key) return new Response(null, { status: 503, headers: apiHeaders });
      if (route === "/analysis-tickets") return await analysisTickets(url, env.DB);
      if (route === "/analyse") {
        const ticket = request.headers.get("X-Analysis-Ticket");
        if (!/^[a-f0-9-]{36}$/.test(ticket ?? "")) return new Response(null, { status: 403, headers: apiHeaders });
        const job = analyzeWithTicket(env.DB, ticket, { key });
        context.waitUntil(job.catch(() => {}));
        const result = await job;
        return Response.json(result, { status: result.state === "unknown" ? 403 : 200, headers: apiHeaders });
      }
      return new Response(null, { status: 405, headers: apiHeaders });
    } catch (error) {
      console.warn("资讯服务暂不可用", error.message);
      return new Response(null, { status: 503, headers: apiHeaders });
    }
  }
};
