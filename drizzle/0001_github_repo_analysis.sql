CREATE TABLE IF NOT EXISTS github_repo_analysis (
  repo_key TEXT NOT NULL,
  source_version TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  result_json TEXT,
  PRIMARY KEY (repo_key, source_version)
);
