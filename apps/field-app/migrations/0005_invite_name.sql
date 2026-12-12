-- 이메일 없는 직원 초대(카톡 링크만): 초대할 때 적은 이름·직함을 링크에 붙여 둔다.
ALTER TABLE invites ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE invites ADD COLUMN title TEXT NOT NULL DEFAULT '';
