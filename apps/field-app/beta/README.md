# 물량 베타 실행기(가상 자료만)

에이전트마다 자리 12개 + 상무 자리 + 대표 자리를 맡아 현장일보 앱을 실제처럼 쓴다. 자리마다 `claude -p`가 행동(일보·AS 방문·승인/반려·안건·마감·Go/Stop)과 불편·개선 의견을 만들고, 실행기가 서버 API로 넣는다.

```
set BASE=https://<데모 서버 주소>
set AGENTS_DIR=<에이전트 설명서 폴더>   (없으면 기본 이름 9개)
node beta/volume.mjs bootstrap            소유자가 이미 있는 서버: out/bootstrap.sql 생성 → npx wrangler d1 execute <DB> --remote --file out/bootstrap.sql
node beta/volume.mjs seed                 가상 회사 5·현장·자리 계정
node beta/volume.mjs run 3 4              3회차, 동시 4
node beta/volume.mjs report               out/요약.md
```
결과: `out/log.jsonl`(자리별 성공·실패), `out/feedback.jsonl`(의견), `out/요약.md`. `out/`은 저장소에 올리지 않는다(로그인 쿠키 포함).
