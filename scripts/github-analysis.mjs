import { load } from "cheerio";
import { analyzeRepository } from "./deepseek.mjs";

const githubOrigin = "https://github.com/";
const hashPattern = /^[a-f0-9]{64}$/;
const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const retryAfter = 75_000;
const encoder = new TextEncoder();

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function githubAnalysisAllowed(authorization, verifier) {
  const proof = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? "")?.[1];
  return Boolean(proof && hashPattern.test(verifier ?? "") && await sha256(proof) === verifier);
}

async function loadRepository(repo, request) {
  const response = await request(githubOrigin + repo, {
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
    headers: { "User-Agent": "PolicyRadar/1.0", Accept: "text/html" }
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("GitHub HTTP " + response.status);
  const $ = load(await response.text());
  const description = ($('meta[property="og:description"]').attr("content") ?? "")
    .replace(/(?:^|\s+)Contribute to [\s\S]+? by creating an account on GitHub\.?$/i, "").trim();
  const article = $("article.markdown-body").first();
  article.find("script, style, button").remove();
  const readme = article.text().replace(/\r\n/g, "\n").trim();
  if (!description && !readme) return null;
  return {
    content: { name: repo, description: description.slice(0, 500), readme: readme.slice(0, 6_000) },
    version: await sha256(JSON.stringify([1, repo, description, readme]))
  };
}

export async function runGithubAnalysis(db, repo, settings) {
  if (!repoPattern.test(repo ?? "") || /\/\.{1,2}$/.test(repo)) return { state: "invalid" };
  const repoKey = repo.toLowerCase();
  const repository = await loadRepository(repoKey, settings.request ?? fetch);
  if (!repository) return { state: "no_source" };
  const { content, version } = repository;
  const attempt = crypto.randomUUID();
  const now = Date.now();
  const claimed = await db.prepare(`
    INSERT INTO github_repo_analysis (repo_key, source_version, attempt_id, started_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (repo_key, source_version) DO UPDATE SET
      attempt_id = excluded.attempt_id, started_at = excluded.started_at, finished_at = NULL
    WHERE result_json IS NULL AND started_at <= ?
    RETURNING attempt_id
  `).bind(repoKey, version, attempt, now, now - retryAfter).first();
  if (!claimed) {
    const existing = await db.prepare(
      "SELECT result_json, finished_at FROM github_repo_analysis WHERE repo_key = ? AND source_version = ?"
    ).bind(repoKey, version).first();
    if (existing?.result_json) return { state: "done", cached: true, analysis: JSON.parse(existing.result_json) };
    return { state: existing?.finished_at ? "error" : "running" };
  }

  let analysis;
  try {
    analysis = await analyzeRepository(content, settings);
  } catch (error) {
    console.warn("GitHub 解读未完成", repoKey, error.message);
  }
  await db.prepare(`
    UPDATE github_repo_analysis SET finished_at = ?, result_json = ?
    WHERE repo_key = ? AND source_version = ? AND attempt_id = ?
  `).bind(Date.now(), analysis ? JSON.stringify(analysis) : null, repoKey, version, attempt).run();
  return analysis ? { state: "done", cached: false, analysis } : { state: "error" };
}
