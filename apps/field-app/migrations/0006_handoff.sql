-- 사파리에서 로그인한 사람이 홈 화면에 설치한 앱으로 옮겨 갈 때 쓰는 일회용 코드(10분)
CREATE TABLE handoffs (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  org_id TEXT,
  scope_org TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
