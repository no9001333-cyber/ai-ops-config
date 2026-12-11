-- 링크로 들어온 세션은 그 링크의 회사 하나에만 묶는다(다른 회사로 넘어가지 못함).
ALTER TABLE sessions ADD COLUMN scope_org TEXT;
