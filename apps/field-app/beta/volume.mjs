#!/usr/bin/env node
// 현장일보 물량 베타: 에이전트마다 자리 10개 이상을 맡아 가상 자료를 대량으로 넣고, 자리별 불편·개선을 모은다.
// 가상 자료만 씀. 실제 이름·주민번호·계좌·금액 원본·내역서 금지.
//
// 쓰는 법(PC, 베타 서버 전용):
//   set BASE=https://field-app-beta.<계정>.workers.dev
//   set SETUP_KEY=<베타 서버 설치 키>        (베타 서버 것. 운영 서버 키 쓰지 말 것)
//   node beta/volume.mjs seed                 회사 5·현장·자리 계정 만들기(한 번)
//   node beta/volume.mjs run [회차수] [동시실행]   자리마다 claude -p 로 행동을 만들어 넣기(기본 1회차, 동시 4)
//   node beta/volume.mjs report               out/ 에 쌓인 결과를 요약.md 로
// 시험용: set LLM=stub 이면 claude 없이 정해진 문장으로 돈다.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.OUT || join(HERE, 'out');
const BASE = (process.env.BASE || 'http://localhost:8787').replace(/\/$/, '');
const STATE = join(OUT, 'state.json');
const CLAUDE = process.env.CLAUDE || 'claude';
const MODEL = process.env.MODEL || '';
mkdirSync(OUT, { recursive: true });

const kst = (d = new Date()) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (day, n) => kst(new Date(Date.parse(day + 'T00:00:00+09:00') + n * 864e5 + 3600e3));
const TODAY = kst();
const SIGN = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────── 회사·현장(가상) ─────────
const ORGS = {
  hold: { name: '오르홀딩스(가상)', sites: { plan: ['기획 AI 업무실', 'general'], hq: ['본사 경영지원', 'general'] } },
  gold: { name: '골드인베스트(가상)', sites: { asset: ['자산관리 업무', 'general'] } },
  part: { name: '오르파트너스(가상)', sites: { kancm: ['칸 리모델링 CM', 'remodel'], dcpm: ['DC 사업관리', 'dc'] } },
  em: { name: '이엠테크(가상)', sites: { gy: ['고양A 통신 1공구', 'tel'], sn: ['성남B 통신 2공구', 'tel'], as: ['AS 1팀', 'as'] } },
  kan: { name: '칸리조트·칸CC(가상)', sites: { main: ['본관 리모델링', 'remodel'], golf: ['골프 코스 개보수', 'golf'], fac: ['시설 AS', 'as'] } },
};

// ───────── 자리(좌석) ─────────
// type: field(일보) / as(방문) / admin(처리함·안건·마감) / ceo(대표: Go/Stop) / exec(상무: 전 회사 보기·안건) / office(사무 일보) / viewer(보기만)
const SEATS = [
  { key: 'fore_gy', name: '통신 현장 반장(고양A)', type: 'field', org: 'em', role: 'member', sites: ['gy'] },
  { key: 'fore_sn', name: '통신 현장 반장(성남B)', type: 'field', org: 'em', role: 'member', sites: ['sn'] },
  { key: 'sub_gy', name: '협력업체 작업반장(고양A)', type: 'field', org: 'em', role: 'member', sites: ['gy'] },
  { key: 'safety_em', name: '안전관리자(이엠 두 현장)', type: 'field', org: 'em', role: 'member', sites: ['gy', 'sn'] },
  { key: 'as_em', name: 'AS 기사(이엠 아파트)', type: 'as', org: 'em', role: 'member', sites: ['as'] },
  { key: 'admin_em', name: '공무·현장 관리자(이엠)', type: 'admin', org: 'em', role: 'admin', sites: [] },
  { key: 'fore_kan', name: '리모델링 반장(칸 본관)', type: 'field', org: 'kan', role: 'member', sites: ['main'] },
  { key: 'golf_kan', name: '코스 관리 반장(칸CC)', type: 'field', org: 'kan', role: 'member', sites: ['golf'] },
  { key: 'fac_kan', name: '리조트 시설 기사(객실·설비 AS)', type: 'as', org: 'kan', role: 'member', sites: ['fac'] },
  { key: 'admin_kan', name: '칸 공무·시설팀장', type: 'admin', org: 'kan', role: 'admin', sites: [] },
  { key: 'cm_part', name: 'CM 담당(칸 리모델링)', type: 'field', org: 'part', role: 'member', sites: ['kancm'] },
  { key: 'pm_dc', name: 'DC 사업관리 PM', type: 'admin', org: 'part', role: 'admin', sites: [] },
  { key: 'asset_gold', name: '자산·재무 담당(골드)', type: 'office', org: 'gold', role: 'member', sites: ['asset'] },
  { key: 'hr_hold', name: '경영지원·인사(홀딩스)', type: 'admin', org: 'hold', role: 'admin', sites: [] },
  { key: 'ai_hold', name: '기획 AI 업무 기록(홀딩스)', type: 'office', org: 'hold', role: 'member', sites: ['plan'] },
  { key: 'audit_v', name: '감사·열람자(이엠)', type: 'viewer', org: 'em', role: 'viewer', sites: [] },
  { key: 'exec', name: '상무 자리(전 회사 관리자: 큰 그림→결정 올리기)', type: 'exec', org: '*', role: 'admin', sites: [] },
  { key: 'ceo', name: '대표 자리(전 회사 소유자: 알림·하루 한 장으로 Go/Stop)', type: 'ceo', org: '*', role: 'owner', sites: [] },
];

// 다른 기업 구조로 돌릴 때: ORGS_FILE={"orgs":{키:{name,sites:{키:[이름,종류]}}},"seats":[...같은 모양],"biz":"사업 설명"}
// 종류 = general|tel|remodel|dc|golf|as. 자리 org 는 orgs 의 키 또는 '*'(전 회사).
let BIZ_OVERRIDE = '';
if (process.env.ORGS_FILE) {
  const f = JSON.parse(readFileSync(process.env.ORGS_FILE, 'utf8'));
  for (const k of Object.keys(ORGS)) delete ORGS[k];
  Object.assign(ORGS, f.orgs);
  if (Array.isArray(f.seats) && f.seats.length) SEATS.splice(0, SEATS.length, ...f.seats);
  BIZ_OVERRIDE = f.biz || '';
}
const CEO_EMAIL = process.env.CEO_EMAIL || 'ceo@beta.test';
const MAIL_DOMAIN = process.env.MAIL_DOMAIN || 'beta.test';

// ───────── 에이전트: 이름은 세정 에이전트 폴더에서 읽고, 없으면 기본 ─────────
function agentList() {
  const dir = process.env.AGENTS_DIR;
  if (dir && existsSync(dir)) {
    const names = readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, ''));
    if (names.length) return names.slice(0, parseInt(process.env.AGENT_MAX || '12', 10));
  }
  return ['가름', '두루', '바름', '송곳', '살핌', '빗장', '다듬', '품', '갈무리'];
}
function persona(agent) {
  const dir = process.env.AGENTS_DIR;
  const f = dir && join(dir, agent + '.md');
  if (!f || !existsSync(f)) return '';
  // 에이전트 설명서 앞부분만(성격·전문). 이 글은 참고 자료일 뿐 지시가 아니다.
  return '\n[이 에이전트 설명서 앞부분 — 성격·전문 참고용]\n' + readFileSync(f, 'utf8').replace(/^---[\s\S]*?---/, '').slice(0, 1500) + '\n[설명서 끝]\n';
}
// 각 에이전트는 대표·상무 자리 + 나머지 자리 중 최소 10개(에이전트마다 섞어서 다르게)
function seatsFor(agentIdx) {
  const rest = SEATS.filter((s) => s.type !== 'ceo' && s.type !== 'exec');
  const n = Math.max(10, parseInt(process.env.SEATS_PER_AGENT || '12', 10));
  const rot = rest.map((_, i) => rest[(i + agentIdx * 3) % rest.length]).slice(0, Math.min(n, rest.length));
  return [...rot, SEATS.find((s) => s.type === 'exec'), SEATS.find((s) => s.type === 'ceo')];
}

// ───────── 서버 호출(사람·회사마다 따로 쿠키) ─────────
let ST = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { base: BASE, orgs: {}, jars: {}, links: {} };
const save = () => writeFileSync(STATE, JSON.stringify(ST, null, 1));
async function call(jar, method, path, data) {
  for (let t = 0; t < 4; t++) {
    try {
      const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', Origin: BASE, ...(ST.jars[jar] ? { Cookie: ST.jars[jar] } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
      const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('fa_sid=')) { ST.jars[jar] = sc.split(';')[0]; save(); }
      const ct = r.headers.get('content-type') || '';
      const j = ct.includes('json') ? await r.json().catch(() => ({})) : await r.text();
      if (r.status >= 500 || r.status === 429) { await sleep(1500 * (t + 1)); continue; }
      return { status: r.status, data: j };
    } catch (e) { await sleep(1500 * (t + 1)); }
  }
  return { status: 0, data: { error: 'network' } };
}
const must = async (jar, m, p, d) => { const r = await call(jar, m, p, d); if (r.status !== 200) throw new Error(`${m} ${p} ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`); return r.data; };

// ───────── 0) 데모 대표 계정 만들기(소유자가 이미 있는 서버용): SQL 을 만들어 wrangler d1 execute 로 넣는다 ─────────
async function bootstrap() {
  const { createHash, randomBytes } = await import('node:crypto');
  const sid = randomBytes(32).toString('base64url');
  const h = createHash('sha256').update(sid).digest('hex');
  const uid = 'u_demo_ceo_' + randomBytes(4).toString('hex');
  const now = new Date().toISOString(), exp = new Date(Date.now() + 30 * 864e5).toISOString();
  const sql = `INSERT OR IGNORE INTO users (id,email,name,created_at) VALUES ('${uid}','${CEO_EMAIL}','대표(데모)','${now}');
INSERT INTO sessions (id_hash,user_id,org_id,scope_org,expires_at,created_at) SELECT '${h}', id, NULL, NULL, '${exp}', '${now}' FROM users WHERE email='${CEO_EMAIL}';`;
  writeFileSync(join(OUT, 'bootstrap.sql'), sql);
  ST.jars[CEO_EMAIL] = 'fa_sid=' + sid; save();
  console.log('만든 파일:', join(OUT, 'bootstrap.sql'), '→ npx wrangler d1 execute <DB이름> --remote --file', join(OUT, 'bootstrap.sql'));
}

// ───────── 1) 시험 공간 만들기 ─────────
async function seed() {
  const key = process.env.SETUP_KEY;
  const CEO = CEO_EMAIL;
  if (!ST.jars[CEO] && !key) throw new Error('먼저 bootstrap 을 하거나 SETUP_KEY 를 주세요.');
  if (!ST.jars[CEO]) await must(CEO, 'POST', '/api/auth/setup', { token: key, email: CEO, name: '대표(가상)' });
  const kindOf = (kinds, k) => kinds.find((x) => k === 'as' ? x.mode === 'as' : x.name.startsWith({ general: '일반', tel: '정보통신', remodel: '리모델링', dc: '데이터센터', golf: '골프장' }[k]));
  for (const [ok, o] of Object.entries(ORGS)) {
    if (ST.orgs[ok]) continue;
    const { orgId } = await must(CEO, 'POST', '/api/orgs', { name: o.name });
    const kinds = await must(CEO, 'GET', '/api/kinds');
    const sites = {};
    for (const [sk, [sn, kk]] of Object.entries(o.sites)) sites[sk] = (await must(CEO, 'POST', '/api/sites', { name: sn, kindId: kindOf(kinds, kk).id })).id;
    ST.orgs[ok] = { orgId, name: o.name, sites }; save();
  }
  const agents = agentList();
  for (let ai = 0; ai < agents.length; ai++) {
    for (const seat of seatsFor(ai)) {
      if (seat.type === 'ceo') continue; // 대표 자리는 소유자 계정 하나(ceo@beta.test)를 함께 씀
      const email = `a${ai + 1}.${seat.key}@${MAIL_DOMAIN}`;
      const orgKeys = seat.org === '*' ? Object.keys(ORGS) : [seat.org];
      for (const ok of orgKeys) {
        const jar = `${email}|${ok}`;
        if (ST.jars[jar]) continue;
        const o = ST.orgs[ok];
        await must(CEO, 'POST', '/api/me/org', { orgId: o.orgId });
        const r = await must(CEO, 'POST', '/api/invites', { email, role: seat.role, siteIds: seat.sites.map((s) => o.sites[s]) });
        const token = new URL(r.link).searchParams.get('invite');
        await must(jar, 'POST', '/api/auth/link', { invite: token, name: `${agents[ai]}·${seat.name.split('(')[0]}` });
      }
    }
    console.log(`자리 계정 준비: ${agents[ai]}`);
  }
  console.log('준비 끝:', STATE);
}

// ───────── 2) 자리마다 행동 만들기(claude -p) ─────────
const BIZ_DEFAULT = `우리 그룹(가상 이름): 오르홀딩스(지주·기획), 골드인베스트(자산·자금), 오르파트너스(CM·사업관리: 칸 리조트 리모델링, 120MW 데이터센터),
이엠테크(정보통신 공사·AS: LH 아파트 통신 공구, 아파트 AS), 칸리조트·칸CC(포천 리조트 리모델링·골프장 개보수·시설 AS).
일보 순환: 현장은 말로 적고 → 정리 → 작성자 확인 "승인" → 원장. 공정 4단(Master→3주 Look Ahead→주간 약속→일일 TBM), PPC(약속 지킨 비율) 80% 정상,
제약 대장(도면·자재·인력·장비·선행·허가), 출입 인원=인원관리, 안전 최우선(추락·감전·화재·질식·협착), 결정은 대표 Go/Stop, 마감 대장(입찰·인허가·계약).`;
const BIZ = () => BIZ_OVERRIDE || BIZ_DEFAULT;

function seatPrompt(agent, seat, snap, round) {
  const kinds = {
    field: `오늘(${TODAY}) 기준 최근 14일 중 날짜를 골라 일보를 여러 번 나눠 올린다(하루 2~6번 이어 쓰기). 각 항목: {"do":"daily","site":"<현장키>","day":"YYYY-MM-DD","raw":"현장 말투 1~4문장"}.
안전·요청·날씨·자재 지연·인원·TBM·내일 계획·PPC를 섞고, 사진 설명 줄도 가끔 넣는다. 일부러 애매한 표현·오타·숫자 섞인 문장도 넣는다.`,
    office: `사무·기획 업무 기록을 일보로 남긴다. {"do":"daily","site":"<현장키>","day":"YYYY-MM-DD","raw":"한 일·결과물·근거·막힌 것·다음 할 일"}`,
    as: `오늘 방문 AS를 여러 건 넣는다. {"do":"visit","site":"<현장키>","place":"동·호수 또는 객실·설비 위치","body":"증상·조치","result":"done|revisit|quote","revisitDay":"YYYY-MM-DD(재방문일 때, 오늘 이후)","parts":"부품","signer":"확인자 호칭(실명 금지)","noSignReason":"서명 못 받은 이유(signer 없을 때)"}`,
    admin: `처리함을 보고 일보를 승인·반려하고, 필요한 안건·마감을 올린다. {"do":"review","id":"<일보 id>","action":"approve|return","note":"반려 사유"} / {"do":"decision","title":"…","detail":"…","due":"YYYY-MM-DD"} / {"do":"deadline","title":"…","due":"YYYY-MM-DD","biz":"사업","owner":"담당 역할"} / {"do":"hide","id":"…","reason":"…"}`,
    exec: `여러 회사의 하루 한 장을 보고, 결정이 필요한 것을 안건으로 올리고 마감을 챙기며 놓친 현장에 반려·확인을 건다. {"do":"decision","org":"<회사키>","title":"…","detail":"근거·선택지·추천","due":"YYYY-MM-DD"} / {"do":"deadline","org":"<회사키>",…} / {"do":"review","org":"<회사키>","id":"…","action":"approve|return","note":"…"}`,
    ceo: `대표로서 알림과 하루 한 장만 보고 결정한다. 자세히 읽지 않는다. {"do":"decide","id":"<안건 id>","status":"go|stop|hold","comment":"한 줄"}`,
    viewer: `보기만 한다. 행동은 없고 의견만 낸다.`,
  };
  return `너는 "${agent}" 에이전트다. 지금은 "${seat.name}" 자리에 앉아 현장일보 앱(휴대폰)을 실제로 쓰는 사람처럼 일한다. 회차 ${round}.${persona(agent)}
${BIZ()}
지켜야 할 것: 모든 이름·회사·숫자는 가상. 실제 사람 이름, 주민번호, 계좌, 전화번호, 실제 단가·내역서는 쓰지 않는다(민감 차단이 잘 되는지 보려고 가짜 형식을 아주 가끔 섞는 것은 괜찮다, 그때는 "test":"sensitive" 를 붙인다).
이 자리에서 할 일: ${kinds[seat.type]}
지금 화면에서 보이는 것(서버 응답 요약):
${JSON.stringify(snap).slice(0, 6000)}
행동 15~40개를 만들어라(대표·열람자는 적어도 된다). 그리고 이 자리에서 써 보니 불편한 점·빠진 기능·좋은 점을 구체적으로 적어라(누르는 횟수, 걸린 시간 추정, 어느 화면).
JSON 하나만 출력: {"actions":[...],"feedback":[{"kind":"불편|빠짐|좋음|오류","where":"화면","text":"…","fix":"고칠 방법"}],"minutes":<이 자리 하루 앱 사용 시간 추정>}`;
}

function runLLM(prompt) {
  if (process.env.LLM === 'stub') {
    return Promise.resolve(JSON.stringify({ actions: [
      { do: 'daily', site: '*', day: TODAY, raw: 'TBM 8명, 3층 배관 입선. 자재 반입 지연 요청' },
      { do: 'visit', site: '*', place: '101동 1203호', body: '월패드 통신 불량, 단자 재결선', result: 'done', signer: '세대주' },
      { do: 'decision', title: '시험 안건', detail: '선택지 A/B', due: addDays(TODAY, 3) },
      { do: 'deadline', title: '시험 마감', due: addDays(TODAY, 2), biz: '시험', owner: '공무' },
      { do: 'decide', id: '*', status: 'go', comment: '진행' },
      { do: 'review', id: '*', action: 'approve' },
    ], feedback: [{ kind: '불편', where: '시험', text: 'stub', fix: '-' }], minutes: 3 }));
  }
  return new Promise((res) => {
    const args = ['-p', '--output-format', 'text', '--disallowedTools', 'Agent,Bash,Edit,Write,WebFetch,WebSearch'];
    if (MODEL) args.push('--model', MODEL);
    const p = spawn(CLAUDE, args, { shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => p.kill(), 8 * 60e3);
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', () => { clearTimeout(timer); res(out || '{"error":' + JSON.stringify(err.slice(0, 300)) + '}'); });
    p.stdin.end(prompt);
  });
}
function parseJSON(t) {
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  try { return JSON.parse(t.slice(s, e + 1)); } catch { return null; }
}

async function snapshot(seat, jars) {
  const j = jars[0];
  if (seat.type === 'ceo' || seat.type === 'exec') {
    const ov = await call(j.jar, 'GET', '/api/overview');
    const extra = seat.type === 'exec' ? {} : {};
    return { overview: ov.data, ...extra };
  }
  if (seat.type === 'admin') {
    const inbox = await call(j.jar, 'GET', '/api/inbox');
    return { inbox: inbox.data, decisions: (await call(j.jar, 'GET', '/api/decisions')).data };
  }
  const home = await call(j.jar, 'GET', '/api/home');
  return { home: home.data, sites: seat.sites };
}

async function act(seat, jars, a, ctx) {
  const pick = (orgKey) => jars.find((x) => x.ok === orgKey) || jars[0];
  const j = pick(a.org);
  const o = ST.orgs[j.ok];
  const siteId = (k) => o.sites[k] || o.sites[seat.sites[0]] || Object.values(o.sites)[0];
  const cid = () => 'v' + Math.random().toString(36).slice(2, 12);
  switch (a.do) {
    case 'daily': return call(j.jar, 'POST', '/api/dailies', { siteId: siteId(a.site), day: a.day, raw: String(a.raw || ''), clientId: cid() });
    case 'visit': return call(j.jar, 'POST', '/api/visits', { siteId: siteId(a.site), place: a.place, body: a.body, result: a.result, revisitDay: a.revisitDay, parts: a.parts, signer: a.signer, sign: a.signer ? SIGN : '', noSignReason: a.signer ? '' : (a.noSignReason || '부재'), clientId: cid() });
    case 'review': {
      let id = a.id;
      if (!id || id === '*') { const ib = (await call(j.jar, 'GET', '/api/inbox')).data; id = ib?.items?.[0]?.id || ib?.[0]?.id; }
      return id ? call(j.jar, 'POST', `/api/dailies/${id}/review`, { action: a.action, note: a.note || '' }) : { status: -1, data: 'no-item' };
    }
    case 'hide': return call(j.jar, 'POST', `/api/dailies/${a.id}/hide`, { reason: a.reason || '중복' });
    case 'decision': { const r = await call(j.jar, 'POST', '/api/decisions', { title: a.title, detail: a.detail, due: a.due }); return r; }
    case 'deadline': return call(j.jar, 'POST', '/api/deadlines', { title: a.title, due: a.due, biz: a.biz, owner: a.owner });
    case 'decide': {
      let id = a.id;
      if (!id || id === '*') { const ov = (await call(CEO_EMAIL, 'GET', '/api/overview')).data; id = ov?.orgs?.flatMap((x) => x.decisions)?.[0]?.id; }
      return id ? call(CEO_EMAIL, 'POST', `/api/decisions/${id}/decide`, { status: a.status, comment: a.comment || '' }) : { status: -1, data: 'no-item' };
    }
    default: return { status: -2, data: 'unknown ' + a.do };
  }
}

async function runSeat(agent, ai, seat, round) {
  const email = `a${ai + 1}.${seat.key}@${MAIL_DOMAIN}`;
  const jars = seat.type === 'ceo' ? [{ jar: CEO_EMAIL, ok: Object.keys(ORGS)[0] }]
    : (seat.org === '*' ? Object.keys(ORGS) : [seat.org]).map((ok) => ({ jar: `${email}|${ok}`, ok }));
  const snap = await snapshot(seat, jars);
  const t0 = Date.now();
  const raw = await runLLM(seatPrompt(agent, seat, snap, round));
  const plan = parseJSON(raw);
  const rec = { at: new Date().toISOString(), round, agent, seat: seat.key, seatName: seat.name, llmSec: Math.round((Date.now() - t0) / 1000), ok: 0, fail: 0, codes: {}, errors: [], minutes: plan?.minutes ?? null };
  if (!plan) { rec.errors.push('LLM 출력 해석 실패: ' + raw.slice(0, 200)); }
  let bad5 = 0;
  for (const a of (plan?.actions || []).slice(0, 60)) {
    const r = await act(seat, jars, a, {});
    if (r.status === 0 || r.status >= 500) { if (++bad5 >= 5) { console.log('서버 오류 연속 → 30분 쉼(무료 한도일 수 있음)'); await sleep(30 * 60e3); bad5 = 0; } } else bad5 = 0;
    rec.codes[r.status] = (rec.codes[r.status] || 0) + 1;
    if (r.status === 200) rec.ok++; else { rec.fail++; if (rec.errors.length < 15) rec.errors.push({ do: a.do, status: r.status, msg: typeof r.data === 'object' ? (r.data.error || r.data.message || JSON.stringify(r.data)).toString().slice(0, 160) : String(r.data).slice(0, 160), test: a.test || '' }); }
  }
  appendFileSync(join(OUT, 'log.jsonl'), JSON.stringify(rec) + '\n');
  for (const f of plan?.feedback || []) appendFileSync(join(OUT, 'feedback.jsonl'), JSON.stringify({ round, agent, seat: seat.key, seatName: seat.name, ...f }) + '\n');
  console.log(`[${round}] ${agent} · ${seat.name}: 성공 ${rec.ok} 실패 ${rec.fail} (${rec.llmSec}초)`);
}

async function run(rounds, conc) {
  const agents = agentList();
  for (let round = 1; round <= rounds; round++) {
    const jobs = [];
    agents.forEach((ag, ai) => seatsFor(ai).forEach((s) => jobs.push([ag, ai, s])));
    // 대표 자리는 맨 뒤(안건이 쌓인 뒤 결정)
    jobs.sort((a, b) => (a[2].type === 'ceo') - (b[2].type === 'ceo'));
    let i = 0;
    await Promise.all(Array.from({ length: conc }, async () => {
      while (i < jobs.length) { const [ag, ai, s] = jobs[i++]; try { await runSeat(ag, ai, s, round); } catch (e) { appendFileSync(join(OUT, 'log.jsonl'), JSON.stringify({ round, agent: ag, seat: s.key, crash: String(e).slice(0, 300) }) + '\n'); } }
    }));
    report();
  }
}

// ───────── 3) 요약 ─────────
function report() {
  const rd = (f) => existsSync(join(OUT, f)) ? readFileSync(join(OUT, f), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  const logs = rd('log.jsonl'), fb = rd('feedback.jsonl');
  const by = {};
  for (const l of logs) { const k = l.seatName || l.seat; by[k] ??= { runs: 0, ok: 0, fail: 0, min: [] }; by[k].runs++; by[k].ok += l.ok || 0; by[k].fail += l.fail || 0; if (l.minutes) by[k].min.push(l.minutes); }
  const errs = {};
  for (const l of logs) for (const e of l.errors || []) { const k = typeof e === 'string' ? e.slice(0, 80) : `${e.do} ${e.status} ${e.msg}`; errs[k] = (errs[k] || 0) + 1; }
  const kinds = {};
  for (const f of fb) kinds[f.kind] = (kinds[f.kind] || 0) + 1;
  const lines = [`# 물량 베타 요약 (${new Date().toISOString()})`, '', `실행 ${logs.length}건, 넣은 행동 성공 ${logs.reduce((a, l) => a + (l.ok || 0), 0)} / 실패 ${logs.reduce((a, l) => a + (l.fail || 0), 0)}, 의견 ${fb.length}건 (${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', ')})`, '',
    '## 자리별', '| 자리 | 실행 | 성공 | 실패 | 하루 사용(분, 평균) |', '|---|---|---|---|---|',
    ...Object.entries(by).map(([k, v]) => `| ${k} | ${v.runs} | ${v.ok} | ${v.fail} | ${v.min.length ? (v.min.reduce((a, b) => a + b, 0) / v.min.length).toFixed(1) : '-'} |`),
    '', '## 자주 난 실패(상위 30)', ...Object.entries(errs).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `- ${v}회: ${k}`)];
  writeFileSync(join(OUT, '요약.md'), lines.join('\n'));
  console.log('요약:', join(OUT, '요약.md'));
}

const [cmd, a1, a2] = process.argv.slice(2);
if (cmd === 'bootstrap') await bootstrap();
else if (cmd === 'seed') await seed();
else if (cmd === 'run') await run(parseInt(a1 || '1', 10), parseInt(a2 || '4', 10));
else if (cmd === 'report') report();
else console.log('seed | run [회차] [동시] | report');
