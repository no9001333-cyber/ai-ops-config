-- 지휘 계통: 반장(반 이름)·반 인원·현장 일보 1장(소장 확정 → 운영 확정)·지시 전달(부모 지시)
ALTER TABLE site_members ADD COLUMN crew TEXT NOT NULL DEFAULT '';
ALTER TABLE dailies ADD COLUMN people INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN parent_id TEXT;
CREATE TABLE IF NOT EXISTS site_reports (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  day TEXT NOT NULL,
  raw TEXT NOT NULL,
  people INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'confirmed' CHECK (state IN ('confirmed','approved','returned')),
  boss_id TEXT NOT NULL,
  reviewer_id TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (site_id, day)
);
CREATE INDEX IF NOT EXISTS site_reports_org ON site_reports(org_id, day);
CREATE TABLE IF NOT EXISTS site_report_revisions (
  report_id TEXT NOT NULL, raw TEXT NOT NULL, state TEXT NOT NULL, saved_by TEXT NOT NULL, saved_at TEXT NOT NULL
);
