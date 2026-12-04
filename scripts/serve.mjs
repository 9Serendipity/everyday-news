import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import worker, { feedOrigin, isAnalysisServiceRequest } from "./live-feed-worker.mjs";

const previewDigest = process.env.FEED_PREVIEW_KEY_SHA256;
if (previewDigest && !/^[a-f0-9]{64}$/.test(previewDigest)) {
  throw new Error("FEED_PREVIEW_KEY_SHA256 must contain a SHA-256 digest in hexadecimal");
}
const previewHash = previewDigest ? Buffer.from(previewDigest, "hex") : null;

const databasePath = resolve(process.env.FEED_DATABASE_PATH || ".feed/radar.sqlite");
mkdirSync(dirname(databasePath), { recursive: true });
const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS article_analysis (
    article_id TEXT PRIMARY KEY NOT NULL,
    ticket TEXT NOT NULL UNIQUE,
    article_json TEXT NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    result_json TEXT
  );
  CREATE INDEX IF NOT EXISTS article_analysis_started_at ON article_analysis (started_at);
  CREATE TABLE IF NOT EXISTS feed_snapshot (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    checked_at TEXT NOT NULL,
    snapshot_json TEXT NOT NULL
  );
`);
database.exec(readFileSync(new URL("../drizzle/0001_github_repo_analysis.sql", import.meta.url), "utf8"));
database.exec("BEGIN IMMEDIATE");
try {
  const versioned = database.prepare("SELECT 1 FROM pragma_table_xinfo('article_analysis') WHERE name = 'source_title'").get();
  if (!versioned) database.exec(readFileSync(new URL("../drizzle/0002_article_versions.sql", import.meta.url), "utf8"));
  database.exec("COMMIT");
} catch (error) {
  database.exec("ROLLBACK");
  throw error;
}

function boundStatement(statement, parameters = []) {
  return {
    bind: (...values) => boundStatement(statement, values),
    first(column) {
      const row = statement.get(...parameters);
      return (column ? row?.[column] : row) ?? null;
    },
    all: () => ({ results: statement.all(...parameters) }),
    run: () => statement.run(...parameters)
  };
}

const DB = {
  prepare: sql => boundStatement(database.prepare(sql)),
  batch(statements) {
    database.exec("BEGIN");
    try {
      const results = statements.map(statement => statement.all());
      database.exec("COMMIT");
      return results;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
};

const env = {
  DB,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  ANALYSIS_SERVICE_TOKEN_SHA256: process.env.ANALYSIS_SERVICE_TOKEN_SHA256,
  GITHUB_ANALYSIS_ACCESS_SHA256: process.env.GITHUB_ANALYSIS_ACCESS_SHA256,
  useArchive: !previewHash
};
const context = {
  waitUntil(promise) {
    promise.catch(error => console.warn("资讯任务暂缓", error.message));
  }
};

function allowPreviewRequest(request, response) {
  const origin = request.headers.origin;
  const headers = { "Access-Control-Allow-Origin": feedOrigin, "Cache-Control": "no-store" };
  if (origin === feedOrigin && request.method === "OPTIONS") {
    response.writeHead(204, {
      ...headers,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "X-Policy-Preview, X-Analysis-Ticket"
    }).end();
    return false;
  }
  const key = request.headers["x-policy-preview"];
  if (origin === feedOrigin && typeof key === "string"
    && timingSafeEqual(createHash("sha256").update(key).digest(), previewHash)) return true;
  response.writeHead(403, headers).end();
  return false;
}

async function respond(incoming, outgoing) {
  incoming.resume();
  try {
    const url = new URL(incoming.url, "http://policy-radar.local");
    if (url.pathname === "/health" && incoming.method === "GET") {
      outgoing.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    const request = new Request(url, { method: incoming.method, headers: incoming.headers });
    if (previewHash && !await isAnalysisServiceRequest(request, env) && !allowPreviewRequest(incoming, outgoing)) return;
    const response = await worker.fetch(request, env, context);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body && incoming.method !== "HEAD") {
      await pipeline(Readable.fromWeb(response.body), outgoing);
    } else outgoing.end();
  } catch (error) {
    console.warn("资讯服务暂不可用", error.message);
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(500).end();
  }
}

const port = Number(process.env.PORT || 8080);
const server = createServer(respond);
server.listen(port, "0.0.0.0", () => {
  console.log("Policy Radar API listening on port " + server.address().port);
});
