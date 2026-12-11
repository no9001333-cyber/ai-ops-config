# 현장일보 (field-app)

현장 직원이 휴대폰으로 일보를 쓰고, 현장별 양식에 맞춰 자동 정리하고, 담당자가 승인하는 업무 앱입니다.
회사(조직)마다 자료가 완전히 나뉘어 있어 여러 회사에 팔 수 있는 구조입니다.

## 할 수 있는 일
- **로그인:** 이메일로 받은 6자리 코드(비밀번호 없음). 10분 유효, 5회 틀리면 무효, 시간당 5회까지.
- **회사·권한:** 소유자 / 관리자 / 직원 / 열람 4등급. 초대 링크(7일, 그 이메일로만)로만 가입. 내보내면 즉시 접속 끊김(쓴 일보는 남음).
- **현장:** 현장마다 유형(정보통신·리모델링·데이터센터·골프장·일반 건축, 추가 가능)과 담당 승인자, 배정 직원 지정.
- **일보:** 말이나 글로 쓰기 → 현장 양식대로 자동 정리(빠진 항목 표시) → 저장 → 승인 / 반려(사유) / 되돌리기. 인쇄·PDF.
- **연결 끊김 대비:** 신호가 없으면 휴대폰에 보관했다가 연결되면 자동 전송(중복 저장 방지).
- **결정:** 안건 올리기 → 소유자가 Go / Stop / 보류(이유 기록, 되돌리기 가능).
- **상황판:** 승인 대기, 일보 빠진 현장, D-3 이내 마감.
- **관리:** 구성원·현장·양식·마감·엑셀(CSV) 내보내기·활동 기록(지울 수 없음).
- **민감 정보 차단:** 주민번호·계좌·카드번호·여권 등은 휴대폰과 서버 양쪽에서 저장 거부.
- **설치:** 홈 화면에 추가하면 앱처럼 열림(PWA).

## 구조
Cloudflare Workers(서버) + D1(SQLite 데이터베이스) + 정적 화면(public/).
자동 정리는 Anthropic API(서버에서만 호출, 회사별 하루 사용 한도).

## 개발
```bash
npm install
npx wrangler d1 migrations apply DB --local
npx wrangler dev --local --var DEV_MODE:1   # 시험 모드: 로그인 코드가 화면에 보임
npm test          # 서버 시험
npm run typecheck
```

## 배포 (계정·비용 결정 후)
1. Cloudflare 계정에서 `npx wrangler login`
2. `npx wrangler d1 create field_app` → 나온 `database_id`를 wrangler.toml에 넣기
3. `npx wrangler d1 migrations apply DB --remote`
4. 비밀값 넣기(저장소에 절대 올리지 않음):
   `npx wrangler secret put OTP_PEPPER` (아무 긴 무작위 문자열),
   `ANTHROPIC_API_KEY`(자동 정리), `RESEND_API_KEY`·`MAIL_FROM`(로그인 코드 메일)
5. `npm run deploy` → 회사 도메인 연결(예: app.회사도메인)

`DEV_MODE`는 운영에서 반드시 `"0"`입니다(1이면 로그인 코드가 화면에 보임).

## 저장소에 올리지 않는 것
일보 내용, 내역서·단가·도면·계약서, 개인정보, 비밀값(.dev.vars 포함).
