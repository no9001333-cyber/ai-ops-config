-- 일보를 고칠 때 이전 원문을 지우지 않고 남긴다.
CREATE TABLE daily_revisions (
  id TEXT PRIMARY KEY,
  daily_id TEXT NOT NULL REFERENCES dailies(id),
  raw TEXT NOT NULL,
  state TEXT,
  reviewed_at TEXT,
  saved_by TEXT NOT NULL,
  saved_at TEXT NOT NULL
);
CREATE INDEX daily_revisions_daily ON daily_revisions(daily_id);
