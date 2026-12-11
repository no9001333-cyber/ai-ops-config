import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { makeD1 } from './d1shim';
import { kstDay, addDays } from '../src/util';
const TODAY = kstDay();

let env: any;
const ORIGIN = 'http://app.test';

class Client {
  cookie = '';
  constructor(public email: string) {}
  async call(method: string, path: string, body?: unknown) {
    const res = await app.request(ORIGIN + path, {
      method, headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, env);
    const sc = res.headers.get('set-cookie');
    if (sc && sc.startsWith('fa_sid=')) this.cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, data: ct.includes('json') ? await res.json() : await res.text() } as { status: number; data: any };
  }
  async login(invite?: string) {
    const r = await this.call('POST', '/api/auth/request', { email: this.email });
    expect(r.status).toBe(200);
    const v = await this.call('POST', '/api/auth/verify', { email: this.email, code: r.data.devCode, invite });
    expect(v.status).toBe(200);
    return this;
  }
}

async function setupOrg() {
  const owner = await new Client('boss@co.kr').login();
  await owner.call('POST', '/api/orgs', { name: '시험건설' });
  const kinds = (await owner.call('GET', '/api/kinds')).data;
  const tel = kinds.find((k: any) => k.name.startsWith('정보통신'));
  const s1 = (await owner.call('POST', '/api/sites', { name: 'A현장', kindId: tel.id })).data.id;
  const s2 = (await owner.call('POST', '/api/sites', { name: 'B현장', kindId: tel.id })).data.id;
  return { owner, tel, s1, s2 };
}

async function invite(by: Client, email: string, role: string, siteIds: string[] = []) {
  const r = await by.call('POST', '/api/invites', { email, role, siteIds });
  expect(r.status).toBe(200);
  const token = new URL(r.data.link).searchParams.get('invite')!;
  return new Client(email).login(token);
}

beforeEach(() => { env = { DB: makeD1(), DEV_MODE: '1', OTP_PEPPER: 'test' }; });

describe('로그인', () => {
  it('로그인 안 하면 막힌다', async () => {
    expect((await new Client('x@y.kr').call('GET', '/api/me')).status).toBe(401);
  });
  it('틀린 코드는 5번까지만', async () => {
    const c = new Client('a@b.kr');
    await c.call('POST', '/api/auth/request', { email: c.email });
    for (let i = 0; i < 5; i++) expect((await c.call('POST', '/api/auth/verify', { email: c.email, code: '000000x'.slice(0, 6) })).status).toBe(400);
    expect((await c.call('POST', '/api/auth/verify', { email: c.email, code: '123456' })).status).toBe(429);
  });
  it('코드 요청은 시간당 5번', async () => {
    const c = new Client('a@b.kr');
    for (let i = 0; i < 5; i++) expect((await c.call('POST', '/api/auth/request', { email: c.email })).status).toBe(200);
    expect((await c.call('POST', '/api/auth/request', { email: c.email })).status).toBe(429);
  });
  it('다른 출처의 쓰기 요청은 막는다', async () => {
    const res = await app.request(ORIGIN + '/api/auth/request', { method: 'POST', headers: { Origin: 'http://evil.test', 'Content-Type': 'application/json' }, body: '{"email":"a@b.kr"}' }, env);
    expect(res.status).toBe(403);
  });
});

describe('회사와 권한', () => {
  it('회사를 만들면 소유자, 기본 양식 8개(사무·행사 포함)', async () => {
    const { owner } = await setupOrg();
    const me = (await owner.call('GET', '/api/me')).data;
    expect(me.org.role).toBe('owner');
    expect((await owner.call('GET', '/api/kinds')).data.length).toBe(8);
  });
  it('다른 회사 자료는 안 보인다', async () => {
    const { s1 } = await setupOrg();
    const other = await new Client('other@x.kr').login();
    await other.call('POST', '/api/orgs', { name: '남의회사' });
    expect((await other.call('GET', '/api/sites')).data.length).toBe(0);
    expect((await other.call('PATCH', `/api/sites/${s1}`, { state: 'closed' })).status).toBe(404);
  });
  it('초대는 이메일이 맞아야 하고 한 번만 쓴다', async () => {
    const { owner } = await setupOrg();
    const r = await owner.call('POST', '/api/invites', { email: 'w@co.kr', role: 'member' });
    const token = new URL(r.data.link).searchParams.get('invite')!;
    const wrong = new Client('z@co.kr');
    const req = await wrong.call('POST', '/api/auth/request', { email: wrong.email });
    expect((await wrong.call('POST', '/api/auth/verify', { email: wrong.email, code: req.data.devCode, invite: token })).status).toBe(400);
    await new Client('w@co.kr').login(token);
    // 카톡 안 브라우저 → 사파리 → 홈 화면 앱: 첫 사용 뒤 24시간 안 3번까지
    await new Client('w@co.kr').login(token);
    await new Client('w@co.kr').login(token);
    const again = new Client('w@co.kr');
    const req2 = await again.call('POST', '/api/auth/request', { email: again.email });
    expect((await again.call('POST', '/api/auth/verify', { email: again.email, code: req2.data.devCode, invite: token })).status).toBe(400);
  });
  it('관리자는 관리자를 초대할 수 없다', async () => {
    const { owner } = await setupOrg();
    const admin = await invite(owner, 'adm@co.kr', 'admin');
    expect((await admin.call('POST', '/api/invites', { email: 'x@co.kr', role: 'admin' })).status).toBe(403);
    expect((await admin.call('POST', '/api/invites', { email: 'x@co.kr', role: 'member' })).status).toBe(200);
  });
  it('구성원에서 빼면 즉시 막히고 일보는 남는다', async () => {
    const { owner, s1 } = await setupOrg();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const d = await w.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: 'A동 배관' });
    expect(d.status).toBe(200);
    const uid = (await w.call('GET', '/api/me')).data.me.id;
    expect((await owner.call('DELETE', `/api/members/${uid}`)).status).toBe(200);
    expect((await w.call('GET', '/api/board')).status).toBe(401);
    expect((await owner.call('GET', '/api/dailies')).data.length).toBe(1);
  });
  it('마지막 소유자는 뺄 수 없다', async () => {
    const { owner } = await setupOrg();
    const uid = (await owner.call('GET', '/api/me')).data.me.id;
    expect((await owner.call('DELETE', `/api/members/${uid}`)).status).toBe(400);
  });
});

describe('현장 배정과 일보', () => {
  it('배정된 현장에만 쓰고, 배정 안 된 현장은 안 보인다', async () => {
    const { owner, s1, s2 } = await setupOrg();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const other = await invite(owner, 'o@co.kr', 'member', [s2]);
    expect((await w.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '배관' })).status).toBe(200);
    expect((await w.call('POST', '/api/dailies', { siteId: s2, day: TODAY, raw: '배관' })).status).toBe(403);
    await other.call('POST', '/api/dailies', { siteId: s2, day: TODAY, raw: 'B 작업' });
    const seen = (await w.call('GET', '/api/dailies')).data;
    expect(seen.every((d: any) => d.siteId === s1)).toBe(true);
    expect((await w.call('GET', '/api/sites')).data.map((s: any) => s.id)).toEqual([s1]);
  });
  it('열람자는 쓸 수 없다', async () => {
    const { owner, s1 } = await setupOrg();
    const v = await invite(owner, 'v@co.kr', 'viewer');
    expect((await v.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: 'x' })).status).toBe(403);
  });
  it('주민번호·계좌가 들어가면 저장하지 않는다', async () => {
    const { owner, s1 } = await setupOrg();
    const r1 = await owner.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '홍길동 900101-1234567 출근' });
    expect(r1.status).toBe(422);
    const r2 = await owner.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '배관', summary: { '안전': '계좌 110-123-456789 입금' } });
    expect(r2.status).toBe(422);
    expect((await owner.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '101동 3층 2-1구역 배관' })).status).toBe(200);
  });
  it('같은 기기 재전송은 한 번만 저장', async () => {
    const { owner, s1 } = await setupOrg();
    const b = { siteId: s1, day: TODAY, raw: '배관', clientId: 'abcdef123456' };
    await owner.call('POST', '/api/dailies', b);
    expect((await owner.call('POST', '/api/dailies', b)).data.duplicate).toBe(true);
    expect((await owner.call('GET', '/api/dailies')).data.length).toBe(1);
  });
  it('승인권자만 승인, 반려는 사유 필수, 반려되면 작성자가 고쳐 다시 올림', async () => {
    const { owner, s1 } = await setupOrg();
    const w = await invite(owner, 'w@co.kr', 'member', [s1]);
    const id = (await w.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '배관' })).data.id;
    expect((await w.call('POST', `/api/dailies/${id}/review`, { action: 'approve' })).status).toBe(403);
    expect((await owner.call('POST', `/api/dailies/${id}/review`, { action: 'return' })).status).toBe(400);
    expect((await owner.call('POST', `/api/dailies/${id}/review`, { action: 'return', note: '인원 빠짐' })).status).toBe(200);
    expect((await w.call('GET', '/api/board')).data.returned.length).toBe(1);
    expect((await w.call('PATCH', `/api/dailies/${id}`, { raw: '배관, 인원 통신 3명' })).status).toBe(200);
    expect((await owner.call('POST', `/api/dailies/${id}/review`, { action: 'approve' })).status).toBe(200);
    expect((await w.call('PATCH', `/api/dailies/${id}`, { raw: '수정' })).status).toBe(400);
  });
  it('현장별 승인권자를 지정할 수 있다', async () => {
    const { owner, s1 } = await setupOrg();
    const lead = await invite(owner, 'lead@co.kr', 'member', [s1]);
    const leadId = (await lead.call('GET', '/api/me')).data.me.id;
    await owner.call('PUT', `/api/sites/${s1}/members`, { members: [{ userId: leadId, canApprove: true }] });
    const id = (await owner.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '배관' })).data.id;
    expect((await lead.call('POST', `/api/dailies/${id}/review`, { action: 'approve' })).status).toBe(200);
  });
  it('양식에 없는 항목은 저장하지 않는다', async () => {
    const { owner, s1 } = await setupOrg();
    await owner.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '배관', summary: { '인원(통신·전기)': '3명', '엉뚱한키': 'x' } });
    const d = (await owner.call('GET', '/api/dailies')).data[0];
    expect(Object.keys(d.summary)).toEqual(['인원(통신·전기)']);
  });
  it('자동 정리 키가 없으면 503(원문 저장 안내)', async () => {
    const { owner, s1 } = await setupOrg();
    expect((await owner.call('POST', '/api/dailies/tidy', { siteId: s1, raw: '배관' })).status).toBe(503);
  });
});

describe('결정과 내보내기', () => {
  it('관리자는 올리고 소유자만 결정한다', async () => {
    const { owner } = await setupOrg();
    const admin = await invite(owner, 'adm@co.kr', 'admin');
    const w = await invite(owner, 'w@co.kr', 'member');
    const id = (await admin.call('POST', '/api/decisions', { title: '공동도급 진행', due: '2026-12-14' })).data.id;
    expect((await w.call('GET', '/api/decisions')).status).toBe(403);
    expect((await admin.call('POST', `/api/decisions/${id}/decide`, { status: 'go' })).status).toBe(403);
    expect((await owner.call('POST', `/api/decisions/${id}/decide`, { status: 'go', comment: '실적 확인됨' })).status).toBe(200);
    const list = (await admin.call('GET', '/api/decisions')).data;
    expect(list[0].status).toBe('go');
  });
  it('CSV 내보내기는 수식 주입을 막는다', async () => {
    const { owner, s1 } = await setupOrg();
    await owner.call('POST', '/api/dailies', { siteId: s1, day: TODAY, raw: '배관', summary: { '작업(동·층·공종)': '=HYPERLINK("x")' } });
    const r = await owner.call('GET', '/api/export/dailies.csv');
    expect(r.status).toBe(200);
    expect(r.data).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it('감사 기록이 남는다', async () => {
    const { owner } = await setupOrg();
    const a = (await owner.call('GET', '/api/audit')).data;
    expect(a.some((x: any) => x.action === 'org.create')).toBe(true);
  });
});

describe('링크 로그인(메일 없이)', () => {
  it('초대 링크로 바로 들어오고, 한 번만 쓴다', async () => {
    const { owner, s1 } = await setupOrg();
    const r = await owner.call('POST', '/api/invites', { email: 'w@co.kr', role: 'member', siteIds: [s1] });
    const token = new URL(r.data.link).searchParams.get('invite')!;
    const w = new Client('w@co.kr');
    expect((await w.call('POST', '/api/auth/link', { invite: token, name: '김현장' })).status).toBe(200);
    const me = (await w.call('GET', '/api/me')).data;
    expect(me.org.role).toBe('member');
    expect((await new Client('z@co.kr').call('POST', '/api/auth/link', { invite: token })).status).toBe(200);
    expect((await new Client('z@co.kr').call('POST', '/api/auth/link', { invite: token })).status).toBe(200);
    expect((await new Client('z@co.kr').call('POST', '/api/auth/link', { invite: token })).status).toBe(400);
  });
  it('로그인 링크 다시 받기는 등급을 그대로 두고, 내보내면 남은 링크도 무효', async () => {
    const { owner } = await setupOrg();
    const w = await invite(owner, 'w@co.kr', 'viewer');
    const uid = (await w.call('GET', '/api/me')).data.me.id;
    const l = await owner.call('POST', `/api/members/${uid}/login-link`);
    expect(l.status).toBe(200);
    const t = new URL(l.data.link).searchParams.get('invite')!;
    const w2 = new Client('w@co.kr');
    expect((await w2.call('POST', '/api/auth/link', { invite: t })).status).toBe(200);
    expect((await w2.call('GET', '/api/me')).data.org.role).toBe('viewer');
    const l2 = await owner.call('POST', `/api/members/${uid}/login-link`);
    await owner.call('DELETE', `/api/members/${uid}`);
    const t2 = new URL(l2.data.link).searchParams.get('invite')!;
    expect((await new Client('w@co.kr').call('POST', '/api/auth/link', { invite: t2 })).status).toBe(400);
  });
  it('직원은 로그인 링크를 못 만든다, 관리자는 소유자 링크를 못 만든다', async () => {
    const { owner } = await setupOrg();
    const ownerId = (await owner.call('GET', '/api/me')).data.me.id;
    const a = await invite(owner, 'a@co.kr', 'admin');
    const w = await invite(owner, 'w@co.kr', 'member');
    expect((await w.call('POST', `/api/members/${ownerId}/login-link`)).status).toBe(403);
    expect((await a.call('POST', `/api/members/${ownerId}/login-link`)).status).toBe(403);
  });
  it('설치 키: 없거나 틀리면 막고, 맞으면 들어온다', async () => {
    expect((await new Client('o@co.kr').call('POST', '/api/auth/setup', { token: 'x', email: 'o@co.kr' })).status).toBe(404);
    env.SETUP_TOKEN = 'k'.repeat(32);
    expect((await new Client('o@co.kr').call('POST', '/api/auth/setup', { token: 'bad', email: 'o@co.kr' })).status).toBe(403);
    const o = new Client('o@co.kr');
    expect((await o.call('POST', '/api/auth/setup', { token: 'k'.repeat(32), email: 'o@co.kr', name: '대표' })).status).toBe(200);
    expect((await o.call('GET', '/api/me')).status).toBe(200);
  });
});
