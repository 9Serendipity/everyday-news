import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { sha256 } from "../scripts/access.mjs";
import { feedOrigin } from "../scripts/live-feed-worker.mjs";
import { beijingDays } from "../scripts/sources.mjs";
import { requestAnalyses } from "../site/analysis-client.js";

const root = new URL("../", import.meta.url);
const preload = new URL("./fixtures/upstream.mjs", import.meta.url).href;
const run = promisify(execFile);

async function environment(t) {
  const dir = await mkdtemp(join(tmpdir(), "policy-radar-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    ...process.env, PORT: "0", FEED_ARCHIVE_PATH: join(dir, "archive.json"), FEED_OUTPUT_PATH: join(dir, "feed-data.js"),
    FEED_DATABASE_PATH: join(dir, "db.sqlite"), TEST_SOURCE_TITLE: join(dir, "title"),
    FEED_PREVIEW_KEY_SHA256: "", ANALYSIS_SERVICE_TOKEN_SHA256: "", ANALYSIS_SERVICE_URL: "", ANALYSIS_SERVICE_TOKEN: "",
    DEEPSEEK_API_KEY: "", DEEPSEEK_ANALYSIS_LIMIT: "1"
  };
}

function refresh(env) {
  return run(process.execPath, ["--import", preload, "scripts/refresh.mjs"], { cwd: root, env });
}

async function startApi(t, env) {
  const processApi = spawn(process.execPath, ["--import", preload, "scripts/serve.mjs"], {
    cwd: root, env, stdio: ["ignore", "pipe", "inherit"]
  });
  const exited = once(processApi, "exit");
  t.after(async () => {
    processApi.kill();
    await exited;
  });
  const lines = createInterface({ input: processApi.stdout });
  for await (const line of lines) {
    const port = /listening on port (\d+)/.exec(line)?.[1];
    if (port) return "http://127.0.0.1:" + port;
  }
  throw new Error("Test API exited before listening");
}

test("an all-source failure preserves both snapshot files byte for byte", async t => {
  const env = await environment(t);
  const archive = JSON.stringify({ items: [{ sourceId: "gov", day: "2000-01-01", title: "保留此条" }] });
  const page = "window.POLICY_FEED = " + archive + ";\n";
  await writeFile(env.FEED_ARCHIVE_PATH, archive);
  await writeFile(env.FEED_OUTPUT_PATH, page);
  await writeFile(env.TEST_SOURCE_TITLE, "");
  await assert.rejects(refresh(env), error => error.code === 1 && error.stderr.includes("已保留"));
  assert.equal(await readFile(env.FEED_ARCHIVE_PATH, "utf8"), archive);
  assert.equal(await readFile(env.FEED_OUTPUT_PATH, "utf8"), page);

  await writeFile(env.TEST_SOURCE_TITLE, "信源恢复");
  await refresh(env);
  const updated = JSON.parse(await readFile(env.FEED_ARCHIVE_PATH, "utf8"));
  assert.equal(updated.items[0].title, "信源恢复");
});

test("legacy cache, corrections, CLI authentication and ticket isolation", async t => {
  const env = await environment(t);
  const articleUrl = "https://www.gov.cn/zhengce/test.htm";
  const id = (await sha256(articleUrl)).slice(0, 16);
  const day = beijingDays().at(-1);
  const legacy = { id, sourceId: "gov", url: articleUrl, title: "初次发布", day };
  const token = randomBytes(32).toString("hex");
  const ticket = randomUUID();
  const db = new DatabaseSync(env.FEED_DATABASE_PATH);
  db.exec(await readFile(new URL("drizzle/0000_article_analysis.sql", root), "utf8"));
  db.prepare("INSERT INTO article_analysis (article_id,ticket,article_json,result_json) VALUES (?,?,?,?)")
    .run(id, ticket, JSON.stringify(legacy), JSON.stringify({ summary: "已保存的首版解读" }));
  db.close();
  await writeFile(env.TEST_SOURCE_TITLE, legacy.title);
  const service = await startApi(t, { ...env, ANALYSIS_SERVICE_TOKEN_SHA256: await sha256(token), DEEPSEEK_API_KEY: "fixture" });
  const browserHeaders = { Origin: feedOrigin };
  const cliHeaders = { Authorization: "Bearer " + token };
  const post = (path, headers) => fetch(service + path, { method: "POST", headers });
  const first = await (await post("/refresh", browserHeaders)).json();
  assert.equal(first.items[0].analysis.summary, "已保存的首版解读");

  await writeFile(env.TEST_SOURCE_TITLE, "更正发布");
  const corrected = await (await post("/refresh", browserHeaders)).json();
  assert.equal(corrected.items[0].id, id);
  assert.equal(corrected.items[0].analysis, undefined);
  assert.deepEqual(corrected.analysisIds, [id]);
  assert.equal((await post("/analysis-tickets?ids=" + id)).status, 403);
  assert.equal((await post("/github-analysis", cliHeaders)).status, 403);
  await writeFile(env.TEST_SOURCE_TITLE, "命令行发现的再次更正");
  await refresh({ ...env, ANALYSIS_SERVICE_URL: service, ANALYSIS_SERVICE_TOKEN: token });
  const archive = JSON.parse(await readFile(env.FEED_ARCHIVE_PATH, "utf8"));
  assert.equal(archive.items[0].analysis.summary, "命令行发现的再次更正");
  const previous = await (await post("/analyse", { ...cliHeaders, "X-Analysis-Ticket": ticket })).json();
  assert.equal(previous.analysis.summary, "已保存的首版解读");
  const latest = await (await fetch(service + "/latest")).json();
  assert.equal(latest.items[0].analysis.summary, "命令行发现的再次更正");
  const done = await requestAnalyses(service, [legacy], () => assert.fail("stale article was matched"), cliHeaders);
  assert.equal(done, 0);
});

test("the preview service accepts its CLI token only on article-service routes", async t => {
  const env = await environment(t);
  const token = randomBytes(32).toString("hex");
  const service = await startApi(t, {
    ...env, FEED_PREVIEW_KEY_SHA256: await sha256(randomBytes(32).toString("hex")),
    ANALYSIS_SERVICE_TOKEN_SHA256: await sha256(token), DEEPSEEK_API_KEY: "fixture"
  });
  const headers = { Authorization: "Bearer " + token };
  assert.equal((await fetch(service + "/latest")).status, 403);
  assert.equal((await fetch(service + "/latest", { headers })).status, 200);
  const response = await fetch(service + "/analysis-tickets?ids=0123456789abcdef", { method: "POST", headers });
  assert.deepEqual(await response.json(), { ready: [], tickets: [] });
  assert.equal((await fetch(service + "/github-analysis", { method: "POST", headers })).status, 403);
});

test("the bundled demo has a fixed seven-day window with visible articles", async () => {
  const context = { window: {} };
  runInNewContext(await readFile(new URL("site/feed-data.js", root), "utf8"), context);
  const { days, items } = context.window.POLICY_FEED;
  assert.deepEqual([...days], beijingDays(Date.parse(days.at(-1) + "T12:00:00+08:00")));
  assert.ok(items.some(item => days.includes(item.day)));
});
