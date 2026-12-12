-- 책임자 피드백: 보고 화면에서 일보에 한마디 남김 → 쓴 사람 화면에 보임
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  daily_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_daily ON feedback(daily_id, created_at);
