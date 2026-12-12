// 세정그룹(가상 기업) 인물 정본(roster.yaml)을 그대로 앱에 옮긴다: 회사 6곳·현장·178명 계정.
// 쓰는 법: BASE=… OUT=… ROSTER=…/org/roster.yaml node beta/sejung_seed.mjs  (먼저 volume.mjs bootstrap 으로 CEO 세션 준비, CEO_EMAIL 같게)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const BASE = (process.env.BASE || 'http://localhost:8787').replace(/\/$/, '');
const OUT = process.env.OUT; const CEO = process.env.CEO_EMAIL || 'ceo@sejung.demo';
const ST = JSON.parse(readFileSync(join(OUT, 'state.json'), 'utf8'));
const save = () => writeFileSync(join(OUT, 'state.json'), JSON.stringify(ST, null, 1));
async function call(jar, method, path, data) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', Origin: BASE, ...(ST.jars[jar] ? { Cookie: ST.jars[jar] } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
  const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('fa_sid=')) ST.jars[jar] = sc.split(';')[0];
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(j)}`); return j;
}
// 아주 단순한 roster 읽기(people 목록의 id·name·title·company·unit·level)
const txt = readFileSync(process.env.ROSTER, 'utf8');
const people = [];
let cur = null;
for (const line of txt.split('\n')) {
  let m = /^  - id: (\S+)/.exec(line);
  if (m) { cur = { id: m[1] }; people.push(cur); continue; }
  m = /^    (name|title|company|unit|level): (.+)$/.exec(line);
  if (m && cur) cur[m[1]] = m[2].replace(/^"|"$/g, '').trim();
}
const ORGS = {
  holdings: { name: '세정그룹 홀딩스(데모)', sites: { plan: ['그룹 기획실', 'office'] } },
  development: { name: '세정디벨로프먼트(데모)', sites: { biz: ['사업기획·투자', 'office'], inheo: ['칸CC 인허가', 'office'], am: ['자산운용·임대', 'office'] } },
  'e-and-c': { name: '세정건설(데모)', sites: { kan: ['칸 리조트 리모델링', 'remodel'], kancc: ['칸CC 코스 조성', 'golf'], airjoy: ['에어조이 리모델링', 'remodel'], tel: ['통신 공구(이엠 협력)', 'tel'], dc: ['데이터센터', 'dc'], as: ['시설 AS팀', 'as'] } },
  communications: { name: '세정커뮤니케이션즈(데모)', sites: { brand: ['브랜드·광고', 'event'] } },
  entertainment: { name: '세정엔터테인먼트(데모)', sites: { content: ['콘텐츠·행사', 'event'] } },
  'ai-labs': { name: '세정AI랩스(데모)', sites: { ai: ['AI·데이터', 'office'] } },
};
const kindKey = { general: '일반', tel: '정보통신', remodel: '리모델링', dc: '데이터센터', golf: '골프장', office: '사무', event: '행사' };
ST.sejung ??= { orgs: {}, people: {} };
for (const [ck, o] of Object.entries(ORGS)) {
  if (ST.sejung.orgs[ck]) continue;
  const { orgId } = await call(CEO, 'POST', '/api/orgs', { name: o.name });
  const kinds = await call(CEO, 'GET', '/api/kinds');
  const sites = {};
  for (const [sk, [sn, kk]] of Object.entries(o.sites)) {
    const k = kinds.find((x) => kk === 'as' ? x.mode === 'as' : x.name.startsWith(kindKey[kk]));
    sites[sk] = (await call(CEO, 'POST', '/api/sites', { name: sn, kindId: k.id })).id;
  }
  ST.sejung.orgs[ck] = { orgId, name: o.name, sites }; save();
}
// 현장 배정: 건설은 부서 이름으로 고름, 나머지는 회사 현장 전부
function sitesFor(p) {
  const s = ST.sejung.orgs[p.company].sites;
  if (p.company !== 'e-and-c') return Object.values(s);
  const u = `${p.unit} ${p.title} ${p.id}`;
  const pick = [];
  if (/데이터센터|플랜트|신재생|datacenter|plant/.test(u)) pick.push(s.dc, s.tel);
  if (/토목|도로|터널|인프라|civil|road|tunnel/.test(u)) pick.push(s.kancc);
  if (/건축|주택|분양|정비|견적|arch|house|pmo|schedule|공정/.test(u)) pick.push(s.kan, s.airjoy);
  if (/안전|품질|EHS|safety|quality|ehs|현장|onsite/.test(u)) pick.push(s.kan, s.kancc, s.tel, s.as);
  return pick.length ? [...new Set(pick)] : [s.kan];
}
// 계열사 대표(level ceo)는 그 회사 소유자 = 자기 회사 안건을 직접 결정(2차), 본부장·임원은 관리자
const roleOf = (p) => p.level === 'ceo' ? 'owner' : ['bu', 'exec', 'cos'].includes(p.level) ? 'admin' : 'member';
for (const p of people) {
  if (p.level === 'chair') { ST.sejung.people[p.id] = { ...p, jar: CEO, org: 'holdings' }; continue; }
  if (ST.sejung.people[p.id]) continue;
  const email = `${p.id}@sejung.demo`;
  const o = ST.sejung.orgs[p.company];
  await call(CEO, 'POST', '/api/me/org', { orgId: o.orgId });
  const role = roleOf(p);
  const r = await call(CEO, 'POST', '/api/invites', { email, role, siteIds: role === 'member' ? sitesFor(p) : [] });
  const token = new URL(r.link).searchParams.get('invite');
  const jar = `${email}|${p.company}`;
  await call(jar, 'POST', '/api/auth/link', { invite: token, name: `${p.name}(${p.title})` });
  ST.sejung.people[p.id] = { ...p, jar, org: p.company, role };
  save();
}
console.log('세정 준비 끝:', Object.keys(ST.sejung.people).length, '명');
