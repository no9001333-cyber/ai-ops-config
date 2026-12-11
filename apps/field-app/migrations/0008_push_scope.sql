-- 알림 구독을 회사에 묶는다: org_id 가 있으면 그 회사 알림만, 없으면(여러 회사 소유자) 전부. skip_orgs = 로그인 끊긴 회사(쉼표).
ALTER TABLE push_subs ADD COLUMN org_id TEXT;
ALTER TABLE push_subs ADD COLUMN skip_orgs TEXT NOT NULL DEFAULT '';
