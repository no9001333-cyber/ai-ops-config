-- 작업자 명부(앱 계정 없는 사람). 등록 관문 = 신규자 안전교육 자리: 동의 → 이수증 번호 → 현장 신규자 교육 이수 → 반 지정 → 소장 승인 = 출입 허용.
-- 얼굴 사진·특징값은 여기 두지 않음(게이트·현장 서버에만). 주민번호·계좌·전화 없음.
CREATE TABLE IF NOT EXISTS workers (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  crew TEXT NOT NULL DEFAULT '',
  trade TEXT NOT NULL DEFAULT '',
  cert_no TEXT NOT NULL DEFAULT '',
  basic_edu_date TEXT,
  site_edu_at TEXT,
  license_expiry TEXT,
  consent_at TEXT,
  face_consent INTEGER NOT NULL DEFAULT 0,
  card_no TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  block_reason TEXT NOT NULL DEFAULT '',
  approved_by TEXT,
  approved_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workers_site ON workers(site_id, state);
