-- 출퇴근 기록: 앱(1인 현장·명단 체크)·출입 단말기(얼굴 인식)·QR이 같은 칸에 쌓인다. 얼굴 정보는 여기 두지 않음(단말기·현장 서버에만).
CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  in_at TEXT,
  out_at TEXT,
  src TEXT NOT NULL DEFAULT 'app',
  UNIQUE(site_id, user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_att_site_day ON attendance(site_id, day);
