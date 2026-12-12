-- 카톡 안 브라우저로 처음 연 뒤 사파리·홈 화면 앱에서 같은 링크를 다시 누를 수 있게: 첫 사용 후 24시간 안 3번까지
ALTER TABLE invites ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
