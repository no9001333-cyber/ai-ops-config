// 앱 뼈대: 로그인·화면 전환·서버 호출·휴대폰 보관함. 역할별 화면은 필요할 때만 불러온다(현장 직원은 현장 화면만 받는다).
export const $ = (s, r = document) => r.querySelector(s);
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
export const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDay = (day, n) => { const [y, m, d] = day.split('-').map(Number); return today(new Date(y, m - 1, d + n)); };
export const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const dday = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return null; const t = new Date(+m[1], m[2] - 1, +m[3]); const n = new Date(); n.setHours(0, 0, 0, 0); return Math.round((t - n) / 864e5); };
export const ddLabel = (x) => x === null ? '미정' : x < 0 ? '지남' : x === 0 ? '오늘' : 'D-' + x;
export const ROLE = { owner: '소유자', admin: '관리자', member: '직원', viewer: '열람자' };
export const STATE = { pending: '확인 대기', approved: '승인', returned: '반려' };
export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
export const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
/** 사람마다 따로 보관(같은 휴대폰을 다른 사람이 써도 섞이지 않게) */
export const mine = (k) => `${k}:${S.me?.id || 'x'}`;

let toastT;
export function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }

export class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data; } }
export async function api(method, path, body) {
  let r;
  const isForm = body instanceof FormData;
  try {
    r = await fetch(path, { method, headers: body && !isForm ? { 'Content-Type': 'application/json' } : {}, body: body ? (isForm ? body : JSON.stringify(body)) : undefined, credentials: 'same-origin' });
  } catch { throw new ApiError(0, '인터넷 연결을 확인해 주세요.'); }
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (r.status === 401 && path !== '/api/me') { S.me = null; route(); }
  if (!r.ok) throw new ApiError(r.status, data?.error || '처리하지 못했습니다.', data);
  return data;
}

// ───────── 상태 ─────────
export const S = { me: null, org: null, orgs: [], ai: false, sites: [], kinds: [], badge: 0 };
export const isAdmin = () => S.org && (S.org.role === 'owner' || S.org.role === 'admin');
export const isOwner = () => S.org && S.org.role === 'owner';
export const writable = () => S.sites.filter((s) => s.canWrite);
export const canApproveAny = () => isAdmin() || S.sites.some((s) => s.canApprove);
// 현장 책임자(소장): 관리자가 아니면서 현장 승인자인 현장 — 처리함 대신 '현장 운영' 한 화면
export const bossSites = () => (isAdmin() ? [] : S.sites.filter((s) => s.canApprove));

export async function loadMe() {
  try { const d = await api('GET', '/api/me'); S.me = d.me; if (d.me) store.set('lastUser', d.me.id); S.org = d.org; S.orgs = d.orgs; S.ai = d.aiEnabled; document.title = d.appName; $('#appTitle').textContent = d.appName; }
  catch (e) { S.me = null; if (e.status !== 401) throw e; }
  if (S.org) S.sites = await api('GET', '/api/sites');
  if (S.me) resyncPush();
}
// 이 휴대폰에 알림이 켜져 있으면 지금 로그인 범위(회사 목록)로 다시 등록한다(회사 합류·로그인 끊기 뒤에도 맞게)
let pushSynced = '';
async function resyncPush() {
  try {
    if (!('serviceWorker' in navigator) || !('Notification' in window) || Notification.permission !== 'granted') return;
    const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager?.getSubscription();
    const key = sub && `${S.me.id}|${S.orgs.map((o) => o.id || o.orgId).join(',')}`;
    if (!sub || pushSynced === key) return;
    const j = sub.toJSON(); await api('POST', '/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys }); pushSynced = key;
  } catch {}
}

// ───────── 아래 탭: 역할마다 필요한 것만 ─────────
const ICON = {
  report: '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4zM8 9h8M8 13h8M8 17h5"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M3 12l9-8 9 8M5 10v10h14V10"/></svg>',
  write: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/></svg>',
  inbox: '<svg viewBox="0 0 24 24"><path d="M4 13l3-8h10l3 8v6H4zM4 13h5l1 2h4l1-2h5"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  admin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>',
  site: '<svg viewBox="0 0 24 24"><path d="M3 21h18M5 21V9l7-5 7 5v12M9 21v-6h6v6"/></svg>',
  orders: '<svg viewBox="0 0 24 24"><path d="M3 10v4h4l6 5V5L7 10zM16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11"/></svg>',
};
// 보고 화면(소유자 기본): 현장 판·기록 두 개만. 운영 화면은 [운영 화면]으로 따로.
export const reportMode = () => isAdmin() && store.get(mine('mode'), isOwner() ? 'report' : 'ops') === 'report';
export function tabsFor() {
  const t = [];
  if (reportMode()) return [['home', '현장'], ['orders', '지시'], ['list', '기록']];
  if (isAdmin()) t.push(['report', '보고 화면']);
  if (bossSites().length) t.push(['site', '현장 운영']);
  else if (canApproveAny()) t.push(['inbox', '처리함']);
  if (writable().length) t.push(['write', isAdmin() ? '쓰기' : '오늘 일보']);
  t.push(['list', '일보']);
  t.push(isAdmin() ? ['admin', '관리'] : ['me', '내 정보']);
  return t;
}
export function homeTab() {
  if (reportMode()) return 'home';
  if (isAdmin()) return 'inbox';
  if (bossSites().length) return 'site';
  if (writable().length) return 'write';
  return 'list';
}
export function renderNav(cur) {
  const n = $('#nav');
  if (!S.org) { n.hidden = true; return; }
  const tabs = tabsFor();
  n.hidden = tabs.length < 2;
  n.innerHTML = tabs.map(([k, l]) => `<a href="#${k}" ${cur === k ? 'aria-current="page"' : ''}>${ICON[k] || ICON.admin}${l}${k === 'inbox' && S.badge ? `<span class="badge">${S.badge}</span>` : ''}</a>`).join('');
  const ob = $('#orgBtn'); ob.hidden = false; ob.textContent = `${S.org.orgName} · ${ROLE[S.org.role]}`;
}

// ───────── 화면 전환 ─────────
export const V = $('#view');
const mod = {};
const load = (name) => (mod[name] ||= import(`./${name}.js`));
export async function route() {
  window.scrollTo(0, 0);
  // 이미 로그인한 휴대폰에서 다른 회사 초대 링크를 열었을 때: 링크를 버리지 않고 들어가기 화면으로(그 회사가 더해짐)
  if (S.me && new URLSearchParams(location.search).get('invite')) {
    // 이미 쓴 링크·이미 들어와 있는 회사 링크를 다시 누름 → 링크를 치우고 홈으로(막힌 화면·보안 알림 안 생기게)
    const inv = new URLSearchParams(location.search).get('invite');
    let p = null; try { p = await api('POST', '/api/auth/link/peek', { invite: inv }); } catch {}
    if (!p || (p.me?.member && p.me?.inScope)) { store.set('invite', ''); history.replaceState(null, '', '/' + location.hash); }
    else { $('#nav').hidden = true; return (await load('login')).viewLogin(); }
  }
  if (!S.me || !S.org) {
    $('#nav').hidden = true; $('#orgBtn').hidden = true;
    const m = await load('login');
    return S.me ? m.viewNoOrg() : m.viewLogin();
  }
  const h = location.hash.slice(1) || homeTab();
  const [name, ...rest] = h.split('-');
  const arg = rest.join('-');
  if (name === 'ops' || name === 'report') { store.set(mine('mode'), name); location.replace('#' + (name === 'ops' ? (canApproveAny() ? 'inbox' : 'admin') : 'home')); return; }
  const tab = name === 'd' ? 'list' : name === 'q' || name === 'go' ? 'home' : name === 'sr' ? (isAdmin() ? 'home' : 'site') : name;
  renderNav(tab);
  try {
    if (name === 'write') {
      const sites = writable();
      const pick = sites.find((s) => s.id === arg) || sites.find((s) => s.id === store.get(mine('site'), '')) || sites[0];
      if (!pick) return (await load('views')).viewList();
      return pick.mode === 'as' ? (await load('as')).viewAS(pick) : (await load('field')).viewField(pick);
    }
    if ((name === 'go' || name === 'q') && isAdmin()) return (await load('owner')).viewGo(arg);
    if (name === 'home' && isAdmin()) return (await load('owner')).viewOverview();
    if (name === 'orders' && isAdmin()) return (await load('owner')).viewOrders();
    if (name === 'inbox' && canApproveAny()) return (await load('inbox')).viewInbox();
    if (name === 'site' && (isAdmin() || bossSites().length)) return (await load('boss')).viewSite(arg || bossSites()[0]?.id || '');
    if (name === 'sr') return (await load('boss')).viewReport(arg);
    if (name === 'd') return (await load('views')).viewDaily(arg);
    if (name === 'admin' && isAdmin()) return (await load('admin')).viewAdmin(arg || 'members');
    if (name === 'me') return (await load('views')).viewMe();
    if (name === 'list') return (await load('views')).viewList();
    location.replace('#' + homeTab());
  } catch (e) {
    V.innerHTML = `<p class="warn">${esc(e.message)}</p>${(await outbox.count()) ? '<p class="meta">휴대폰에 보관된 것은 연결되면 자동으로 보냅니다.</p>' : ''}<div class="btns"><button id="rt">다시 시도</button></div>`;
    $('#rt').addEventListener('click', route);
  }
}
addEventListener('hashchange', route);
addEventListener('online', () => { Promise.resolve(flushOutbox()).then(refreshKept).catch(() => {}); if (V.querySelector('#rt')) route(); });

export async function logout() {
  const n = await outbox.count();
  if (n && !confirmInline(`보내지 못한 ${n}건이 이 휴대폰에서 지워집니다. 그래도 로그아웃할까요?`)) return;
  let endpoint = null;
  try { const reg = await navigator.serviceWorker?.getRegistration(); const sub = await reg?.pushManager?.getSubscription(); if (sub) { endpoint = sub.endpoint; await sub.unsubscribe(); } } catch {}
  try { await api('POST', '/api/auth/logout', endpoint ? { endpoint } : {}); } catch {}
  await outbox.clearUser(S.me?.id);
  for (const k of ['draft', 'site', 'asDraft']) store.del(mine(k));
  S.me = null; S.org = null; route();
}
// 브라우저 확인창은 쓰지 않는다(앱처럼 보이게): 두 번 누르기로 확인
let sure = '';
function confirmInline(msg) { if (sure === msg) { sure = ''; return true; } sure = msg; toast(msg + ' (한 번 더 누르면 진행)'); return false; }

// ───────── 휴대폰 보관함(연결이 끊겨도 잃지 않게). 사진도 함께 보관하려고 IndexedDB 사용 ─────────
const DB = 'field-app', OS = 'outbox';
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(OS, { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => { const t = db.transaction(OS, mode); const out = fn(t.objectStore(OS)); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => rej(t.error); });
}
export const outbox = {
  async add(item) { await tx('readwrite', (s) => s.put({ ...item, id: item.id || uid(), userId: S.me?.id, orgId: S.org?.orgId, at: Date.now() })); },
  async all() { try { const all = await tx('readonly', (s) => s.getAll()); return all.filter((x) => x.userId === S.me?.id).sort((a, b) => a.at - b.at); } catch { return []; } },
  async count() { return (await this.all()).filter((x) => !x.failed && x.orgId === S.org?.orgId).length; },
  async stuck() { return (await this.all()).filter((x) => x.failed).length; },
  async del(id) { await tx('readwrite', (s) => s.delete(id)); },
  // 서버가 거절한 글(현장 종료·권한 바뀜 등)은 지우지 않고 표시만 — 사고 글이 사라지지 않게
  async mark(id, why) { const all = await tx('readonly', (s) => s.getAll()); const x = all.find((y) => y.id === id); if (x) await tx('readwrite', (s) => s.put({ ...x, failed: why || '거절됨' })); },
  // 로그인이 끊긴 뒤(회사에서 빠짐 등)에도 그 사람이 보관해 둔 글을 볼 수 있게
  async ofUser(userId) { try { const all = await tx('readonly', (s) => s.getAll()); return all.filter((x) => x.userId === userId && x.kind !== 'photo').sort((a, b) => a.at - b.at); } catch { return []; } },
  async clearUser(userId) { try { const all = await tx('readonly', (s) => s.getAll()); await tx('readwrite', (s) => { for (const x of all) if (x.userId === userId) s.delete(x.id); }); } catch {} },
};
let flushing = false;
export async function flushOutbox() {
  if (flushing || !S.org) return 0;
  flushing = true;
  let sent = 0;
  try {
    const items = (await outbox.all()).filter((it) => it.orgId === S.org.orgId && !it.failed);
    if (items.length) { const d = await api('GET', '/api/me').catch(() => null); if (d && d.me?.id !== S.me?.id) { location.reload(); return 0; } }
    for (const it of items) {
      try {
        if (it.kind === 'photo') { const f = new FormData(); for (const [k, v] of Object.entries(it.fields)) f.set(k, v); f.set('file', it.blob, 'photo.jpg'); await api('POST', '/api/photos', f); }
        else await api('POST', it.kind === 'visit' ? '/api/visits' : '/api/dailies', it.payload);
        await outbox.del(it.id); sent++;
      } catch (e) { if (e.status === 0 || e.status === 401 || e.status === 429 || e.status >= 500) break; /* 로그인 끊김·서버 오류는 지우지 않고 다음에 다시 */ await outbox.mark(it.id, e.message); toast(`보관한 1건을 보내지 못했습니다: ${e.message} 글은 휴대폰에 남겨 두었습니다(내 정보 → 보내지 못한 글).`); }
    }
  } finally { flushing = false; }
  if (sent) toast(`보관해 둔 ${sent}건을 보냈습니다.`);
  return sent;
}

/** 쓰기 화면 위 한 줄: 보낼 글·보내지 못한 글 */
export async function keptLine() {
  const n = await outbox.count().catch(() => 0), f = await outbox.stuck().catch(() => 0);
  return (n ? `<p class="meta warn" id="kept">전송 대기 ${n}건 · 신호가 잡히면 저절로 보냅니다</p>` : '') + (f ? `<p class="meta warn"><a href="#me">보내지 못한 글 ${f}건</a> · 내 정보에서 복사해 다시 올려 주세요</p>` : '');
}
async function refreshKept() { const k = V.querySelector('#kept'); if (!k) return; const n = await outbox.count(); if (n) k.textContent = `전송 대기 ${n}건 · 신호가 잡히면 저절로 보냅니다`; else k.remove(); }
// 신호가 약해 'online'이 안 오는 곳: 보관 글이 있으면 30초마다 다시 보내 봄
setInterval(async () => { try { if (S.org && (await outbox.count())) { await flushOutbox(); await refreshKept(); } } catch {} }, 30000);

/** 서버에 보내되, 연결이 없으면 휴대폰에 보관. 결과: {ok, saved:'server'|'phone', data} */
export async function sendOrKeep(kind, payload, extra = {}) {
  try {
    if (kind === 'photo') { const f = new FormData(); for (const [k, v] of Object.entries(payload)) f.set(k, v); f.set('file', extra.blob, 'photo.jpg'); return { saved: 'server', data: await api('POST', '/api/photos', f) }; }
    return { saved: 'server', data: await api('POST', kind === 'visit' ? '/api/visits' : '/api/dailies', payload) };
  } catch (e) {
    if (e.status !== 0) throw e;
    await outbox.add(kind === 'photo' ? { kind, fields: payload, blob: extra.blob } : { kind, payload });
    return { saved: 'phone' };
  }
}

// ───────── 사진 줄이기(휴대폰에서 1600px·600KB 이하 JPG로) ─────────
export async function shrinkPhoto(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw new Error('사진을 읽지 못했습니다.');
  for (const [max, q] of [[1600, 0.72], [1280, 0.6], [1024, 0.5]]) {
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= 600 * 1024) return blob;
  }
  throw new Error('사진이 너무 커서 줄이지 못했습니다.');
}

// ───────── 말로 입력(브라우저가 지원하면 큰 마이크 버튼, 아니면 키보드 마이크) ─────────
export function attachMic(btn, area, onChange) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { btn.classList.add('kbd'); btn.addEventListener('click', () => { area.focus(); toast('키보드의 마이크 버튼을 눌러 말해 주세요.'); }); return; }
  let rec = null;
  btn.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'ko-KR'; rec.interimResults = true; rec.continuous = true;
    const base = area.value ? area.value.replace(/\s*$/, ' ') : '';
    let fin = '';
    rec.onresult = (ev) => { let interim = ''; for (let i = ev.resultIndex; i < ev.results.length; i++) { const t = ev.results[i][0].transcript; if (ev.results[i].isFinal) fin += t + ' '; else interim += t; } area.value = base + fin + interim; onChange?.(); };
    rec.onend = () => { rec = null; btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); };
    rec.onerror = () => toast('마이크를 쓸 수 없습니다. 키보드의 마이크 버튼을 써 주세요.');
    rec.start(); btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true');
  });
}

// ───────── 시작 ─────────
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.install = e; });
$('#orgBtn').addEventListener('click', () => (location.hash = '#me'));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
loadMe().then(() => { route(); flushOutbox(); }).catch((e) => { V.innerHTML = `<p class="warn">${esc(e.message)}</p><div class="btns"><button id="rl">다시 시도</button></div>`; $('#rl').addEventListener('click', () => location.reload()); });


// ───────── 받은 지시(대표·책임자·운영 → 나): 화면 맨 위. 누르는 것 하나로 답함 ─────────
export async function ordersBox(el) {
  if (!el) return;
  let r; try { r = await api('GET', '/api/orders/inbox'); } catch { return; }
  const draw = () => {
    if (!r.open.length) { el.innerHTML = ''; return; }
    el.innerHTML = `<div class="card orders"><b>받은 지시 ${r.open.length}건</b>${r.open.map((o) => `<div class="ord" data-o="${esc(o.id)}">
      <div><span class="tag ${o.src === 'return' ? 'hot' : 'pending'}">${esc(o.label)}</span> ${esc(o.text)}</div>
      <div class="meta">${esc(o.from)}${o.site ? ' · ' + esc(o.site) : ''} · 기한 ${esc(o.due.slice(5))}${o.due < today() ? ' <b class="warn">지남</b>' : ''}${o.status === 'doing' ? ' · 진행 중' : ''}</div>
      <div class="btns"><button class="small go" data-s="done">했음</button><button class="small" data-s="doing">진행 중</button><button class="small stop" data-s="cannot">못 함</button>${o.ref && (o.src === 'return' || o.src === 'feedback') ? `<a class="small" href="#d-${esc(o.ref)}">일보 보기</a>` : ''}</div></div>`).join('')}</div>`;
  };
  draw();
  // 화면에 뜬 것만으로 '확인'(안 봄 → 확인) — 보낸 쪽에서 안 본 사람과 본 사람을 가른다
  for (const o of r.open.filter((x) => x.status === 'none')) api('POST', `/api/orders/${o.id}/ack`, { status: 'seen' }).then(() => { o.status = 'seen'; }).catch(() => {});
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    const id = b.closest('[data-o]').dataset.o;
    let reason = '';
    if (b.dataset.s === 'cannot') { reason = (prompt('못 하는 이유를 한 줄로 적어 주세요. 운영이 바로 받습니다.') || '').trim(); if (!reason) return; }
    try {
      await api('POST', `/api/orders/${id}/ack`, { status: b.dataset.s, reason });
      const o = r.open.find((x) => x.id === id);
      if (b.dataset.s === 'doing') o.status = 'doing'; else r.open = r.open.filter((x) => x.id !== id);
      toast(b.dataset.s === 'done' ? '했음으로 남겼습니다.' : b.dataset.s === 'doing' ? '진행 중으로 남겼습니다.' : '못 함과 이유를 운영에 보냈습니다.');
      draw();
    } catch (er) { toast(er.message); }
  });
}
