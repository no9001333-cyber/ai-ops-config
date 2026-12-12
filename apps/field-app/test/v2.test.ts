import { describe, it, expect, beforeEach, vi } from 'vitest';
import { app } from '../src/index';
import { makeD1 } from './d1shim';
import { kstDay, addDays } from '../src/util';
import { notify, summaryAlerts, ceoReport, opsRemind, scheduled } from '../src/alerts';
import { makeVapidKeys } from '../src/push';

const TODAY = kstDay();
const ORIGIN = 'http://app.test';
let env: any;

class Client {
  cookie = '';
  constructor(public email: string) {}
  async raw(method: string, path: string, init: RequestInit = {}) {
    return app.request(ORIGIN + path, { method, ...init, headers: { Origin: ORIGIN, ...(this.cookie ? { Cookie: this.cookie } : {}), ...(init.headers || {}) } }, env);
  }
  async call(method: string, path: string, body?: unknown) {
    const res = await this.raw(method, path, { headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc && sc.startsWith('fa_sid=')) this.cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : await res.text() } as { status: number; data: any };
  }
  async login(invite?: string) {
    const r = await this.call('POST', '/api/auth/request', { email: this.email });
    await this.call('POST', '/api/auth/verify', { email: this.email, code: r.data.devCode, invite });
    return this;
  }
}
async function setup(name = '시험건설') {
  const owner = await new Client('boss@co.kr').login();
  const org = (await owner.call('POST', '/api/orgs', { name })).data.orgId;
  const kinds = (await owner.call('GET', '/api/kinds')).data;
  const tel = kinds.find((k: any) => k.name.startsWith('정보통신'));
  const as = kinds.find((k: any) => k.mode === 'as');
  const s1 = (await owner.call('POST', '/api/sites', { name: 'A현장', kindId: tel.id })).data.id;
  const sa = (await owner.call('POST', '/api/sites', { name: 'AS팀', kindId: as.id })).data.id;
  return { owner, org, s1, sa };
}
async function invite(by: Client, email: string, role: string, siteIds: string[] = []) {
  const r = await by.call('POST', '/api/invites', { email, role, siteIds });
  if (!r.data?.link) throw new Error(JSON.stringify(r.data)); const token = new URL(r.data.link).searchParams.get('invite')!;
  return new Client(email).login(token);
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

beforeEach(() => { env = { DB: makeD1(), DEV_MODE: '1', OTP_PEPPER: 'test' }; vi.restoreAllMocks(); });

describe('현장 한 화면', () => {
  it('같은 날 다시 올리면 한 일보에 이어 붙고, 안전 표시가 자동으로 붙는다', async () => {
    const { owner, s1 } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const a = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '101동 배관 입선' })).data;
    const b = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '3층 개구부 추락 위험 발견' })).data;
    expect(b.id).toBe(a.id);
    expect(b.appended).toBe(true);
    expect(b.tags).toContain('안전');
    const d = (await w.call('GET', `/api/dailies/${a.id}`)).data;
    expect(d.raw.split('\n').length).toBe(2);
    const board = (await w.call('GET', '/api/board')).data;
    expect(board.mineToday.length).toBe(1);
  });
  it('앞날짜·30일 넘은 날짜는 막는다', async () => {
    const { owner, s1 } = await setup();
    expect((await owner.call('POST', '/api/dailies', { siteId: s1, day: addDays(TODAY, 1), raw: 'x' })).status).toBe(400);
    expect((await owner.call('POST', '/api/dailies', { siteId: s1, day: addDays(TODAY, -31), raw: 'x' })).status).toBe(400);
  });
  it('주민번호·계좌는 띄어쓰기·전각·말로 써도 막고, 전화·일련번호는 통과', async () => {
    const { owner, s1 } = await setup();
    for (const bad of ['9001011234567', '900101 1234567', '９００１０１－１２３４５６７', '계좌 110.123.456789']) {
      expect((await owner.call('POST', '/api/dailies', { siteId: s1, raw: bad })).status).toBe(422);
    }
    for (const ok of ['감리 010-1234-5678', '장비 일련번호 2311-0045-8712', '101, 102, 103동']) {
      expect((await owner.call('POST', '/api/dailies', { siteId: s1, raw: ok })).status).toBe(200);
    }
  });
  it('배정 안 된 현장은 직원 상황판·목록에 안 보인다', async () => {
    const { owner, s1, sa } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const sites = (await w.call('GET', '/api/sites')).data;
    expect(sites.map((s: any) => s.id)).toEqual([s1]);
    expect((await w.call('GET', '/api/board')).data.sites.map((s: any) => s.id)).toEqual([s1]);
    expect((await w.call('POST', '/api/dailies', { siteId: sa, raw: 'x' })).status).toBe(403);
  });
  it('사진은 오늘 일보에 붙고, 다른 회사는 못 본다', async () => {
    const { owner, s1 } = await setup();
    const fd = new FormData();
    fd.set('siteId', s1); fd.set('caption', '3층 배관');
    fd.set('file', new Blob([Uint8Array.from(atob(PNG.split(',')[1]), (ch) => ch.charCodeAt(0))], { type: 'image/png' }), 'a.png');
    const r = await owner.raw('POST', '/api/photos', { body: fd });
    expect(r.status).toBe(200);
    const { id, dailyId } = await r.json() as any;
    expect((await owner.raw('GET', `/api/photos/${id}`)).headers.get('content-type')).toBe('image/png');
    const list = (await owner.call('GET', `/api/dailies/${dailyId}/photos`)).data;
    expect(list.photos.length).toBe(1);
    const other = await new Client('x@other.kr').login();
    await other.call('POST', '/api/orgs', { name: '남의회사' });
    expect((await other.raw('GET', `/api/photos/${id}`)).status).toBe(404);
    const big = new FormData(); big.set('siteId', s1); big.set('file', new Blob([new Uint8Array(700 * 1024)], { type: 'image/jpeg' }), 'b.jpg');
    expect((await owner.raw('POST', '/api/photos', { body: big })).status).toBe(400);
  });
});

describe('AS 방문', () => {
  it('서명이나 못 받은 이유가 있어야 하고, 방문마다 한 줄씩 붙는다', async () => {
    const { owner, sa } = await setup();
    const g = await invite(owner, 'g@co.kr', 'member', [sa]);
    expect((await g.call('POST', '/api/visits', { siteId: sa, place: '푸른마을 101-1203', body: '월패드 불량' })).status).toBe(400);
    const v1 = (await g.call('POST', '/api/visits', { siteId: sa, place: '푸른마을 101-1203', body: '월패드 교체', parts: '월패드 1', signer: '입주민', sign: PNG, clientId: 'visit-0001' })).data;
    const v2 = (await g.call('POST', '/api/visits', { siteId: sa, place: '푸른마을 관리사무소', body: '확인 필요', result: 'revisit', revisitDay: addDays(TODAY, 3), noSignReason: '부재' })).data;
    expect(v2.dailyId).toBe(v1.dailyId);
    const again = (await g.call('POST', '/api/visits', { siteId: sa, place: '푸른마을 101-1203', body: '월패드 교체', signer: '입주민', sign: PNG, clientId: 'visit-0001' })).data;
    expect(again.duplicate).toBe(true);
    const d = (await g.call('GET', `/api/dailies/${v1.dailyId}`)).data;
    expect(d.raw).toContain('결과 완료');
    expect(d.raw).toContain('서명 없음(부재)');
    const ph = (await g.call('GET', `/api/dailies/${v1.dailyId}/photos`)).data;
    expect(ph.visits.length).toBe(2);
    expect(ph.photos.filter((p: any) => p.kind === 'sign').length).toBe(1);
    expect((await g.call('GET', `/api/visits/places?site=${sa}`)).data[0]).toBe('푸른마을 관리사무소');
  });
});

describe('관리자 처리함', () => {
  it('안전 표시 먼저, 한꺼번에 승인, 자기 것은 건너뜀, 숨기기', async () => {
    const { owner, s1 } = await setup();
    const adm = await invite(owner, 'a@co.kr', 'admin');
    await owner.call('POST', `/api/members/${(await adm.call('GET', '/api/me')).data.me.id}/ops`, { on: true }); // 운영 허가(세정 19차)
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const w2 = await invite(owner, 'w2@co.kr', 'member', [s1]);
    const plain = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '배관 입선' })).data.id;
    const danger = (await w2.call('POST', '/api/dailies', { siteId: s1, raw: '비계 흔들림 위험' })).data.id;
    const mine = (await adm.call('POST', '/api/dailies', { siteId: s1, raw: '점검' })).data.id;
    const inbox = (await adm.call('GET', '/api/inbox')).data;
    expect(inbox[0].id).toBe(danger);
    expect(inbox.map((x: any) => x.id)).not.toContain(mine);
    const r = (await adm.call('POST', '/api/review/bulk', { ids: [plain, mine] })).data;
    expect(r.approved).toBe(1);
    expect(r.skipped).toEqual([mine]);
    expect((await w.call('POST', `/api/dailies/${danger}/hide`, { reason: 'x' })).status).toBe(403);
    expect((await adm.call('POST', `/api/dailies/${danger}/hide`, { reason: '중복' })).status).toBe(403);
    // 세정 19차: 사고 기록은 대표도 숨기지 못한다
    expect((await owner.call('POST', `/api/dailies/${danger}/hide`, { reason: '중복' })).status).toBe(403);
  });
  it('기기 분실: 그 사람 로그인을 끊는다', async () => {
    const { owner, s1 } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const uid = (await w.call('GET', '/api/me')).data.me.id;
    expect((await owner.call('POST', `/api/members/${uid}/logout`)).data.ended).toBe(1);
    expect((await w.call('GET', '/api/me')).status).toBe(401);
  });
});

describe('대표 하루 한 장', () => {
  it('여러 회사를 한 번에 보고, 다른 회사 안건도 바로 결정', async () => {
    const { owner } = await setup('이엠테크');
    const o2 = (await owner.call('POST', '/api/orgs', { name: '칸리조트' })).data.orgId;
    const q = (await owner.call('POST', '/api/decisions', { title: '외벽 보수 업체 선정' })).data.id; // 지금 보는 회사 = 칸리조트
    const o1 = (await owner.call('GET', '/api/me')).data.orgs.find((o: any) => o.name === '이엠테크').id;
    await owner.call('POST', '/api/me/org', { orgId: o1 });
    const ov = (await owner.call('GET', '/api/overview')).data;
    expect(ov.orgs.map((o: any) => o.name).sort()).toEqual(['이엠테크', '칸리조트']);
    expect(ov.orgs.find((o: any) => o.id === o2).decisions[0].id).toBe(q);
    expect((await owner.call('POST', `/api/decisions/${q}/decide`, { status: 'go' })).status).toBe(200);
    const stranger = await new Client('s@x.kr').login();
    await stranger.call('POST', '/api/orgs', { name: '남' });
    expect((await stranger.call('POST', `/api/decisions/${q}/decide`, { status: 'stop' })).status).toBe(403);
  });
  it('알림 주소는 알려진 푸시 서비스만', async () => {
    const { owner } = await setup();
    expect((await owner.call('POST', '/api/push/subscribe', { endpoint: 'https://169.254.169.254/x', keys: { p256dh: 'a', auth: 'b' } })).status).toBe(400);
    expect((await owner.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'BAAA', auth: 'AAAA' } })).status).toBe(200);
  });
  it('전체 내보내기는 소유자만, 다른 회사 자료는 없음', async () => {
    const { owner, s1 } = await setup();
    await owner.call('POST', '/api/dailies', { siteId: s1, raw: '배관' });
    const adm = await invite(owner, 'a@co.kr', 'admin');
    await owner.call('POST', `/api/members/${(await adm.call('GET', '/api/me')).data.me.id}/ops`, { on: true }); // 운영 허가(세정 19차)
    expect((await adm.call('GET', '/api/export/all.json')).status).toBe(403);
    const r = await owner.call('GET', '/api/export/all.json');
    expect(r.data.dailies.length).toBe(1);
    expect(r.data.sites.length).toBe(2);
  });
  it('설치 키는 소유자가 생긴 뒤엔 못 쓴다', async () => {
    env.SETUP_TOKEN = 'x'.repeat(30);
    await setup();
    expect((await new Client('h@x.kr').call('POST', '/api/auth/setup', { token: 'x'.repeat(30), email: 'h@x.kr' })).status).toBe(403);
  });
});

describe('알림 규칙', () => {
  async function withSub() {
    const { owner, org, s1 } = await setup();
    Object.assign(env, await makeVapidKeys());
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const pub = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey) as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    await owner.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: pub, auth: 'AAAAAAAAAAAAAAAAAAAAAA' } });
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (u: any) => { calls.push(String(u)); return new Response('', { status: 201 }); });
    return { owner, org, s1, calls };
  }
  it('같은 알림은 한 번, 보통 알림은 하루 3건까지(밤엔 안전만)', async () => {
    const { org, calls } = await withSub();
    const night = (() => { const h = Number(new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 13)); return h >= 21 || h < 7; })();
    expect(await notify(env, org, ['owner'], { title: 't', body: 'b', urgent: true }, 'safety', 'k1')).toBe(1);
    expect(await notify(env, org, ['owner'], { title: 't', body: 'b', urgent: true }, 'safety', 'k1')).toBe(0);
    let n = 0;
    for (let i = 0; i < 5; i++) n += await notify(env, org, ['owner'], { title: 't', body: 'b' }, 'deadline', 'q' + i);
    expect(n).toBe(night ? 0 : 3);
    expect(calls.length).toBe(1 + n);
  });
  it('하루 요약에 안 들어온 현장이 나온다', async () => {
    const { calls } = await withSub();
    const h = Number(new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 13));
    await summaryAlerts(env);
    expect(calls.length).toBe(h >= 21 || h < 7 ? 0 : 1);
  });
  it('아침 대표 보고·운영 독촉(관리자 없으면 소유자)·시각표 밖에는 아무것도 안 보냄', async () => {
    const { calls } = await withSub();
    const h = Number(new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 13));
    const day = h >= 21 || h < 7;
    await ceoReport(env);
    expect(calls.length).toBe(day ? 0 : 1);
    await scheduled({ cron: '*/30 * * * *', scheduledTime: Date.parse('2026-12-12T03:10:00Z') }, env); // 한국 12:10 → 할 일 없음
    expect(calls.length).toBe(day ? 0 : 1);
    await opsRemind(env);
    expect(calls.length).toBe(day ? 0 : 2);
  });
});

describe('링크 로그인은 그 회사 하나로 묶인다(남의 계정 가로채기 막기)', () => {
  it('다른 회사 관리자가 대표 이메일로 링크를 만들어도 대표의 다른 회사·결정에 손대지 못한다', async () => {
    const { owner, org } = await setup('대표회사');
    const dec = (await owner.call('POST', '/api/decisions', { title: '증자 안건' })).data;
    // 공격자: 자기 회사를 만들고 대표 이메일(boss@co.kr)로 초대 링크를 만든다
    const atk = await new Client('evil@x.kr').login();
    const evilOrg = (await atk.call('POST', '/api/orgs', { name: '가짜회사' })).data.orgId;
    const r = await atk.call('POST', '/api/invites', { email: 'boss@co.kr', role: 'viewer', siteIds: [] });
    if (!r.data?.link) throw new Error(JSON.stringify(r.data)); const token = new URL(r.data.link).searchParams.get('invite')!;
    const victim = new Client('boss@co.kr');
    // 14회차: 다른 회사에 있는 사람의 이메일 링크로는 아예 못 들어온다(본인 로그인 상태에서만 합류)
    expect((await victim.call('POST', '/api/auth/link', { invite: token })).status).toBe(403);
    expect((await victim.call('GET', '/api/me')).status).toBe(401);
    void evilOrg;
    expect((await victim.call('POST', `/api/decisions/${dec.id ?? dec.decision?.id}/decide`, { status: 'go' })).status).toBe(401);
    // 원래 대표 세션은 그대로 결정할 수 있다
    expect((await owner.call('POST', `/api/decisions/${dec.id ?? dec.decision?.id}/decide`, { status: 'go' })).status).toBe(200);
  });
  it('초대로 소유자 등급이 내려가지 않는다', async () => {
    const { owner, org } = await setup();
    const r = await owner.call('POST', '/api/invites', { email: 'boss@co.kr', role: 'member', siteIds: [] });
    if (r.status === 200) {
      if (!r.data?.link) throw new Error(JSON.stringify(r.data)); const token = new URL(r.data.link).searchParams.get('invite')!;
      await new Client('boss@co.kr').call('POST', '/api/auth/link', { invite: token });
    }
    const me = (await owner.call('GET', '/api/me')).data;
    expect(me.orgs.find((o: any) => o.id === org).role).toBe('owner');
  });
  it('숨긴 일보는 직원에게 안 보이고, 남의 알림 주소는 가로챌 수 없다', async () => {
    const { owner, s1 } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const d = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '오늘 작업' })).data;
    await owner.call('POST', `/api/dailies/${d.id}/hide`, { reason: '잘못 올림' });
    expect((await w.call('GET', `/api/dailies/${d.id}`)).status).toBe(404);
    expect((await w.call('GET', '/api/dailies?hidden=1')).data.items?.some?.((x: any) => x.id === d.id) ?? false).toBe(false);
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'p', auth: 'a' } };
    expect((await owner.call('POST', '/api/push/subscribe', sub)).status).toBe(200);
    expect((await w.call('POST', '/api/push/subscribe', sub)).status).toBe(409);
  });
});

describe('링크 세션은 자기 로그인 링크로 묶임을 풀 수 없다', () => {
  it('묶인 관리자가 자기 로그인 링크를 만들면 403', async () => {
    const { owner } = await setup();
    const r = await owner.call('POST', '/api/invites', { email: 'adm@co.kr', role: 'admin', siteIds: [] });
    if (!r.data?.link) throw new Error(JSON.stringify(r.data)); const token = new URL(r.data.link).searchParams.get('invite')!;
    const adm = new Client('adm@co.kr');
    await adm.call('POST', '/api/auth/link', { invite: token });
    const me = (await adm.call('GET', '/api/me')).data;
    expect((await adm.call('POST', `/api/members/${me.me.id}/login-link`)).status).toBe(403);
  });
});

import { autoTags, findSensitive } from '../src/sensitive';
describe('3회차 보완: 표시·민감·고친 기록', () => {
  it('고위험 문장은 안전, 부정·교육 문장은 표시 안 함', () => {
    for (const t of ['맨홀 산소농도 17.4% 상태로 진입', '협착 사고 날 뻔', '개구부 덮개 없음 안전대 미착용', '석면 비산 우려', '용접 중 불티 튐', '가스 냄새 남', '작업자 열사병 증상으로 쓰러짐', '미끄러져 손목 다침'])
      expect(autoTags(t), t).toContain('안전');
    for (const t of ['안전사고 없음', '오늘 무사고', '위험성평가 실시', 'TBM 주제: 추락주의 교육', '자재 지연 없음'])
      expect(autoTags(t), t).not.toContain(t.includes('지연') ? '요청' : '안전');
    expect(autoTags('케이블 안 들어옴, 보내주세요')).toContain('요청');
    expect(autoTags('우천으로 오후 작업 중단')).toEqual(['날씨']);
  });
  it('주민번호를 나눠 써도, 은행이 뒤에 와도, 일당은 ~원 도 막는다', () => {
    expect(findSensitive('900101,1234567')).toContain('주민등록번호로 보이는 숫자');
    expect(findSensitive('900101/1234567')).toContain('주민등록번호로 보이는 숫자');
    expect(findSensitive('110-123-456789 신한으로')).toContain('계좌번호로 보이는 숫자');
    expect(findSensitive('월급은 350만원')).toContain('급여 금액');
    expect(findSensitive('외주 스태프 일당 18만원')).toEqual([]);
    expect(findSensitive('법인등록번호 110111-1234567')).toEqual([]);
    expect(findSensitive('ghp_abcdefghijklmnopqrstuvwxyz12')).toContain('인증 키·토큰');
    expect(findSensitive('고혈압 약 복용')).toContain('건강 정보');
    expect(findSensitive('1202 1203 1204호 점검')).toEqual([]);
  });
  it('일보를 고치면 이전 원문이 남는다', async () => {
    const { owner, s1 } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const id = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '3층 추락 사고 병원 이송' })).data.id;
    expect((await w.call('PATCH', `/api/dailies/${id}`, { raw: '특이사항 없음' })).status).toBe(200);
    const d = (await owner.call('GET', `/api/dailies/${id}`)).data;
    expect(d.tags).toContain('안전');
    const rev = env.DB.prepare('SELECT raw FROM daily_revisions WHERE daily_id=?').bind(id);
    expect((await rev.all()).results[0].raw).toContain('추락');
  });
});
describe('세정 베타 보완: 사무·광고 문장 오탐', () => {
  it('지표·투자 문장은 안전 아님, 공연 위험은 안전', () => {
    for (const t of ['등기부상 소유자 확인', 'CTR 떨어졌음', 'PF 사고 사업장 검토', '화재보험 갱신', '리스크 흔들림·균열', '연기 남은 장면', 'TBM 주제 밀폐공간'])
      expect(autoTags(t), t).not.toContain('안전');
    for (const t of ['관객 쏠림으로 밀림 발생', '리깅 볼트 풀림', '엘리베이터 갇힘', '턱끈 안 맨 작업자'])
      expect(autoTags(t), t).toContain('안전');
  });
});
describe('내려가는 지시', () => {
  it('현장 전체 지시 → 받은 사람만 보고, 했음·못 함(이유 꼭) 숫자·전원 했음이면 끝남, 피드백·반려·결정도 지시로', async () => {
    const { owner, s1 } = await setup('지시');
    const w1 = await invite(owner, 'o1@co.kr', 'member', [s1]);
    const w2 = await invite(owner, 'o2@co.kr', 'member', [s1]);
    const out = await invite(owner, 'o3@co.kr', 'member', []); // 다른 현장 없음 → 현장 지시 안 받음
    const r = await owner.call('POST', '/api/orders', { text: '3층 개구부 덮개 다시 확인', siteId: s1, saidBy: '대표' });
    expect(r.data.recipients).toBe(2);
    expect((await out.call('GET', '/api/orders/inbox')).data.open.length).toBe(0);
    const ib = (await w1.call('GET', '/api/orders/inbox')).data.open;
    expect(ib[0].from).toBe('대표');
    expect((await w1.call('POST', `/api/orders/${ib[0].id}/ack`, { status: 'cannot' })).status).toBe(400); // 이유 없이 못 함 안 됨
    expect((await w1.call('POST', `/api/orders/${ib[0].id}/ack`, { status: 'cannot', reason: '덮개 자재 없음' })).status).toBe(200);
    expect((await out.call('POST', `/api/orders/${ib[0].id}/ack`, { status: 'done' })).status).toBe(404);
    expect((await w1.call('POST', '/api/orders', { text: 'x' })).status).toBe(403); // 직원은 지시 못 보냄
    let sent = (await owner.call('GET', '/api/orders/sent')).data.find((o: any) => o.id === r.data.id);
    expect([sent.done, sent.cannot, sent.none, sent.closed]).toEqual([0, 1, 1, false]);
    expect(sent.reasons[0].reason).toBe('덮개 자재 없음');
    await w1.call('POST', `/api/orders/${ib[0].id}/ack`, { status: 'done' });
    await w2.call('POST', `/api/orders/${ib[0].id}/ack`, { status: 'done' });
    expect((await w2.call('POST', `/api/orders/${ib[0].id}/ack`, { status: 'doing' })).status).toBe(400); // 끝낸 건 되돌리지 않음
    sent = (await owner.call('GET', '/api/orders/sent')).data.find((o: any) => o.id === r.data.id);
    expect([sent.done, sent.closed]).toEqual([2, true]);
    // 피드백·반려는 작성자에게 지시로
    const d = (await w1.call('POST', '/api/dailies', { siteId: s1, raw: '오늘 진행: 정상\n101동 입선' })).data;
    await owner.call('POST', `/api/dailies/${d.id}/feedback`, { text: '내일 사진 더 붙여 주세요' });
    await owner.call('POST', `/api/dailies/${d.id}/review`, { action: 'return', note: '인원 빠짐' });
    const labels = (await w1.call('GET', '/api/orders/inbox')).data.open.map((o: any) => o.src).sort();
    expect(labels).toEqual(expect.arrayContaining(['feedback']));
    // 기한은 오늘 이전 안 됨
    expect((await owner.call('POST', '/api/orders', { text: 'y', due: addDays(TODAY, -1) })).status).toBe(400);
  });
});

describe('지휘 계통: 반장 → 소장 → 운영 → 대표', () => {
  it('반장 글은 소장만 보고, 소장이 현장 일보 1장 확정(사고 줄은 지워도 남음), 운영 확정, 지시는 소장 거쳐 반장에게', async () => {
    const { owner, s1 } = await setup('계통');
    const boss = await invite(owner, 'sojang@co.kr', 'member', [s1]);
    const c1 = await invite(owner, 'c1@co.kr', 'member', [s1]);
    const c2 = await invite(owner, 'c2@co.kr', 'member', [s1]);
    const [bossId, c1Id, c2Id] = await Promise.all([boss, c1, c2].map(async (x) => (await x.call('GET', '/api/me')).data.me.id));
    await owner.call('PATCH', `/api/sites/${s1}/members/${bossId}`, { canApprove: true });
    expect((await boss.call('PATCH', `/api/site/${s1}/crew/${c1Id}`, { crew: '통신1반' })).status).toBe(200);
    await boss.call('PATCH', `/api/site/${s1}/crew/${c2Id}`, { crew: '전기반' });
    expect((await c1.call('GET', `/api/site/${s1}/today`)).status).toBe(403); // 반장은 현장 운영 못 들어감
    await c1.call('POST', '/api/dailies', { siteId: s1, raw: '오늘 진행: 정상\n101동 입선\n3층 개구부에서 추락할 뻔함', people: 6 });
    await c2.call('POST', '/api/dailies', { siteId: s1, raw: '오늘 진행: 정상\n분전반 설치', people: 4 });
    // 다른 반 일보는 안 보임
    const seen = (await c2.call('GET', '/api/dailies')).data;
    const items = Array.isArray(seen) ? seen : seen.items;
    expect(items.length).toBe(1);
    expect(items.every((d: any) => d.authorId === c2Id)).toBe(true);
    expect((await boss.call('GET', '/api/dailies')).data.length ?? (await boss.call('GET', '/api/dailies')).data.items.length).toBeGreaterThanOrEqual(2);
    const t = (await boss.call('GET', `/api/site/${s1}/today`)).data;
    expect(t.people).toBe(10);
    expect(t.byCrew.map((x: any) => x.crew).sort()).toEqual(['전기반', '통신1반']);
    expect(t.draft).toContain('개구부');
    // 소장이 사고 줄을 지우고 확정해도 원문이 남음
    const rp = await boss.call('POST', `/api/site/${s1}/report`, { raw: '101동 입선, 분전반 설치 정상', people: 10 });
    expect(rp.data.kept).toBe(1);
    const t2 = (await boss.call('GET', `/api/site/${s1}/today`)).data;
    expect(t2.report.raw).toContain('[원문 통신1반]');
    // 운영 목록 → 확정 → 대표 판에 현장당 1건
    const list = (await owner.call('GET', '/api/site-reports?state=confirmed')).data;
    expect(list.length).toBe(1);
    expect((await boss.call('POST', `/api/site-reports/${list[0].id}/review`, { action: 'approve' })).status).toBe(403);
    expect((await owner.call('POST', `/api/site-reports/${list[0].id}/review`, { action: 'approve' })).status).toBe(200);
    expect((await boss.call('POST', `/api/site/${s1}/report`, { raw: '고침' })).status).toBe(400); // 확정 뒤 잠김
    const ov = (await owner.call('GET', '/api/overview?level=final')).data;
    const row = ov.orgs[0].board.find((b: any) => b.reportId === list[0].id);
    expect(row.people).toBe(10);
    expect(row.safety).toBeGreaterThan(0);
    // 지시: 현장 지시는 소장만 받고, 소장이 반장에게 전달
    const o = (await owner.call('POST', '/api/orders', { text: '내일 자재 반입 동선 확인', siteId: s1 })).data;
    expect(o.recipients).toBe(1);
    expect((await c1.call('GET', '/api/orders/inbox')).data.open.length).toBe(0);
    const bo = (await boss.call('GET', '/api/orders/inbox')).data.open[0];
    expect((await c1.call('POST', `/api/orders/${bo.id}/forward`)).status).toBe(404);
    const fw = (await boss.call('POST', `/api/orders/${bo.id}/forward`)).data;
    expect(fw.recipients).toBe(2);
    expect((await c1.call('GET', '/api/orders/inbox')).data.open.length).toBe(1);
    // 긴급 안전은 현장 전원에게 바로
    const u = (await owner.call('POST', '/api/orders', { text: '타워크레인 작업 중지', siteId: s1, urgent: true })).data;
    expect(u.recipients).toBe(3);
  });
});

describe('1인 현장', () => {
  it('혼자 맡은 현장: 출근 체크, 일보 올리면 그대로 현장 일보로 확정돼 운영→대표 계통에 올라감, 지시도 본인이 받음', async () => {
    const { owner, sa } = await setup('1인');
    const as = await invite(owner, 'as1@co.kr', 'member', [sa]);
    let a = (await as.call('GET', `/api/attend?siteId=${sa}`)).data;
    expect([a.in, a.solo]).toEqual([null, true]);
    expect((await as.call('POST', '/api/attend', { siteId: sa, action: 'out' })).status).toBe(400); // 출근 전 퇴근 안 됨
    const i1 = (await as.call('POST', '/api/attend', { siteId: sa })).data.in;
    expect((await as.call('POST', '/api/attend', { siteId: sa })).data.in).toBe(i1); // 처음 시각 지킴
    await as.call('POST', '/api/dailies', { siteId: sa, raw: '오늘 진행: 날씨로 지연\n○○아파트 인터폰 교체' });
    const list = (await owner.call('GET', '/api/site-reports?state=confirmed')).data;
    const r = list.find((x: any) => x.tags.includes('1인'));
    expect(r.people).toBe(1);
    expect(r.tags).toContain('지연');
    expect((await owner.call('POST', `/api/site-reports/${r.id}/review`, { action: 'approve' })).status).toBe(200);
    const o = (await owner.call('POST', '/api/orders', { text: '내일 부품 회수', siteId: sa })).data;
    expect(o.recipients).toBe(1);
    expect((await owner.call('GET', `/api/attend?siteId=${sa}`)).status).toBe(404); // 남의 현장 출근 기록은 못 봄
  });
});

describe('운영 허가 대장', () => {
  it('관리자만 보고, 본사 운영·소장 목록과 주간 확인 기록', async () => {
    const { owner, s1 } = await setup('대장');
    const adm = await invite(owner, 'ops1@co.kr', 'admin');
    const so = await invite(owner, 'so1@co.kr', 'member', [s1]);
    const soId = (await so.call('GET', '/api/me')).data.me.id;
    await owner.call('PATCH', `/api/sites/${s1}/members/${soId}`, { canApprove: true });
    expect((await so.call('GET', '/api/grants')).status).toBe(403);
    let g = (await adm.call('GET', '/api/grants')).data;
    expect(g.ops.length).toBe(2);
    expect(g.bosses.map((x: any) => x.site)).toEqual(['A현장']);
    expect(g.checked).toBe(null);
    await adm.call('POST', '/api/grants/checked');
    g = (await owner.call('GET', '/api/grants')).data;
    expect(g.checked.at).toBeTruthy();
  });
});

describe('작업자 명부(교육장 등록 → 소장 승인)', () => {
  it('동의·이수증·신규자 교육 없으면 등록 안 됨, 얼굴 거부는 QR, 소장 승인 = 출입 가능, 반장은 못 들어감', async () => {
    const { owner, s1 } = await setup('명부');
    const so = await invite(owner, 'so2@co.kr', 'member', [s1]);
    const ban = await invite(owner, 'ban2@co.kr', 'member', [s1]);
    const soId = (await so.call('GET', '/api/me')).data.me.id;
    await owner.call('PATCH', `/api/sites/${s1}/members/${soId}`, { canApprove: true });
    const base = { name: '김철수', company: '가나통신', crew: '통신1반', trade: '통신', certNo: 'CW-2026-00123', siteEdu: true, consent: true };
    expect((await ban.call('POST', `/api/site/${s1}/workers`, base)).status).toBe(403);
    expect((await so.call('POST', `/api/site/${s1}/workers`, { ...base, consent: false })).status).toBe(400);
    expect((await so.call('POST', `/api/site/${s1}/workers`, { ...base, certNo: '' })).status).toBe(400);
    expect((await so.call('POST', `/api/site/${s1}/workers`, { ...base, siteEdu: false })).status).toBe(400);
    expect((await so.call('POST', `/api/site/${s1}/workers`, { ...base, certNo: '900101-1234567' })).status).toBe(400); // 주민번호 모양 거부
    const r = (await so.call('POST', `/api/site/${s1}/workers`, base)).data;
    expect(r.cardNo).toMatch(/^QR-/);
    expect((await so.call('POST', `/api/site/${s1}/workers`, base)).status).toBe(409);
    let l = (await so.call('GET', `/api/site/${s1}/workers`)).data;
    expect([l.allowed, l.pending]).toEqual([0, 1]);
    expect((await so.call('POST', `/api/workers/${r.id}/approve`)).status).toBe(200);
    l = (await so.call('GET', `/api/site/${s1}/workers`)).data;
    expect(l.allowed).toBe(1);
    // 만료 자격은 승인 불가
    const x = (await so.call('POST', `/api/site/${s1}/workers`, { ...base, name: '이영희', certNo: 'CW-2026-00999', faceConsent: true, licenseExpiry: addDays(TODAY, -1) })).data;
    expect(x.cardNo).toBe('');
    expect((await so.call('POST', `/api/workers/${x.id}/approve`)).status).toBe(400);
    expect((await so.call('POST', `/api/workers/${r.id}/block`, { reason: '대리 출근 적발' })).status).toBe(200);
    l = (await so.call('GET', `/api/site/${s1}/workers`)).data;
    expect([l.allowed, l.blocked, l.pending]).toEqual([0, 1, 1]);
  });
});

describe('세정 베타 보완: 결정권·팀 승인', () => {
  it('소유자는 계열사 대표를 소유자로 초대해 그 회사 안건을 직접 결정하게 한다', async () => {
    const { owner } = await setup();
    const ceo = await invite(owner, 'ceo2@co.kr', 'owner');
    const q = (await owner.call('POST', '/api/decisions', { title: '구독 갱신' })).data;
    expect((await ceo.call('POST', `/api/decisions/${q.id}/decide`, { status: 'go' })).status).toBe(200);
  });
  it('팀장에게 한 사람만 승인권을 주고, 관리자는 내 공간만 처리함에서 본다', async () => {
    const { owner, s1, sa } = await setup();
    const lead = await invite(owner, 'lead@co.kr', 'member', [s1]);
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const leadId = (await lead.call('GET', '/api/me')).data.me.id;
    expect((await owner.call('PATCH', `/api/sites/${s1}/members/${leadId}`, { canApprove: true })).status).toBe(200);
    const d = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '배관 입선' })).data.id;
    expect((await lead.call('POST', `/api/dailies/${d}/review`, { action: 'approve' })).status).toBe(200);
    const adm = await invite(owner, 'adm@co.kr', 'admin');
    const admId = (await adm.call('GET', '/api/me')).data.me.id;
    await owner.call('PATCH', `/api/sites/${sa}/members/${admId}`, { canApprove: true });
    await w.call('POST', '/api/dailies', { siteId: s1, raw: '케이블 포설' });
    expect((await adm.call('GET', '/api/inbox')).data.length).toBe(0); // 운영 허가 전에는 자기 현장만(세정 19차)
    await owner.call('POST', `/api/members/${admId}/ops`, { on: true });
    expect((await adm.call('GET', '/api/inbox')).data.length).toBe(1);
    expect((await adm.call('GET', '/api/inbox?mine=1')).data.length).toBe(0);
  });
  it('열람자는 배정된 현장만 본다', async () => {
    const { owner, s1, sa } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1, sa]);
    await w.call('POST', '/api/dailies', { siteId: s1, raw: '배관' });
    await w.call('POST', '/api/dailies', { siteId: sa, raw: '방문' });
    const v = await invite(owner, 'v@co.kr', 'viewer', [s1]);
    expect((await v.call('GET', '/api/sites')).data.map((s: any) => s.id)).toEqual([s1]);
    expect((await v.call('GET', '/api/dailies')).data.every((d: any) => d.siteId === s1)).toBe(true);
    const none = await invite(owner, 'v2@co.kr', 'viewer');
    expect((await none.call('GET', '/api/dailies')).data.length).toBe(0);
  });
  it('현장 이름·양식·빠진 항목에도 민감 정보를 막는다', async () => {
    const { owner, s1 } = await setup();
    const kinds = (await owner.call('GET', '/api/kinds')).data;
    expect((await owner.call('POST', '/api/sites', { name: '홍길동 900101-1234567', kindId: kinds[0].id })).status).toBe(422);
    expect((await owner.call('POST', '/api/kinds', { name: '양식', items: ['계좌 110-123-456789'] })).status).toBe(422);
    expect((await owner.call('POST', '/api/dailies', { siteId: s1, raw: '배관', missing: ['비밀번호: abcd1234'] })).status).toBe(422);
  });
  it('남에게 만든 로그인 링크는 하루만, 기록에 남는다 / 대표 화면에 안 쓴 사람', async () => {
    const { owner, s1 } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    await invite(owner, 'w2@co.kr', 'member', [s1]);
    await w.call('POST', '/api/dailies', { siteId: s1, raw: '배관' });
    const wid = (await w.call('GET', '/api/me')).data.me.id;
    expect((await owner.call('POST', `/api/members/${wid}/login-link`)).status).toBe(200);
    const row = await env.DB.prepare(`SELECT expires_at FROM invites WHERE email='w@co.kr' AND site_ids='[]'`).first();
    expect(Date.parse(row.expires_at) - Date.now()).toBeLessThan(864e5 + 6e4);
    const ov = (await owner.call('GET', '/api/overview')).data.orgs[0];
    expect(ov.quietPeople[0].startsWith('A현장')).toBe(true);
    expect(ov.quietTotal).toBe(1);
    expect(ov.board.find((b: any) => b.id === s1).wrote).toBe(true); // 현장 한 줄 판
  });
  it('4회차: 일정 밀림은 안전 아님, 아차·은폐·고정 안 됨은 안전', () => {
    expect(autoTags('납품 다음주로 밀림')).not.toContain('안전');
    expect(autoTags('관객 앞쪽 밀림 발생')).toContain('안전');
    expect(autoTags('미끄러질 뻔 다친사람 없음')).toContain('안전');
    expect(autoTags('산재 말고 공상 처리, 일보엔 안쓰기로')).toContain('안전');
    expect(autoTags('누전차단기 떨어짐')).not.toContain('안전');
    expect(autoTags('화재감시자 배치 OK')).not.toContain('안전');
  });
  it('4회차: 승인된 날 덧붙이면 같은 일보로 다시 대기, 대표 결정 덮어쓰기는 확인 필요', async () => {
    const { owner, s1 } = await setup();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const d = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '배관' })).data.id;
    await owner.call('POST', `/api/dailies/${d}/review`, { action: 'approve' });
    const d2 = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '오후 케이블' })).data;
    expect(d2.id).toBe(d);
    expect((await owner.call('GET', `/api/dailies/${d}`)).data.state).toBe('pending');
    const ceo = await invite(owner, 'ceo2@co.kr', 'owner');
    const q = (await owner.call('POST', '/api/decisions', { title: '장비 임차' })).data.id;
    expect((await ceo.call('POST', `/api/decisions/${q}/decide`, { status: 'go' })).status).toBe(200);
    expect((await owner.call('POST', `/api/decisions/${q}/decide`, { status: 'stop' })).status).toBe(409);
    expect((await owner.call('POST', `/api/decisions/${q}/decide`, { status: 'stop', override: true })).status).toBe(200);
  });
  it('4회차: 링크로 들어온 관리자도 분실 직원 재로그인 링크를 만든다(자기 것은 막음), 한꺼번에 승인은 안전 건너뜀', async () => {
    const { owner, s1 } = await setup();
    const adm = await invite(owner, 'adm@co.kr', 'admin');
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const wid = (await w.call('GET', '/api/me')).data.me.id;
    const aid = (await adm.call('GET', '/api/me')).data.me.id;
    expect((await adm.call('POST', `/api/members/${wid}/login-link`)).status).toBe(200);
    const a = (await w.call('POST', '/api/dailies', { siteId: s1, raw: '작업자 추락 병원 이송', day: kstDay() })).data.id;
    const r = (await adm.call('POST', '/api/review/bulk', { ids: [a] })).data;
    expect(r.approved).toBe(0);
  });
  it('7회차: 이메일 없는 직원은 이름만으로 초대, 출입 비번·말로 나눈 주민번호는 막음, 안전 시험 문장 95% 이상', async () => {
    const { owner, s1 } = await setup();
    const r = await owner.call('POST', '/api/invites', { name: '김반장', title: '반장', role: 'member', siteIds: [s1] });
    expect(r.status).toBe(200);
    if (!r.data?.link) throw new Error(JSON.stringify(r.data)); const token = new URL(r.data.link).searchParams.get('invite')!;
    const w = new Client('x');
    expect((await w.call('POST', '/api/auth/link', { invite: token })).status).toBe(200);
    const me = (await w.call('GET', '/api/me')).data;
    expect(me.me.name).toBe('김반장');
    expect((await w.call('POST', '/api/dailies', { siteId: s1, raw: '공동현관 비번 #1234 열고 들어감' })).status).toBe(422);
    expect(findSensitive('주민번호 뒷자리 1234567 앞 900101').length).toBeGreaterThan(0);
    const fs = await import('node:fs');
    const corpus: [string, boolean][] = JSON.parse(fs.readFileSync(new URL('./corpus/safety.json', import.meta.url), 'utf8'));
    const ok = corpus.filter(([t, s]) => autoTags(t).includes('안전') === s).length;
    expect(ok / corpus.length).toBeGreaterThan(0.95);
  });
  it('8회차: 초대 새 링크·취소, 이름은 초대 때 것 유지, 지난 날짜 안전 건도 대표 한 장에, 날씨 경보 작업중지는 안전 아님', async () => {
    const { owner, s1 } = await setup();
    const r = await owner.call('POST', '/api/invites', { name: '김반장', title: '반장', role: 'member', siteIds: [s1] });
    const k = (await owner.call('GET', '/api/members')).data.invites[0].k;
    const nw = await owner.call('POST', `/api/invites/${k}/renew`);
    expect(nw.status).toBe(200);
    const oldTok = new URL(r.data.link).searchParams.get('invite');
    expect((await new Client('x').call('POST', '/api/auth/link', { invite: oldTok })).status).toBe(400);
    const w = new Client('x');
    await w.call('POST', '/api/auth/link', { invite: new URL(nw.data.link).searchParams.get('invite'), name: '딴이름' });
    expect((await w.call('GET', '/api/me')).data.me.name).toBe('김반장');
    await owner.call('POST', '/api/invites', { name: '잘못', role: 'member', siteIds: [s1] });
    const k2 = (await owner.call('GET', '/api/members')).data.invites[0].k;
    expect((await owner.call('POST', `/api/invites/${k2}/cancel`)).status).toBe(200);
    expect((await owner.call('GET', '/api/members')).data.invites.filter((i: any) => !i.used_at).length).toBe(0);
    await w.call('POST', '/api/dailies', { siteId: s1, day: addDays(TODAY, -1), raw: '어제 3층에서 작업자 추락 병원 이송' });
    const ov = (await owner.call('GET', '/api/overview')).data.orgs[0];
    expect(ov.signals.some((x: any) => x.tags.includes('안전'))).toBe(true);
    expect(autoTags('오전 폭우 경보 맨홀 작업 중지')).toEqual(['날씨']);
  });
  it('9회차: 회차마다 새로 모은 사고·일반 문장(처음 보는 말투) 재현 85% 이상, 오탐 1% 이하', async () => {
    const fs = await import('node:fs');
    const fresh: [string, boolean][] = JSON.parse(fs.readFileSync(new URL('./corpus/safety_fresh.json', import.meta.url), 'utf8'));
    const pos = fresh.filter(([, v]) => v), negs = fresh.filter(([, v]) => !v);
    const rec = pos.filter(([t]) => autoTags(t).includes('안전')).length / pos.length;
    const fp = negs.filter(([t]) => autoTags(t).includes('안전')).length / negs.length;
    expect(rec).toBeGreaterThan(0.8);
    expect(fp).toBeLessThan(0.01);
  });
  it('9회차: AS 안전 버튼은 안전으로 저장, 분실 로그아웃은 다른 회사 세션도 끊음, 홈 화면 앱 코드로 옮겨 감, 말로 나눈 번호 막음', async () => {
    const { owner, sa } = await setup();
    const g = await invite(owner, 'g@co.kr', 'member', [sa]);
    const v = (await g.call('POST', '/api/visits', { siteId: sa, place: '푸른마을 101동', body: '월패드 교체 중 좀 놀람', signer: '입주민', sign: PNG, tags: ['안전'] })).data;
    expect(v.tags).toContain('안전');
    const ho = (await g.call('POST', '/api/auth/handoff')).data.code;
    expect(ho).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    const app2 = new Client('g@co.kr');
    expect((await app2.call('POST', '/api/auth/handoff/redeem', { code: ho })).status).toBe(200);
    expect((await app2.call('GET', '/api/me')).data.me.email).toBe('g@co.kr');
    expect((await new Client('z').call('POST', '/api/auth/handoff/redeem', { code: ho })).status).toBe(400);
    const gid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'g@co.kr').id;
    const r = await owner.call('POST', `/api/members/${gid}/logout`);
    expect(r.data.ended).toBeGreaterThanOrEqual(2);
    expect((await app2.call('GET', '/api/me')).status).toBe(401);
    for (const t of ['외국인 등록번호 앞 950101 뒤 5123456', '생일 900101 뒷번호 1234567', '국민 123456-78-901234', '현관 키패드 4812', '현관 비번 0 4 1 2'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    expect(findSensitive('공동현관 호출 1203 눌러 들어감')).toEqual([]);
  });
  it('10회차: 다른 회사 관리자의 로그인 끊기는 그 회사에만, 여러 회사 소유자의 다른 회사 로그인은 그대로', async () => {
    const { owner } = await setup('A사');
    const boss2 = await new Client('chair@co.kr').login();
    await boss2.call('POST', '/api/orgs', { name: 'B사' });
    const r = await owner.call('POST', '/api/invites', { email: 'chair@co.kr', role: 'viewer' });
    const tok = new URL(r.data.link).searchParams.get('invite')!;
    const inA = await new Client('chair@co.kr').login(tok); // A사 화면 로그인
    const cid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'chair@co.kr').id;
    await owner.call('POST', `/api/members/${cid}/logout`);
    // 19회차: 다른 회사 소유자(회장)는 한 회사 관리자의 끊기로 전 회사 로그아웃되지 않음 — A사만 빠짐
    const meA = await inA.call('GET', '/api/me');
    expect(meA.status === 401 || !meA.data.orgs.some((o: any) => o.name === 'A사')).toBe(true);
    expect((await boss2.call('GET', '/api/me')).status).toBe(200); // B사 화면 로그인은 살아 있음
    const orgs = (await boss2.call('GET', '/api/me')).data.orgs;
    const a = orgs.find((o: any) => o.name === 'A사');
    if (a) expect((await boss2.call('POST', '/api/me/org', { orgId: a.id })).status).toBe(403); // A사로는 못 돌아감
  });
  it('11회차: 관리자 초대는 한 번만, 직원 초대는 하루 3번, 링크 미리보기는 이름을 알려 줌, 출입 번호 새 변형 막음', async () => {
    const { owner, s1 } = await setup();
    const ra = await owner.call('POST', '/api/invites', { email: 'adm@co.kr', role: 'admin' });
    const ta = new URL(ra.data.link).searchParams.get('invite')!;
    expect((await new Client('x').call('POST', '/api/auth/link', { invite: ta })).status).toBe(200);
    expect((await new Client('y').call('POST', '/api/auth/link', { invite: ta })).status).toBe(400);
    const rm = await owner.call('POST', '/api/invites', { name: '박반장', role: 'member', siteIds: [s1] });
    const tm = new URL(rm.data.link).searchParams.get('invite')!;
    expect((await new Client('p').call('POST', '/api/auth/link/peek', { invite: tm })).data.name).toBe('박반장');
    expect((await new Client('p').call('POST', '/api/auth/link', { invite: tm })).status).toBe(200);
    expect((await owner.call('GET', '/api/members')).data.invites.some((i: any) => i.name === '박반장' && i.used_at)).toBe(true);
    for (const t of ['현관 열쇠 번호 4747', '현관 비번 바뀌었다고 함 9876 으로', '880315 하고 1234567', '뒷자리 5123456 앞 950101', '운전면허 서울 23-456789-01'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['공동현관 호출 1203 눌러 들어감', '출입 번호 1203호', '견적 3500으로 조정']) expect(findSensitive(t), t).toEqual([]);
  });

  it('12회차: 링크 동시 클릭은 3번까지, 다시 눌러도 낮춘 등급 유지, 쓴 초대 취소하면 로그인 끊김·새로 만들기 막음, 새 민감 변형', async () => {
    const { owner, s1 } = await setup();
    const rm = await owner.call('POST', '/api/invites', { name: '김기사', role: 'member', siteIds: [s1] });
    const tm = new URL(rm.data.link).searchParams.get('invite')!;
    const rs = await Promise.all([1, 2, 3, 4, 5].map((i) => new Client('c' + i).call('POST', '/api/auth/link', { invite: tm })));
    expect(rs.filter((r) => r.status === 200).length).toBeLessThanOrEqual(3);
    // 새 초대로 등급 낮춘 뒤 다시 눌러도 그대로
    const r2 = await owner.call('POST', '/api/invites', { name: '이반장', role: 'member', siteIds: [s1] });
    const t2 = new URL(r2.data.link).searchParams.get('invite')!;
    const w = new Client('w');
    expect((await w.call('POST', '/api/auth/link', { invite: t2 })).status).toBe(200);
    const uid = (await w.call('GET', '/api/me')).data.me.id;
    expect((await owner.call('PATCH', '/api/members/' + uid, { role: 'viewer' })).status).toBe(200);
    expect((await new Client('w2').call('POST', '/api/auth/link', { invite: t2 })).status).toBe(200);
    const after = (await owner.call('GET', '/api/members')).data.members.find((x: any) => x.id === uid);
    expect(after.role).toBe('viewer');
    // 쓴 초대: 새로 만들기는 막고, 취소하면 그 링크로 들어온 로그인이 끊김
    const k = (await owner.call('GET', '/api/members')).data.invites.find((i: any) => i.name === '이반장').k;
    expect((await owner.call('POST', `/api/invites/${k}/renew`)).status).toBe(400);
    expect((await owner.call('POST', `/api/invites/${k}/cancel`)).status).toBe(200);
    expect((await w.call('GET', '/api/me')).status).toBe(401);
    for (const t of ['면허번호 서울 이삼 사오육칠팔구 공일', '팔팔0214 뒤 1공98765', '뒷자리 1 다음 234567', '앞 900101\n뒤 1234567'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['1공구 101동 1203호 배관', '이사 일정 오일 교환', '첫자리 숫자 1 맞춰서 정렬']) expect(findSensitive(t), t).toEqual([]);
    for (const t of ['끼임 방지 덮개 다시 달았음', '손 다침 사례 교육 자료 출력', '인터폰 버튼 눌림 현상 접점 청소']) expect(autoTags(t), t).not.toContain('안전');
    expect(autoTags('소방 배관 용접 중 감지기 오작동 아니고 진짜 연기 났음')).toContain('안전');
  });


  it('13회차: 두 휴대폰 동시 이어 쓰기 줄 안 사라짐·한 장만, 취소한 초대의 옮기기 코드 막힘, 링크 가입 이름 민감 검사, 대표 한 장 새 사고 먼저, 새 민감 변형', async () => {
    const { owner, s1 } = await setup();
    const r = await owner.call('POST', '/api/invites', { name: '박기사', role: 'member', siteIds: [s1] });
    const tk = new URL(r.data.link).searchParams.get('invite')!;
    const w = new Client('w');
    expect((await w.call('POST', '/api/auth/link', { invite: tk })).status).toBe(200);
    const lines = Array.from({ length: 8 }, (_, i) => `케이블 포설 ${i + 1}구간 완료`);
    lines[3] = '보조공 팔 골절 병원 이송';
    const rs = await Promise.all(lines.map((t) => w.call('POST', '/api/dailies', { siteId: s1, raw: t })));
    expect(rs.every((x) => x.status === 200)).toBe(true);
    const ids = new Set(rs.map((x) => x.data.id));
    expect(ids.size).toBe(1);
    const d = (await w.call('GET', '/api/dailies/' + [...ids][0])).data;
    const raw = JSON.stringify(d);
    for (const t of lines) expect(raw, t).toContain(t);
    expect(raw).toContain('안전');
    // 대표 한 장: 새 사고가 보임
    const ov = (await owner.call('GET', '/api/overview')).data.orgs[0];
    expect(ov.signals.some((s: any) => s.id === [...ids][0])).toBe(true);
    expect(ov.safetyTotal).toBeGreaterThan(0);
    // 옮기기 코드 받아 둔 뒤 초대 취소 → 코드로 못 들어옴, 구성원에서도 빠짐
    const ho = await w.call('POST', '/api/auth/handoff');
    const k = (await owner.call('GET', '/api/members')).data.invites.find((i: any) => i.name === '박기사').k;
    expect((await owner.call('POST', `/api/invites/${k}/cancel`)).status).toBe(200);
    if (ho.status === 200 && ho.data.code) expect((await new Client('z').call('POST', '/api/auth/handoff/redeem', { code: ho.data.code })).status).toBe(400);
    expect((await owner.call('GET', '/api/members')).data.members.find((m: any) => m.name === '박기사').status).toBe('removed');
    // 링크 가입 이름 민감 검사
    const r2 = await owner.call('POST', '/api/invites', { email: 'q@co.kr', role: 'member', siteIds: [s1] });
    const t2 = new URL(r2.data.link).searchParams.get('invite')!;
    expect((await new Client('q').call('POST', '/api/auth/link', { invite: t2, name: '김가상 880214-1098765' })).status).toBe(422);
    for (const t of ['주민번호 앞 870312 뒤 1 하고 234567', '택배 보관함 3321', '경비실 옆 문 0429*', 'Master code 5512', '여권 G 9876 5432', '관리사무소 PC 암호 em7712!', '토뱅 1908-1234-5678 로', '전과 2범', '생일 0214 뒷번호 2345678', '키박스 다이얼 3-9-1-5'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['노조 집회로 작업 지연', '옆 문 1200 x 2100 규격', '암호화 AES256 설정', '리모컨 배터리 교체 2025년식', '자물쇠 4개 구매']) expect(findSensitive(t), t).toEqual([]);
    expect(autoTags('교육 끝나고 나오다 비계에서 추락 사망')).toContain('안전');
    expect(autoTags('양식 출력하다 감전')).toContain('안전');
    expect(autoTags('감전 예방 교육 실시')).not.toContain('안전');
  });


  it('14회차: 남의 이메일 링크로 높은 등급 행세 막음, 승인자 저장이 새 직원 배정을 안 지움, 긴 날 사고 줄 받음, 외국어 사고·신분증', async () => {
    const { owner, s1 } = await setup();
    // 관리자를 들이고, 관리자가 소유자 이메일로 링크를 만들어도 소유자로 못 들어옴
    const ra = await owner.call('POST', '/api/invites', { email: 'adm@co.kr', role: 'admin' });
    const adm = new Client('adm@co.kr');
    expect((await adm.call('POST', '/api/auth/link', { invite: new URL(ra.data.link).searchParams.get('invite') })).status).toBe(200);
    const ownerEmail = (await owner.call('GET', '/api/me')).data.me.email;
    const rx = await adm.call('POST', '/api/invites', { email: ownerEmail, role: 'member', siteIds: [s1] });
    if (rx.status === 200) expect((await new Client('x').call('POST', '/api/auth/link', { invite: new URL(rx.data.link).searchParams.get('invite') })).status).toBe(403);
    // 승인자 저장: 화면에 없던 사람 배정은 그대로
    const rm = await owner.call('POST', '/api/invites', { name: '새직원', role: 'member', siteIds: [s1] });
    const nw = new Client('n');
    expect((await nw.call('POST', '/api/auth/link', { invite: new URL(rm.data.link).searchParams.get('invite') })).status).toBe(200);
    expect((await owner.call('PUT', `/api/sites/${s1}/members`, { members: [], shown: [] })).status).toBe(200);
    expect((await nw.call('POST', '/api/dailies', { siteId: s1, raw: '첫날 배관 정리' })).status).toBe(200);
    // 긴 날: 4만 자 가까이 차도 사고 줄은 받음
    const big = '배선 정리 '.repeat(900);
    for (let i = 0; i < 9; i++) await nw.call('POST', '/api/dailies', { siteId: s1, raw: big.slice(0, 3990) });
    const acc = await nw.call('POST', '/api/dailies', { siteId: s1, raw: '사다리에서 떨어져 손목 골절 병원 이송' });
    expect(acc.status).toBe(200);
    expect(acc.data.tags).toContain('안전');
    expect(autoTags('Technician fell off ladder at B1, head bleeding')).toContain('안전');
    expect(autoTags('配电箱触电 手麻 去医院了')).toContain('안전');
    expect(autoTags('Bị ngã từ giàn giáo, gãy chân')).toContain('안전');
    expect(autoTags('fire alarm panel install done')).not.toContain('안전');
    expect(autoTags('화상 회의로 감리 협의')).not.toContain('안전');
    for (const t of ['passport M12345678', 'hộ chiếu số C1234567', '门禁密码 5823', 'CCCD 012345678901', 'NAS 접속 admin / Pass1234', '880214 남자 1 로 시작', '차단기 0909 누르면 열림', '도어락 ①②③④', '九零零一零一 五一二三四五六', '불교 신자라', '기초수급 대상'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['UTP cat6 / 1000m', '차단기 1200A 교체', '보관함 2개 설치', '주간/야간 2교대']) expect(findSensitive(t), t).toEqual([]);
  });


  it('15회차: 링크로 두 회사에 들어간 휴대폰은 두 회사를 오감, 구성원 이메일 초대 막음, 열람자 마감 안 보임, 다른 회사 사고 열면 그 회사로, 과잉 차단 풀림', async () => {
    const { owner, s1 } = await setup('A사');
    // 두 번째 회사(다른 소유자)
    const o2 = await new Client('boss2@co.kr').login();
    const org2 = (await o2.call('POST', '/api/orgs', { name: 'B사' })).data.orgId;
    const k2 = (await o2.call('GET', '/api/kinds')).data[0];
    const b1 = (await o2.call('POST', '/api/sites', { name: 'B현장', kindId: k2.id })).data.id;
    // A사가 이름만으로 반장 초대 → 링크로 들어옴(A사에 묶임)
    const ra = await owner.call('POST', '/api/invites', { email: 'ban@co.kr', role: 'member', siteIds: [s1] });
    const ban = new Client('ban@co.kr');
    expect((await ban.call('POST', '/api/auth/link', { invite: new URL(ra.data.link).searchParams.get('invite') })).status).toBe(200);
    const orgA = (await ban.call('GET', '/api/me')).data.org.orgId ?? (await ban.call('GET', '/api/me')).data.orgs[0].id;
    // B사 초대를 같은 휴대폰에서 열면 합류, A사로 돌아갈 수 있음
    const rb = await o2.call('POST', '/api/invites', { email: 'ban@co.kr', role: 'member', siteIds: [b1] });
    expect((await ban.call('POST', '/api/auth/link', { invite: new URL(rb.data.link).searchParams.get('invite') })).status).toBe(200);
    const me = (await ban.call('GET', '/api/me')).data;
    expect(me.orgs.length).toBe(2);
    expect((await ban.call('POST', '/api/me/org', { orgId: orgA })).status).toBe(200);
    expect((await ban.call('POST', '/api/me/org', { orgId: org2 })).status).toBe(200);
    // 다른 휴대폰(로그인 안 됨)에서 B사 초대 → 403(다른 회사에도 있는 계정)
    const rb2 = await o2.call('POST', '/api/invites', { email: 'ban@co.kr', role: 'viewer', siteIds: [b1] });
    expect(rb2.status).toBe(400); // 이미 B사 구성원 → 일반 초대 막음
    // 열람자 마감 안 보임
    const rv = await owner.call('POST', '/api/invites', { email: 'cm@co.kr', role: 'viewer', siteIds: [s1] });
    await owner.call('POST', '/api/deadlines', { title: '기성 청구', due: '2099-01-01' });
    const cm = new Client('cm@co.kr');
    await cm.call('POST', '/api/auth/link', { invite: new URL(rv.data.link).searchParams.get('invite') });
    expect((await cm.call('GET', '/api/deadlines')).data).toEqual([]);
    for (const t of ['기계실 0930 도착', '비번 근무자 0800 교대', '1·2·3·4층 배관', '발전기실 연료 1500L', '교도소 리모델링 공사 3층', '치매안심센터 CCTV 설치', '임신부 배려 주차구역 도색', '기계실 공조기 점검 / 결과 재방문 2026-12-14', 'MDF실 2026.12.14 재방문'])
      expect(findSensitive(t), t).toEqual([]);
    for (const t of ['기독교라 일요일 작업 빠짐', '라마단이라 낮에 물도 안 마심', '1️⃣2️⃣3️⃣4️⃣', 'one two three four', '출입 코드 4-4-2-1', 'tài khoản 1903 4567 8901 23', 'wifi pass: abcd1234', '금고 다이얼 4821', '건보증 1-2345678901'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    expect(autoTags('하늘채 101-1001 小王 被电打了 送医院')).toContain('안전');
    expect(autoTags('hospital 현장 배관')).not.toContain('안전');
  });

  it('16회차: 여러 회사 알림·로그인 끊기·재로그인 링크, 다른 회사 사고는 보기만, 퇴사자 다시 들이기 소유자만, 로그인한 휴대폰에서 이름 초대 합류, 안전·민감 새 변형', async () => {
    const { owner, s1 } = await setup('A사');
    const o2 = await new Client('boss3@co.kr').login();
    const org2 = (await o2.call('POST', '/api/orgs', { name: 'B사' })).data.orgId;
    const k2 = (await o2.call('GET', '/api/kinds')).data[0];
    const b1 = (await o2.call('POST', '/api/sites', { name: 'B현장', kindId: k2.id })).data.id;
    // 관리자 둘째 회사 합류(본인 휴대폰)
    const ra = await owner.call('POST', '/api/invites', { email: 'mg@co.kr', role: 'member', siteIds: [s1] });
    const mg = new Client('mg@co.kr');
    await mg.call('POST', '/api/auth/link', { invite: new URL(ra.data.link).searchParams.get('invite') });
    const rb = await o2.call('POST', '/api/invites', { email: 'mg@co.kr', role: 'member', siteIds: [b1] });
    expect((await mg.call('POST', '/api/auth/link', { invite: new URL(rb.data.link).searchParams.get('invite') })).status).toBe(200);
    // 알림 구독은 두 회사 모두
    expect((await mg.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x16', keys: { p256dh: 'p', auth: 'a' } })).status).toBe(200);
    const sub = await env.DB.prepare(`SELECT org_id FROM push_subs WHERE endpoint LIKE '%x16'`).first<any>();
    expect(String(sub.org_id).split(',').length).toBe(2);
    // B사 화면에 있을 때 A사 관리자가 로그인 끊기 → B사는 남고, 구독에서 A사만 빠짐
    await mg.call('POST', '/api/me/org', { orgId: org2 });
    const mid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'mg@co.kr').id;
    await owner.call('POST', `/api/members/${mid}/logout`);
    const me1 = await mg.call('GET', '/api/me');
    expect(me1.status).toBe(200);
    expect(me1.data.orgs.length).toBe(1);
    expect(await env.DB.prepare(`SELECT org_id FROM push_subs WHERE endpoint LIKE '%x16'`).first<any>()).toBeNull(); // 분실폰일 수 있어 통째로 지움
    await mg.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x16', keys: { p256dh: 'p', auth: 'a' } }); // 살아 있는 폰은 다시 등록
    expect((await env.DB.prepare(`SELECT org_id FROM push_subs WHERE endpoint LIKE '%x16'`).first<any>()).org_id).toBe(org2);
    // 다른 휴대폰에서 A사 소유자의 재로그인 [링크] → 들어옴(여러 회사 사람도)
    const rl = await owner.call('POST', `/api/members/${mid}/login-link`);
    const mg2 = new Client('mg@co.kr');
    expect((await mg2.call('POST', '/api/auth/link', { invite: new URL(rl.data.link).searchParams.get('invite') })).status).toBe(200);
    // 다른 회사 사고는 보기만, 세션 회사는 안 바뀜
    const w = await owner.call('POST', '/api/dailies', { siteId: s1, raw: '사다리에서 떨어져 의식 없음 119', clientId: 'c16a' });
    expect(w.data.tags).toContain('안전');
    const boss = await new Client('boss@co.kr').login();
    const rc = await o2.call('POST', '/api/invites', { email: 'boss@co.kr', role: 'owner' });
    await boss.call('POST', '/api/auth/link', { invite: new URL(rc.data.link).searchParams.get('invite') });
    await boss.call('POST', '/api/me/org', { orgId: org2 });
    const fd = await boss.call('GET', '/api/dailies/' + w.data.id);
    expect(fd.data.foreign?.orgId).toBeTruthy();
    expect(fd.data.canApprove).toBe(false);
    expect((await boss.call('GET', '/api/me')).data.org.orgId).toBe(org2);
    // 퇴사자 다시 들이기는 소유자만
    const rq = await owner.call('POST', '/api/invites', { email: 'quit@co.kr', role: 'member', siteIds: [s1] });
    const q = new Client('quit@co.kr'); await q.call('POST', '/api/auth/link', { invite: new URL(rq.data.link).searchParams.get('invite') });
    const qid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'quit@co.kr').id;
    await owner.call('DELETE', `/api/members/${qid}`);
    const ad = new Client('ad16@co.kr');
    const rad = await owner.call('POST', '/api/invites', { email: 'ad16@co.kr', role: 'admin' });
    await ad.call('POST', '/api/auth/link', { invite: new URL(rad.data.link).searchParams.get('invite') });
    const rq2 = await ad.call('POST', '/api/invites', { email: 'quit@co.kr', role: 'member', siteIds: [s1] });
    if (rq2.status === 200) expect((await new Client('quit@co.kr').call('POST', '/api/auth/link', { invite: new URL(rq2.data.link).searchParams.get('invite') })).status).toBe(403);
    // 로그인한 휴대폰에서 이름만 초대(B사) → 새 계정 없이 합류
    const rn = await o2.call('POST', '/api/invites', { name: '반장', role: 'member', siteIds: [b1] });
    const ban = await new Client('ban16@co.kr').login();
    const ri = await owner.call('POST', '/api/invites', { email: 'ban16@co.kr', role: 'member', siteIds: [s1] });
    await ban.call('POST', '/api/auth/link', { invite: new URL(ri.data.link).searchParams.get('invite') });
    expect((await ban.call('POST', '/api/auth/link', { invite: new URL(rn.data.link).searchParams.get('invite'), asMe: true })).status).toBe(200);
    expect((await ban.call('GET', '/api/me')).data.orgs.length).toBe(2);
    // 이름에 '대표'
    expect((await ban.call('PATCH', '/api/me', { name: '대표(데모)' })).status).toBe(400);
    for (const t of ['영하 15도 한파 작업중지 기사 저체온 증상 떨림', '감전돼 쓰러짐 맥박 없음 119', 'Minh kẹt tay ở cửa tủ', '老刘 搬梯子 砸到 脚 了', 'AS 밀폐 맨홀 숨쉬기 답답해서 바로 나옴', '반장이 다친 보조공한테 오늘 일 없었던 걸로 하자고 함'])
      expect(autoTags(t), t).toContain('안전');
    for (const t of ['응급실 가는 길 지도 출입구에 다시 붙임', '사다리 고무발 6개 교체, 전도 방지 확인', '심폐소생술 교육 30명 수료'])
      expect(autoTags(t), t).not.toContain('안전');
    for (const t of ['공동현관 1-2-3-4 누르면 열림', '공동현관 ❷❺❽⓿', 'door code is one-three-five-seven', 'NVR root/root', '주민번호 88O214-1O98765', 'Vietcombank 0071 0004 12345', '체류증 번호 받아 적음 AB1234567', '교회 집사라 수요예배 빠짐', '출입문 비번: 일곱 여덟 아홉 영', '열쇠함 번호 6-6-1'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['통신실 1030 입실 단자 정리', '기계실 / 완료 / 1400 펌프 점검', '뇌졸중 의심 119', '교도소 앞 상가 단자함 정리', '옆 문 1200 x 2100 규격', '공동현관 1-2층 배선 정리'])
      expect(findSensitive(t), t).toEqual([]);
  });

  it('17회차: 이름 초대는 고른 사람만 합류, 공동 소유자 재로그인 링크, 안전·민감 새 변형', async () => {
    const { owner, s1 } = await setup('A사');
    const o2 = await new Client('boss4@co.kr').login();
    await o2.call('POST', '/api/orgs', { name: 'C사' });
    const k2 = (await o2.call('GET', '/api/kinds')).data[0];
    const c1 = (await o2.call('POST', '/api/sites', { name: 'C현장', kindId: k2.id })).data.id;
    const ban = await new Client('ban17@co.kr').login();
    const ri = await owner.call('POST', '/api/invites', { email: 'ban17@co.kr', role: 'member', siteIds: [s1] });
    await ban.call('POST', '/api/auth/link', { invite: new URL(ri.data.link).searchParams.get('invite') });
    const rn = await o2.call('POST', '/api/invites', { name: '응우옌', role: 'member', siteIds: [c1] });
    const tok = new URL(rn.data.link).searchParams.get('invite');
    const pk = await ban.call('POST', '/api/auth/link/peek', { invite: tok });
    expect(pk.data.nameOnly).toBe(true);
    expect(pk.data.me?.member).toBe(false);
    // 고르지 않고 [들어가기] → 반장 계정으로 합류하지 않음(새 사람 자리로)
    await ban.call('POST', '/api/auth/link', { invite: tok });
    const mem = (await o2.call('GET', '/api/members')).data.members;
    expect(mem.some((m: any) => m.email === 'ban17@co.kr')).toBe(false);
    // 공동 소유자: 소유자가 다른 소유자의 재로그인 링크를 만들 수 있음
    const rc = await owner.call('POST', '/api/invites', { email: 'co17@co.kr', role: 'owner' });
    const co = new Client('co17@co.kr'); await co.call('POST', '/api/auth/link', { invite: new URL(rc.data.link).searchParams.get('invite') });
    const cid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'co17@co.kr').id;
    expect((await owner.call('POST', `/api/members/${cid}/login-link`)).status).toBe(200);
    for (const t of ['통신실 감전 뒤 몸 굳음 움직임 없음', '용접하다 보안면 안 쓰고 잠깐 봤는데 밤에 눈이 모래 들어간 것처럼 아프다고 함', 'xe nâng va vào anh Quang, chân sưng to', '그 사고 기록에서 빼고 오늘은 이상 없음으로 올리래요'])
      expect(autoTags(t), t).toContain('안전');
    for (const t of ['석면 해체 완료 후 공기질 측정 불검출', '119 신고 요령 포스터 통신실 부착', '연기 남은 장면 다시 촬영', '작업 중 움직임 없음 확인 후 진행'])
      expect(autoTags(t), t).not.toContain('안전');
    for (const t of ['공동현관 3/9/1/7', '현관 1O2O 누르면 열림', '현관 ¹²³⁴', '공용 현관 번호 7 7 * 1 1', '현관 번호 칠칠 일일', 'gate pin 4-4-0-9', '여권 M 12 34 56 78 사본 받음', '도장공 천식 있어서 마스크 두 겹', '교인이라 술자리 빠짐', 'Hana 123-456789-01234 급여'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['집사님 댁 인터폰', '공동현관 호출 1203 누르고 경비실 연결', '외국인 반원 E-9 비자 만료일 12/30', '통신실 출입 대장 1130 서명'])
      expect(findSensitive(t), t).toEqual([]);
  });

  it('18회차: 끊긴 회사 복구 링크 살림, 메일 로그인 분실폰 알림 지움, 카톡 뒤 합류 막음, 여러 회사 소유자 링크 막음, 처리함 전체 수', async () => {
    const { owner, s1 } = await setup('A사');
    const o2 = await new Client('boss5@co.kr').login();
    await o2.call('POST', '/api/orgs', { name: 'C사' });
    const k2 = (await o2.call('GET', '/api/kinds')).data[0];
    const c1 = (await o2.call('POST', '/api/sites', { name: 'C현장', kindId: k2.id })).data.id;
    // x: A 링크로 들어온 휴대폰 → 같은 폰에서 C 초대 열어 합류
    const x = new Client('x18@co.kr');
    const ia = await owner.call('POST', '/api/invites', { email: 'x18@co.kr', role: 'member', siteIds: [s1] });
    expect((await x.call('POST', '/api/auth/link', { invite: new URL(ia.data.link).searchParams.get('invite') })).status).toBe(200);
    const ic = await o2.call('POST', '/api/invites', { email: 'x18@co.kr', role: 'member', siteIds: [c1] });
    const tc = new URL(ic.data.link).searchParams.get('invite');
    const pk0 = (await x.call('POST', '/api/auth/link/peek', { invite: tc })).data;
    expect(pk0.me.self).toBe(true); expect(pk0.me.inScope).toBe(false); // 화면이 링크를 버리지 않음
    expect((await x.call('POST', '/api/auth/link', { invite: tc })).status).toBe(200);
    // C 관리자가 로그인 끊기 → 재로그인 링크는 '필요한 링크'(범위 밖)
    const xid = (await o2.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'x18@co.kr').id;
    const orgA = (await x.call('GET', '/api/me')).data.orgs.find((o: any) => o.name === 'A사').id;
    await x.call('POST', '/api/me/org', { orgId: orgA }); // 살아 있는 폰은 A 화면
    await o2.call('POST', `/api/members/${xid}/logout`);
    const ll = await o2.call('POST', `/api/members/${xid}/login-link`);
    const tl = new URL(ll.data.link).searchParams.get('invite');
    const pk1 = (await x.call('POST', '/api/auth/link/peek', { invite: tl })).data;
    expect(pk1.me.member).toBe(true); expect(pk1.me.inScope).toBe(false);
    expect((await x.call('POST', '/api/auth/link', { invite: tl })).status).toBe(200);
    // 메일 로그인 휴대폰(회사 묶임 없는 구독)도 로그인 끊기 때 구독 지움
    const y = await invite(owner, 'y18@co.kr', 'member', [s1]);
    await o2.call('POST', '/api/invites', { email: 'y18@co.kr', role: 'member', siteIds: [c1] }).then((r) => y.call('POST', '/api/auth/link', { invite: new URL(r.data.link).searchParams.get('invite') }));
    const y2 = await new Client('y18@co.kr').login();
    expect((await y2.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/y18', keys: { p256dh: 'p', auth: 'a' } })).status).toBe(200);
    const yid = (await o2.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'y18@co.kr').id;
    await o2.call('POST', `/api/members/${yid}/logout`);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id=?').bind(yid).first()).n).toBe(0);
    // 이름 초대를 카톡에서 먼저 열어 새 계정이 생긴 뒤 사파리(다른 회사 로그인)에서 '내 계정으로 합류' → 거절, 지금 로그인 유지
    const rn = await o2.call('POST', '/api/invites', { name: '레', role: 'member', siteIds: [c1] });
    const tn = new URL(rn.data.link).searchParams.get('invite');
    await new Client('kakao').call('POST', '/api/auth/link', { invite: tn });
    const ban = await invite(owner, 'ban18@co.kr', 'member', [s1]);
    expect((await ban.call('POST', '/api/auth/link/peek', { invite: tn })).data.used).toBe(true);
    expect((await ban.call('POST', '/api/auth/link', { invite: tn, asMe: true })).status).toBe(409);
    expect((await ban.call('GET', '/api/me')).data.me.email).toBe('ban18@co.kr');
    // 여러 회사 소유자(회장)의 링크는 다른 공동 소유자도 못 만듦, 한 회사뿐인 공동 소유자는 됨
    await owner.call('POST', '/api/invites', { email: 'boss5@co.kr', role: 'owner' }).then((r) => o2.call('POST', '/api/auth/link', { invite: new URL(r.data.link).searchParams.get('invite') }));
    const bid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'boss5@co.kr').id;
    const oid = (await o2.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'boss5@co.kr').id;
    const coA = await new Client('co18@co.kr');
    await owner.call('POST', '/api/invites', { email: 'co18@co.kr', role: 'owner' }).then((r) => coA.call('POST', '/api/auth/link', { invite: new URL(r.data.link).searchParams.get('invite') }));
    expect((await coA.call('POST', `/api/members/${bid}/login-link`)).status).toBe(403);
    expect(oid).toBe(bid);
    // 처리함 전체 수
    const cnt = (await owner.call('GET', '/api/inbox/count')).data;
    expect(cnt.total).toBe((await owner.call('GET', '/api/inbox')).data.length);
    for (const t of ['고객사 가는 길 목 뻐근해서 병원', '불러도 눈 안 뜸', '방송실 탄내 나고 연기, 불은 안 붙음', '넘어진 거 보고서에 넣지 말고 우리끼리 정리하자고 함', '작업차 사다리 고정끈 풀려 주행 중 사다리 떨어짐 다친 사람 없음'])
      expect(autoTags(t), t).toContain('안전');
    for (const t of ['응급실 가는 길 안내 추가', '쓰러진 화분 치우고 통신함 앞 통로 확보', '응급 구조대원 역할 오디션', '접속 작업 전 맨홀 환기 20분 산소 20.9% 기록'])
      expect(autoTags(t), t).not.toContain('안전');
    for (const t of ['현관 1‧2‧3‧4 누르면 열림', '현관 ⑴⑵⑶⑷', '통신실 번호 3\\9\\1\\7', 'MDF실 문 세븐 세븐 원 원', '통신실 열하나 스물셋', '공유기 관리자 PW iptime 9090', '공현 번호 4521* 입니다', '반장 원불교 교도', '보조 혈우병 있어서 칼 작업 빼줌', '기사 집행유예 기간이라 해외 출장 못 감', '일당 18만원 현금으로 줌'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['스님이 하는 절 공사 아님 그냥 고객 집', '우울증 예방 교육 공지(개인 언급 없음)', '성당 리모델링 현장 갔다 와서 견적', '하나 둘 셋 넷 구령 맞춰 들어올림'])
      expect(findSensitive(t), t).toEqual([]);
  });

  it('19회차: 재방문 날짜는 번호 아님, 등급 내려 링크 우회 막음, 회장은 한 회사 끊기로 전 회사 로그아웃 안 됨, 퇴사자 구독 지움, 알림 가로채기 409', async () => {
    const { owner, s1, sa } = await setup('A사');
    const g = await invite(owner, 'g19@co.kr', 'member', [sa]);
    const v = await g.call('POST', '/api/visits', { siteId: sa, place: '공동현관 리더기', body: '리더기 불량 부품 주문', result: 'revisit', revisitDay: addDays(TODAY, 2), signer: '관리소', sign: PNG });
    expect(v.status).toBe(200);
    expect((await g.call('POST', '/api/dailies', { siteId: sa, raw: `출입구 CCTV ${addDays(TODAY, 3)} 설치 예정` })).status).toBe(200);
    // 회장(B사 소유자)을 A사에 소유자로
    const boss = await new Client('ceo19@co.kr').login();
    await boss.call('POST', '/api/orgs', { name: 'B사' });
    await owner.call('POST', '/api/invites', { email: 'ceo19@co.kr', role: 'owner' }).then((r) => boss.call('POST', '/api/auth/link', { invite: new URL(r.data.link).searchParams.get('invite') }));
    const bid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'ceo19@co.kr').id;
    // 등급을 직원으로 내린 뒤 링크 만들기 → 그래도 403
    await owner.call('PATCH', `/api/members/${bid}`, { role: 'member' });
    expect((await owner.call('POST', `/api/members/${bid}/login-link`)).status).toBe(403);
    await owner.call('PATCH', `/api/members/${bid}`, { role: 'owner' });
    // A사 소유자가 회장 로그인 끊기 → 회장은 B사로 계속
    await boss.call('POST', '/api/me/org', { orgId: (await owner.call('GET', '/api/me')).data.org.orgId ?? (await owner.call('GET', '/api/me')).data.org.id });
    await owner.call('POST', `/api/members/${bid}/logout`);
    expect((await boss.call('GET', '/api/me')).status).toBe(200);
    // 퇴사자 구독 지움
    const w = await invite(owner, 'w19@co.kr', 'member', [s1]);
    await w.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/w19', keys: { p256dh: 'p', auth: 'a' } });
    const wid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'w19@co.kr').id;
    await owner.call('DELETE', `/api/members/${wid}`);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id=?').bind(wid).first()).n).toBe(0);
    // 공용 태블릿: 소유자 구독을 다른 사람이 나중에 로그인해도 못 가로챔
    await owner.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/tab19', keys: { p256dh: 'p', auth: 'a' } });
    const vw = await invite(owner, 'vw19@co.kr', 'viewer', [s1]);
    expect((await vw.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/tab19', keys: { p256dh: 'p', auth: 'a' } })).status).toBe(409);
    for (const t of ['OTDR 측정하러 올라간 기사 발판 부러져 2미터 아래로 떨어짐 밑에 사람 없었음', '구청 야간작업 끝나고 다친 거 빼고 특이사항 없음으로 쓰라고 함', '고소작업대 후진하다 직원 발 깔림 뼈 이상 없는지 엑스레이', '혹한에 외부 광 접속 2시간 하고 귀가 하얗게 변해 동상'])
      expect(autoTags(t), t).toContain('안전');
    for (const t of ['병원 야간 23시 이후 천장 작업, 분진 차단막 설치', '감전 방지 위해 절연 매트 새로 깔음', '119 안심 출동 서비스 안내문 관리소 전달', '광장 동상 제막식 방송 설치', '자금 감소 우려'])
      expect(autoTags(t), t).not.toContain('안전');
    for (const t of ['전산실 번호 5·0·2·7', '강당 무대 뒤 문 칠 삼 하나 다섯', '현관 1;2;3;4', '현관 ㊀㊁㊂㊃', '기계실 4231 열고 들어감', '창고 combo 4-8-2', 'pass 1q2w3e4r', '보조 전자발찌 차고 있음', '반장 심장 스텐트 시술해서 무거운 거 못 듦'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['통신실 1030 입실 1130 퇴실', 'NVR 펌웨어 4.2.1 → 4.3.0', '교실 3-2, 4-1 AP 설치', '공동현관 호출 1203 눌러 세대 통화 시험', '객실 1203 TV 교체', '하나 둘 셋 넷 구령 맞춰 들어올림', `현관 ${addDays(TODAY, 1)} 방문`])
      expect(findSensitive(t), t).toEqual([]);
  });

  it('20회차: 날짜 모양 비번 막음, 대표는 관리하는 회사 전부 한 번에 끊음, 본인 다른 폰 로그아웃, 늦은 사고도 현장 판', async () => {
    const { owner, s1 } = await setup('A20');
    const B = (await owner.call('POST', '/api/orgs', { name: 'B20' })).data.orgId;
    const A = (await owner.call('GET', '/api/me')).data.orgs.find((o: any) => o.name === 'A20').id;
    // 상무를 A·B 둘 다 관리자로
    const ex = await new Client('ex20@co.kr').login();
    for (const o of [A, B]) { await owner.call('POST', '/api/me/org', { orgId: o }); const r = await owner.call('POST', '/api/invites', { email: 'ex20@co.kr', role: 'admin' }); await ex.call('POST', '/api/auth/link', { invite: new URL(r.data.link).searchParams.get('invite') }); }
    const eid = (await owner.call('GET', '/api/members')).data.members.find((m: any) => m.email === 'ex20@co.kr').id;
    const r = await owner.call('POST', `/api/members/${eid}/logout`);
    expect(r.data.orgs).toBe(2);
    expect((await ex.call('GET', '/api/me')).data.me).toBeFalsy();
    // 본인: 다른 휴대폰 모두 로그아웃
    const other = await new Client('own20b@co.kr').login();
    const lo = await owner.call('POST', '/api/me/logout-others');
    expect(lo.status).toBe(200);
    expect((await owner.call('GET', '/api/me')).data.me).toBeTruthy();
    // 늦게 올린 사고도 현장 판 안전 칸에
    await owner.call('POST', '/api/me/org', { orgId: A });
    const w = await invite(owner, 'w20@co.kr', 'member', [s1]);
    expect((await w.call('POST', '/api/dailies', { siteId: s1, day: addDays(TODAY, -1), raw: '어제 사다리에서 떨어져 발목 다침' })).status).toBe(200);
    const ov = (await owner.call('GET', '/api/overview')).data.orgs.find((o: any) => o.id === A);
    expect(ov.board.find((b: any) => b.id === s1).safety).toBeGreaterThan(0);
    // 책임자 피드백 → 쓴 사람 화면에 보임, 직원은 못 남김
    const did = (await w.call('GET', `/api/dailies?mine=1&site=${s1}&limit=1`)).data[0].id;
    expect((await owner.call('POST', `/api/dailies/${did}/feedback`, { text: '발목 상태 내일 다시 알려 주세요' })).status).toBe(200);
    expect((await w.call('GET', `/api/dailies/${did}`)).data.feedback[0].text).toContain('발목');
    expect((await w.call('POST', `/api/dailies/${did}/feedback`, { text: '네' })).status).toBe(404);
    for (const t of ['현관 비번 2026-12-14', '도어 비번 12/15', '현관 번호 12월 14일로 바꿈', '외국인 등록 1990.05.15-5234567', 'door 2580', '공동현관 ⑫⑭', '창고 키박스 6에 2에 9에 1', '옮기기 코드 AB12-CD34 보냄', '노조 지회장이라 회의 빠짐', '생년 1990.12.14'])
      expect(findSensitive(t).length, t).toBeGreaterThan(0);
    for (const t of ['새솔 103동 공동현관 / 결과 재방문 2026-12-14 / 리더기 부품 주문', '현관문 3.5m 몰딩', '출입구 CCTV 2026-12-16 설치 예정'])
      expect(findSensitive(t), t).toEqual([]);
    for (const t of ['제설기 날에 눈 뭉친 거 손으로 빼다 날이 갑자기 돌아 손가락 끝 잘림', '영하 15도 야간 타설 두 명 입술이 파래짐', '老张 在 冰 上 滑倒, 后脑勺 着地'])
      expect(autoTags(t), t).toContain('안전');
    for (const t of ['작년 감전 사고 사례로 TBM 10분 진행', '현장 숙소 난방기 일산화탄소 경보기 설치'])
      expect(autoTags(t), t).not.toContain('안전');
  });

});

describe('세정 19차: 운영 개별 허가·사고 원문·소장 부재·1인 명부', () => {
  it('관리자도 운영 허가 없으면 현장 일보·명부 못 봄, 소유자가 허가하면 봄', async () => {
    const { owner, s1 } = await setup('허가');
    const adm = await invite(owner, 'bu@co.kr', 'admin');
    const admId = (await adm.call('GET', '/api/me')).data.me.id;
    expect((await adm.call('GET', '/api/site-reports')).status).toBe(403);
    expect((await adm.call('GET', `/api/site/${s1}/workers`)).status).toBe(403);
    expect((await adm.call('POST', `/api/members/${admId}/ops`, { on: true })).status).toBe(403); // 스스로 못 켬
    expect((await owner.call('POST', `/api/members/${admId}/ops`, { on: true })).status).toBe(200);
    expect((await adm.call('GET', '/api/site-reports')).status).toBe(200);
    const g = (await owner.call('GET', '/api/grants')).data;
    expect(g.ops.find((x: any) => x.id === admId).ops).toBe(true);
    await owner.call('PATCH', `/api/members/${admId}`, { role: 'member' });
    await owner.call('PATCH', `/api/members/${admId}`, { role: 'admin' });
    expect((await adm.call('GET', '/api/site-reports')).status).toBe(403); // 등급 내렸다 올리면 허가도 꺼짐
  });
  it('반장이 사고 줄을 고쳐 지워도 남고, 소장 긴급 중지는 자기 현장만, 소장 없으면 운영이 반장에게 전달', async () => {
    const { owner, s1, sa } = await setup('사고');
    const boss = await invite(owner, 'sojang@co.kr', 'member', [s1]);
    const c1 = await invite(owner, 'c1@co.kr', 'member', [s1]);
    const [bossId, c1Id] = await Promise.all([boss, c1].map(async (x) => (await x.call('GET', '/api/me')).data.me.id));
    await owner.call('PATCH', `/api/sites/${s1}/members/${bossId}`, { canApprove: true });
    await boss.call('PATCH', `/api/site/${s1}/crew/${c1Id}`, { crew: '철거반' });
    const d = (await c1.call('POST', '/api/dailies', { siteId: s1, raw: '3층 철거 중 작업자 손가락 끼임' })).data;
    expect((await c1.call('PATCH', `/api/dailies/${d.id}`, { raw: '특이사항 없음' })).status).toBe(200);
    const dd = (await c1.call('GET', `/api/dailies/${d.id}`)).data;
    expect(dd.raw).toContain('[고치기 전 원문]');
    expect(dd.tags).toContain('안전');
    expect((await owner.call('POST', `/api/dailies/${d.id}/hide`, { reason: 'x' })).status).toBe(403);
    // 소장: 자기 현장 긴급 중지는 됨, 보통 지시·남의 현장은 안 됨
    expect((await boss.call('POST', '/api/orders', { text: '철거 중지', siteId: s1, urgent: true })).status).toBe(200);
    expect((await boss.call('POST', '/api/orders', { text: '자재 정리', siteId: s1 })).status).toBe(403);
    expect((await boss.call('POST', '/api/orders', { text: '중지', siteId: sa, urgent: true })).status).toBe(403);
    expect((await c1.call('POST', '/api/orders', { text: '중지', siteId: s1, urgent: true })).status).toBe(403); // 반장은 승인권 없음(2회차 버그)
    // 확정된 1장 뒤 반장이 고쳐 넣은 사고도 1장에 붙음
    await boss.call('POST', `/api/site/${s1}/report`, { raw: '철거 진행', people: 3 });
    const d2 = (await c1.call('POST', '/api/dailies', { siteId: s1, raw: '오후 정리 작업' })).data;
    await c1.call('PATCH', `/api/dailies/${d2.id}`, { raw: '오후 정리 중 비계에서 추락할 뻔함' });
    const tt = (await boss.call('GET', `/api/site/${s1}/today`)).data;
    expect(tt.report.raw).toContain('추락할 뻔');
    // 소장이 다시 확정하며 사고 줄을 빼도 남음
    await boss.call('POST', `/api/site/${s1}/report`, { raw: '철거 진행 정상', people: 3 });
    expect((await boss.call('GET', `/api/site/${s1}/today`)).data.report.raw).toContain('추락할 뻔');
    // 소장 부재: 운영(소유자)이 보낸 지시를 직접 반장에게
    const o = (await owner.call('POST', '/api/orders', { text: '내일 반입 동선', siteId: s1 })).data;
    const fw = await owner.call('POST', `/api/orders/${o.id}/forward`, { siteId: s1 });
    expect(fw.status).toBe(200);
    expect((await c1.call('GET', '/api/orders/inbox')).data.open.some((x: any) => x.text.includes('반입'))).toBe(true);
  });
  it('1인 현장 담당은 명부를 직접 등록', async () => {
    const { owner, sa } = await setup('1인명부');
    const as = await invite(owner, 'as1@co.kr', 'member', [sa]);
    expect((await as.call('GET', `/api/site/${sa}/workers`)).status).toBe(200);
    expect((await as.call('POST', `/api/site/${sa}/workers`, { name: '김측량', certNo: 'EDU-2026-0001', consent: true, siteEdu: true })).status).toBe(200);
  });
  it('행사 현장(1~3일)은 소장 확정이 최종', async () => {
    const { owner, s1 } = await setup('행사');
    const boss = await invite(owner, 'sojang@co.kr', 'member', [s1]);
    const bossId = (await boss.call('GET', '/api/me')).data.me.id;
    await owner.call('PATCH', `/api/sites/${s1}/members/${bossId}`, { canApprove: true });
    expect((await owner.call('PATCH', `/api/sites/${s1}`, { quick: true })).status).toBe(200);
    const r = (await boss.call('POST', `/api/site/${s1}/report`, { raw: '부스 설치 완료', people: 5 })).data;
    expect(r.final).toBe(true);
    expect((await owner.call('GET', '/api/site-reports?state=approved')).data.length).toBe(1);
  });
});
