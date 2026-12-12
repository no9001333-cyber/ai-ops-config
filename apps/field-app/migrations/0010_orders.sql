-- 내려가는 지시: 대표·책임자·운영 → 현장. 기한이 있고, 받은 사람마다 확인·진행·했음·못 함(이유)을 남긴다.
-- 기록은 지우지 않는다(상태가 바뀌면 줄을 더 쌓음).
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  site_id TEXT,              -- 현장 전체(NULL이면 회사 전체)
  to_user TEXT,              -- 한 사람(있으면 이 사람만)
  to_role TEXT NOT NULL DEFAULT 'member', -- member=현장 직원, admin=운영
  from_id TEXT NOT NULL,
  said_by TEXT NOT NULL DEFAULT '', -- 말로 한 지시를 운영이 대신 올릴 때 원래 지시한 사람
  text TEXT NOT NULL,
  due TEXT NOT NULL,         -- 기한(YYYY-MM-DD)
  src TEXT NOT NULL DEFAULT 'order', -- order·feedback·return·decision
  ref_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_org ON orders(org_id, created_at);
CREATE TABLE IF NOT EXISTS order_events (
  order_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('seen','doing','done','cannot')),
  reason TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS order_events_o ON order_events(order_id, user_id, at);
