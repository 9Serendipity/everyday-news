CREATE TABLE article_analysis_versions (
  article_id TEXT NOT NULL,
  ticket TEXT PRIMARY KEY NOT NULL,
  article_json TEXT NOT NULL,
  source_title TEXT GENERATED ALWAYS AS (json_extract(article_json, '$.title')) VIRTUAL NOT NULL,
  source_day TEXT GENERATED ALWAYS AS (json_extract(article_json, '$.day')) VIRTUAL NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  result_json TEXT,
  UNIQUE (article_id, source_title, source_day)
);
--> statement-breakpoint
INSERT INTO article_analysis_versions (article_id, ticket, article_json, started_at, finished_at, result_json)
SELECT article_id, ticket, article_json, started_at, finished_at, result_json FROM article_analysis;
--> statement-breakpoint
DROP TABLE article_analysis;
--> statement-breakpoint
ALTER TABLE article_analysis_versions RENAME TO article_analysis;
--> statement-breakpoint
CREATE INDEX article_analysis_started_at ON article_analysis (started_at);
