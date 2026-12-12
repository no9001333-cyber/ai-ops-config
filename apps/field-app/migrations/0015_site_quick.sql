-- 12-12 상무님 결정: 1~3일 행사 현장은 소장 확정 = 최종(운영 확정 생략). 사고 경로는 그대로.
ALTER TABLE sites ADD COLUMN quick INTEGER NOT NULL DEFAULT 0;
