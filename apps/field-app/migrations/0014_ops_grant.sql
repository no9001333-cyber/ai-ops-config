-- 세정 19차: '운영'은 관리자 전원이 아니라 소유자가 사람마다 허가(누가·언제 준 것은 audit 'member.ops')
ALTER TABLE members ADD COLUMN ops INTEGER NOT NULL DEFAULT 0;
