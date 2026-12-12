-- 2판: 자동 표시·숨김, 사진·서명, AS 방문, 휴대폰 알림, 양식 방식(일보/AS)
ALTER TABLE dailies ADD COLUMN tags TEXT NOT NULL DEFAULT '';
ALTER TABLE dailies ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kinds ADD COLUMN mode TEXT NOT NULL DEFAULT 'daily';

CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  daily_id TEXT NOT NULL REFERENCES dailies(id),
  visit_id TEXT,
  kind TEXT NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo','sign')),
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  bytes INTEGER NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX photos_daily ON photos(daily_id);

CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  daily_id TEXT NOT NULL REFERENCES dailies(id),
  place TEXT NOT NULL,
  arrived_at TEXT NOT NULL,
  done_at TEXT,
  body TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT 'done' CHECK (result IN ('done','revisit','quote')),
  revisit_day TEXT NOT NULL DEFAULT '',
  parts TEXT NOT NULL DEFAULT '',
  signer TEXT NOT NULL DEFAULT '',
  no_sign_reason TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX visits_daily ON visits(daily_id);

CREATE TABLE push_subs (
  endpoint_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX push_user ON push_subs(user_id);

-- 같은 알림 두 번 안 보내기·하루 상한
CREATE TABLE alerts_sent (
  key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX alerts_user_day ON alerts_sent(user_id, day);

-- 오프라인 재전송 중복 막기(덧붙이기·방문 포함)
CREATE TABLE client_ids (
  org_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  target TEXT NOT NULL,
  PRIMARY KEY (org_id, client_id)
);
