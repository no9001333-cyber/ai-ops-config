'use strict';
{
// ───────── 기본 도구 ─────────
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dday = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); if (!m) return null; const t = new Date(+m[1], m[2] - 1, +m[3]); const n = new Date(); n.setHours(0, 0, 0, 0); return Math.round((t - n) / 864e5); };
const ddLabel = (x) => x === null ? '미정' : x < 0 ? '지남' : x === 0 ? '오늘' : 'D-' + x;
const ROLE = { owner: '소유자', admin: '관리자', member: '직원', viewer: '열람자' };
const STATE = { pending: '확인 대기', approved: '승인', returned: '반려' };
const SITE_STATE = { planned: '예정', active: '진행', closed: '닫힘' };
const DEC = { pending: '대기', go: 'Go', stop: 'Stop', hold: '보류' };
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

// 서버와 같은 입력 금지 규칙(src/sensitive.ts)
const SENS = [[/\b\d{6}\s?-\s?[1-8]\d{6}\b/, '주민등록번호로 보이는 숫자'], [/(계좌|입금\s*계좌|통장)\s*(번호)?\s*[:：]?\s*\d/, '계좌 정보'], [/\b\d{3,6}-\d{2,6}-\d{4,8}\b/, '계좌번호로 보이는 숫자'], [/(급여|월급|연봉|임금|일당)\s*[:：]?\s*[\d,.]+\s*(원|만|천)/, '급여 금액'], [/(진단명|병명|질병|입원|건강검진|처방)/, '건강 정보'], [/(신분증|운전면허\s*번호|여권\s*번호|외국인\s*등록\s*번호)/, '신분증 정보'], [/(내역서\s*원본|일위대가|단가\s*산출)/, '내역서 원본']];
const sensitive = (...t) => { const s = t.join('\n'); return SENS.filter(([r]) => r.test(s)).map((x) => x[1]); };

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); }

class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data; } }
async function api(method, path, body) {
  let r;
  try {
    r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch { throw new ApiError(0, '인터넷 연결을 확인해 주세요.'); }
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (r.status === 401 && path !== '/api/me') { S.me = null; route(); }
  if (!r.ok) throw new ApiError(r.status, data?.error || '처리하지 못했습니다.', data);
  return data;
}

// ───────── 상태 ─────────
const S = { me: null, org: null, orgs: [], ai: false, sites: [], kinds: [], badge: 0 };
const isAdmin = () => S.org && (S.org.role === 'owner' || S.org.role === 'admin');
const isOwner = () => S.org && S.org.role === 'owner';
const canWriteAny = () => S.sites.some((s) => s.canWrite);

async function loadMe() {
  try { const d = await api('GET', '/api/me'); S.me = d.me; S.org = d.org; S.orgs = d.orgs; S.ai = d.aiEnabled; document.title = d.appName; $('#appTitle').textContent = d.appName; }
  catch (e) { S.me = null; if (e.status !== 401) throw e; }
  if (S.org) { [S.sites, S.kinds] = await Promise.all([api('GET', '/api/sites'), api('GET', '/api/kinds')]); }
}

// ───────── 아래 탭 ─────────
const ICON = {
  home: '<svg viewBox="0 0 24 24"><path d="M3 12l9-8 9 8M5 10v10h14V10"/></svg>',
  write: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>',
  decide: '<svg viewBox="0 0 24 24"><path d="M5 12l4 4L19 6"/></svg>',
  admin: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>',
};
function renderNav(cur) {
  const n = $('#nav');
  if (!S.org) { n.hidden = true; return; }
  const tabs = [['home', '상황판'], ...(canWriteAny() ? [['write', '일보 쓰기']] : []), ['list', '일보'], ...(isAdmin() ? [['decide', '결정'], ['admin', '관리']] : [['me', '내 정보']])];
  n.hidden = false;
  n.innerHTML = tabs.map(([k, l]) => `<a href="#${k}" ${cur === k ? 'aria-current="page"' : ''}>${ICON[k] || ICON.admin}${l}${k === 'decide' && S.badge ? `<span class="badge">${S.badge}</span>` : ''}</a>`).join('');
  const ob = $('#orgBtn'); ob.hidden = false; ob.textContent = `${S.org.orgName} · ${ROLE[S.org.role]}`;
}
$('#orgBtn').addEventListener('click', () => (location.hash = '#me'));

// ───────── 라우팅 ─────────
const V = $('#view');
async function route() {
  const h = location.hash.slice(1) || 'home';
  window.scrollTo(0, 0);
  if (!S.me) { $('#nav').hidden = true; $('#orgBtn').hidden = true; return viewLogin(); }
  if (!S.org) { $('#nav').hidden = true; $('#orgBtn').hidden = true; return viewNoOrg(); }
  const [name, arg] = h.split('-');
  renderNav(name === 'd' ? 'list' : name);
  try {
    if (name === 'write') return await viewWrite(arg);
    if (name === 'list') return await viewList();
    if (name === 'd') return await viewDaily(h.slice(2));
    if (name === 'decide' && isAdmin()) return await viewDecide();
    if (name === 'admin' && isAdmin()) return await viewAdmin(arg || 'members');
    if (name === 'me') return await viewMe();
    return await viewHome();
  } catch (e) { V.innerHTML = `<p class="warn">${esc(e.message)}</p>${outbox().length ? `<p class="meta">휴대폰에 보관된 일보 ${outbox().length}건은 연결되면 자동으로 보냅니다.</p>` : ''}<div class="btns"><button id="rt">다시 시도</button><a href="#write"><button class="main">일보 쓰기</button></a></div>`; $('#rt').addEventListener('click', route); }
}
addEventListener('hashchange', route);
addEventListener('online', () => { if (V.querySelector('#rt')) route(); });

// ───────── 로그인 ─────────
function viewLogin() {
  const q = new URLSearchParams(location.search);
  const invite = q.get('invite') || store.get('invite', '');
  if (q.get('invite')) store.set('invite', q.get('invite'));
  const setup = q.get('setup');
  const done = async () => { store.set('invite', ''); history.replaceState(null, '', '/' + location.hash); await loadMe(); route(); flushOutbox(); };
  if (invite && !q.get('code')) {
    V.innerHTML = `<div class="login card"><h2>들어가기</h2><p class="meta">회사에서 보낸 링크입니다. 한 번 들어오면 이 휴대폰에서는 계속 로그인되어 있습니다.</p>
      <form id="lf"><label for="ln">이름 (처음 한 번)</label><input id="ln" autocomplete="name" placeholder="예: 홍길동" maxlength="40">
      <div class="btns"><button class="main">들어가기</button></div></form><p id="msg" class="hint"></p></div>`;
    $('#lf').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#msg').textContent = '확인 중…';
      try { await api('POST', '/api/auth/link', { invite, name: $('#ln').value }); await done(); }
      catch (er) { store.set('invite', ''); $('#msg').textContent = er.message; }
    });
    return;
  }
  if (setup) {
    V.innerHTML = `<div class="login card"><h2>처음 설정</h2><p class="meta">회사 소유자 계정을 만듭니다. 이 주소는 다른 사람에게 보내지 마세요.</p>
      <form id="sf"><label for="se">이메일</label><input id="se" type="email" required autocomplete="email"><label for="sn2">이름</label><input id="sn2" maxlength="40" autocomplete="name">
      <div class="btns"><button class="main">시작</button></div></form><p id="msg" class="hint"></p></div>`;
    $('#sf').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#msg').textContent = '확인 중…';
      try { await api('POST', '/api/auth/setup', { token: setup, email: $('#se').value, name: $('#sn2').value }); history.replaceState(null, '', '/'); await loadMe(); route(); }
      catch (er) { $('#msg').textContent = er.message; }
    });
    return;
  }
  V.innerHTML = `<div class="login card">
    <h2>로그인</h2><p class="meta">${invite ? '초대받은 이메일을 넣으면 코드를 보내 드립니다.' : '회사 이메일을 넣으면 로그인 코드를 보내 드립니다.'} 비밀번호는 없습니다.</p>
    <form id="f1"><label for="em">이메일</label><input id="em" type="email" autocomplete="email" inputmode="email" required value="${esc(q.get('email') || store.get('email', ''))}">
    <div class="btns"><button class="main" id="b1">코드 받기</button></div></form>
    <form id="f2" hidden><label for="cd">받은 코드 6자리</label><input id="cd" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" required>
    <label for="nm">이름 (처음 한 번)</label><input id="nm" autocomplete="name" placeholder="예: 홍길동">
    <div class="btns"><button class="main">로그인</button><button type="button" class="link" id="again">코드 다시 받기</button></div></form>
    <p id="msg" class="hint"></p></div>`;
  const msg = $('#msg');
  const send = async (e) => {
    e?.preventDefault(); msg.textContent = '보내는 중…';
    try {
      const d = await api('POST', '/api/auth/request', { email: $('#em').value });
      store.set('email', $('#em').value.trim());
      $('#f2').hidden = false; $('#cd').focus();
      msg.textContent = d.devCode ? `시험 모드 코드: ${d.devCode}` : d.mailed ? '메일로 코드를 보냈습니다(10분 안에 입력).' : '지금은 메일로 코드를 보낼 수 없습니다. 관리자에게 로그인 링크를 받아 주세요.';
    } catch (er) { msg.textContent = er.message; }
  };
  $('#f1').addEventListener('submit', send);
  $('#again').addEventListener('click', send);
  $('#f2').addEventListener('submit', async (e) => {
    e.preventDefault(); msg.textContent = '확인 중…';
    try {
      await api('POST', '/api/auth/verify', { email: $('#em').value, code: $('#cd').value.trim(), name: $('#nm').value, invite: invite || undefined });
      store.set('invite', ''); history.replaceState(null, '', '/' + location.hash);
      await loadMe(); route(); flushOutbox();
    } catch (er) { msg.textContent = er.message; }
  });
}

function viewNoOrg() {
  V.innerHTML = `<div class="login card"><h2>회사 만들기</h2>
    <p class="meta">이미 쓰는 회사가 있으면 관리자에게 초대 링크를 받아 열어 주세요. 새로 시작하면 만든 사람이 소유자가 됩니다.</p>
    <form id="f"><label for="cn">회사 이름</label><input id="cn" required maxlength="60"><label for="ct">내 직함 (선택)</label><input id="ct" maxlength="30">
    <div class="btns"><button class="main">만들기</button><button type="button" class="link" id="lo">로그아웃</button></div></form><p id="msg" class="hint"></p></div>`;
  $('#f').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/orgs', { name: $('#cn').value, title: $('#ct').value }); await loadMe(); location.hash = '#admin-sites'; route(); } catch (er) { $('#msg').textContent = er.message; } });
  $('#lo').addEventListener('click', logout);
}
async function logout() { try { await api('POST', '/api/auth/logout'); } catch {} S.me = null; S.org = null; route(); }

// ───────── 상황판 ─────────
async function viewHome() {
  V.innerHTML = '<p class="empty">불러오는 중…</p>';
  const b = await api('GET', '/api/board');
  S.badge = b.decisions.length; renderNav('home');
  const missing = b.sites.filter((s) => !s.today_count);
  const hotDl = b.deadlines.filter((d) => { const x = dday(d.due); return x !== null && x <= 3; }).length;
  V.innerHTML = `
  <div class="read"><div><b class="${b.toReview.length ? 'hot' : ''}">${b.toReview.length}</b><span>승인할 일보</span></div>
    <div><b class="${missing.length ? 'hot' : ''}">${missing.length}</b><span>일보 빠진 현장</span></div>
    <div><b class="${hotDl ? 'hot' : ''}">${isAdmin() ? b.decisions.length : hotDl}</b><span>${isAdmin() ? '결정 대기' : 'D-3 이내 마감'}</span></div></div>
  ${b.returned.length ? `<h2>반려된 내 일보</h2>${b.returned.map((d) => `<a class="card" href="#d-${esc(d.id)}"><span class="tag returned">반려</span>${esc(d.site)} · ${esc(d.day)}<div class="meta">${esc(d.review_note)}</div></a>`).join('')}` : ''}
  <div class="cols"><div>
  ${b.toReview.length ? `<h2>승인할 일보</h2>${b.toReview.map((d) => `<a class="card row" href="#d-${esc(d.id)}"><span>${esc(d.site)} · ${esc(d.day)}</span><span class="meta">${esc(d.author)}</span></a>`).join('')}` : ''}
  <h2>현장 (${esc(b.today)})</h2>
  ${b.sites.map((s) => `<div class="card row"><div><b>${esc(s.name)}</b><div class="meta">마지막 일보 ${esc(s.last_day || '없음')}${s.pending_count ? ` · 확인 대기 ${s.pending_count}` : ''}</div></div>${s.today_count ? '<span class="tag approved">오늘 있음</span>' : '<span class="tag hot">오늘 없음</span>'}</div>`).join('') || `<p class="empty">진행 중인 현장이 없습니다.${isAdmin() ? ' <a href="#admin-sites">현장 추가</a>' : ''}</p>`}
  </div><div>
  ${isAdmin() ? `<h2>결정 대기</h2>${b.decisions.map((d) => `<a class="card" href="#decide">${esc(d.title)}<div class="meta">${esc(d.biz)}${d.due ? ' · ' + ddLabel(dday(d.due)) : ''}</div></a>`).join('') || '<p class="empty">없음</p>'}` : ''}
  <h2>다가오는 마감</h2>
  ${b.deadlines.map((d) => { const x = dday(d.due); return `<div class="card dl"><div class="dd ${x !== null && x <= 1 ? 'hot' : x !== null && x <= 3 ? 'warn' : ''}">${ddLabel(x)}</div><div>${esc(d.title)}<div class="meta">${esc(d.biz)} · ${esc(d.due)}${d.owner_text ? ' · ' + esc(d.owner_text) : ''}</div></div></div>`; }).join('') || '<p class="empty">열린 마감 없음</p>'}
  </div></div>
  ${outbox().length ? `<p class="warn">전송 대기 일보 ${outbox().length}건: 연결되면 자동으로 보냅니다. <button class="small" id="flush">지금 보내기</button></p>` : ''}`;
  $('#flush')?.addEventListener('click', flushOutbox);
}

// ───────── 일보 쓰기 ─────────
const outbox = () => store.get('outbox', []);
async function flushOutbox() {
  const box = outbox(); if (!box.length || !S.org) return;
  const left = [];
  for (const it of box) {
    try { await api('POST', '/api/dailies', it); } catch (e) { if (e.status === 0) left.push(it); else toast(`대기 일보 1건 전송 실패: ${e.message}`); }
  }
  store.set('outbox', left);
  if (box.length > left.length) toast(`대기 일보 ${box.length - left.length}건을 보냈습니다.`);
}
addEventListener('online', flushOutbox);

function viewWrite(editId) {
  const sites = S.sites.filter((s) => s.canWrite);
  const draft = store.get('draft', {});
  let tidy = draft.tidy || null;
  V.innerHTML = `<h2>${editId ? '일보 고치기' : '일보 쓰기'}</h2>
  <form id="f" class="card">
    <div class="two"><div><label for="site">현장</label><select id="site" required><option value="">현장 고르기</option>${sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}${s.state === 'planned' ? ' (예정)' : ''}</option>`).join('')}</select></div>
    <div><label for="day">날짜</label><input id="day" type="date" required max="${today()}"></div></div>
    <p class="hint" id="kh"></p>
    <label for="raw">오늘 한 일 (말하거나 적기)</label>
    <textarea id="raw" required maxlength="4000" placeholder="키보드의 마이크 버튼을 누르고 말해도 됩니다. 예: 101동 3층 슬리브 매립 끝, 통신 3명 전기 4명, UTP 2박스 부족, 내일 4층 입선."></textarea>
    <div class="btns"><button type="button" id="mic" hidden>말로 입력</button>${S.ai ? '<button type="button" id="tidy">자동 정리</button>' : ''}<button class="main" id="save">${editId ? '고쳐서 다시 올리기' : '저장'}</button></div>
    <p class="hint">입력 금지: 주민등록번호, 계좌번호, 급여, 건강 정보, 신분증, 내역서 원본. 들어가면 저장되지 않습니다.</p>
    <div id="warn" class="warn" hidden></div><div id="sum"></div><p id="st" class="hint" role="status"></p>
  </form>`;
  const site = $('#site'), raw = $('#raw'), day = $('#day');
  const cur = () => S.sites.find((s) => s.id === site.value);
  site.value = draft.site && sites.some((s) => s.id === draft.site) ? draft.site : (sites.length === 1 ? sites[0].id : store.get('lastSite', ''));
  day.value = draft.day || today(); raw.value = draft.raw || '';
  const hint = () => { const s = cur(); $('#kh').textContent = s ? `${s.kindName} 양식: ${s.items.join(' · ')}${s.checks.length ? ' / 꼭 적을 것: ' + s.checks.join(', ') : ''}` : ''; };
  const save = () => store.set('draft', { site: site.value, day: day.value, raw: raw.value, tidy, editId });
  const drawSum = () => {
    const box = $('#sum'); const s = cur();
    if (!tidy || !s) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="card" style="margin-top:12px"><b>정리본</b> <span class="meta">칸을 눌러 바로 고칠 수 있습니다.</span>
      <dl class="sum">${s.items.map((it, i) => `<dt><label for="s${i}" style="margin:0">${esc(it)}</label></dt><dd><input id="s${i}" data-k="${esc(it)}" value="${esc(tidy.summary[it] || '')}"></dd>`).join('')}</dl>
      ${tidy.missing.length ? `<p class="warn">빠진 것: ${esc(tidy.missing.join(', '))}. 원문에 더 적고 다시 정리하거나 그대로 저장하세요.</p>` : '<p class="ok">꼭 적을 것이 모두 들어 있습니다.</p>'}</div>`;
    box.querySelectorAll('input[data-k]').forEach((inp) => inp.addEventListener('input', () => { tidy.summary[inp.dataset.k] = inp.value; save(); }));
  };
  if (editId) {
    api('GET', '/api/dailies/' + editId).then((d) => { site.value = d.siteId; site.disabled = true; day.value = d.day; day.disabled = true; raw.value = d.raw; tidy = Object.keys(d.summary).length ? { summary: d.summary, missing: d.missing } : null; hint(); drawSum(); });
  }
  hint(); drawSum();
  site.addEventListener('change', () => { tidy = null; drawSum(); hint(); save(); store.set('lastSite', site.value); });
  day.addEventListener('change', save);
  raw.addEventListener('input', () => { $('#warn').hidden = true; save(); });
  const showWarn = (t) => { const w = $('#warn'); w.textContent = t; w.hidden = false; };

  $('#tidy')?.addEventListener('click', async () => {
    if (!site.value) return showWarn('현장을 먼저 골라 주세요.');
    const bad = sensitive(raw.value); if (bad.length) return showWarn('넣을 수 없는 정보가 있습니다: ' + bad.join(', '));
    if (!raw.value.trim()) return;
    const b = $('#tidy'); b.disabled = true; $('#st').textContent = '정리하는 중… (몇 초)';
    try { tidy = await api('POST', '/api/dailies/tidy', { siteId: site.value, raw: raw.value, day: day.value }); save(); drawSum(); $('#st').textContent = '정리했습니다. 확인 후 저장하세요.'; }
    catch (e) { $('#st').textContent = e.message; }
    finally { b.disabled = false; }
  });

  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const all = [raw.value, ...Object.values(tidy?.summary || {})];
    const bad = sensitive(...all); if (bad.length) return showWarn('저장하지 않았습니다. 넣을 수 없는 정보: ' + bad.join(', '));
    const payload = { siteId: site.value, day: day.value, raw: raw.value, summary: tidy?.summary || {}, missing: tidy?.missing || [] };
    const btn = $('#save'); btn.disabled = true; $('#st').textContent = '저장하는 중…';
    try {
      if (editId) await api('PATCH', '/api/dailies/' + editId, payload);
      else await api('POST', '/api/dailies', { ...payload, clientId: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2) });
      store.set('draft', {}); toast('저장했습니다. 승인되면 표시가 바뀝니다.'); location.hash = '#list';
    } catch (er) {
      if (er.status === 0 && !editId) { const box = outbox(); box.push({ ...payload, clientId: String(Date.now()) + Math.random().toString(36).slice(2) }); store.set('outbox', box); store.set('draft', {}); toast('연결이 없어 휴대폰에 보관했습니다. 연결되면 자동으로 보냅니다.'); location.hash = '#home'; }
      else { showWarn(er.message); $('#st').textContent = ''; }
    } finally { btn.disabled = false; }
  });

  // 말로 입력: 브라우저가 지원하면 버튼, 아니면 키보드 마이크 사용
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    const mic = $('#mic'); mic.hidden = false; let rec = null;
    mic.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = 'ko-KR'; rec.interimResults = true; rec.continuous = true;
      const base = raw.value ? raw.value.replace(/\s*$/, ' ') : '';
      let fin = '';
      rec.onresult = (ev) => { let interim = ''; for (let i = ev.resultIndex; i < ev.results.length; i++) { const t = ev.results[i][0].transcript; if (ev.results[i].isFinal) fin += t + ' '; else interim += t; } raw.value = base + fin + interim; save(); };
      rec.onend = () => { rec = null; mic.textContent = '말로 입력'; mic.classList.remove('stop'); };
      rec.onerror = () => { toast('마이크를 쓸 수 없습니다. 키보드의 마이크 버튼을 써 주세요.'); };
      rec.start(); mic.textContent = '그만 듣기'; mic.classList.add('stop');
    });
  }
}

// ───────── 일보 목록·상세 ─────────
let listFilter = { site: '', state: '' };
async function viewList() {
  const sites = S.sites;
  V.innerHTML = `<h2>일보</h2>
  <div class="chips" id="cs"><button data-s="" aria-pressed="${!listFilter.site}">전체 현장</button>${sites.map((s) => `<button data-s="${esc(s.id)}" aria-pressed="${listFilter.site === s.id}">${esc(s.name)}</button>`).join('')}</div>
  <div class="chips" id="ct"><button data-t="" aria-pressed="${!listFilter.state}">모든 상태</button>${Object.entries(STATE).map(([k, v]) => `<button data-t="${k}" aria-pressed="${listFilter.state === k}">${v}</button>`).join('')}</div>
  <div id="ls"><p class="empty">불러오는 중…</p></div>`;
  $('#cs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { listFilter.site = b.dataset.s; viewList(); } });
  $('#ct').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { listFilter.state = b.dataset.t; viewList(); } });
  const q = new URLSearchParams(Object.entries(listFilter).filter(([, v]) => v)); q.set('limit', '100');
  const rows = await api('GET', '/api/dailies?' + q);
  $('#ls').innerHTML = rows.map((d) => {
    const first = Object.values(d.summary).find((v) => v) || d.raw;
    return `<a class="card" href="#d-${esc(d.id)}"><div class="meta"><span class="tag ${d.state}">${STATE[d.state]}</span>${esc(d.site)} · ${esc(d.day)} · ${esc(d.author)}</div>
      <div style="margin-top:4px">${esc(first.length > 90 ? first.slice(0, 90) + '…' : first)}</div>${d.missing.length ? `<div class="meta" style="color:var(--red)">빠진 것: ${esc(d.missing.join(', '))}</div>` : ''}</a>`;
  }).join('') || '<p class="empty">일보가 없습니다.</p>';
}

async function viewDaily(id) {
  const d = await api('GET', '/api/dailies/' + id);
  const items = Object.entries(d.summary);
  V.innerHTML = `<p class="noprint"><a href="#list">← 일보 목록</a></p>
  <div class="card">
    <h2 style="margin-top:0">${esc(d.site)} 일보 · ${esc(d.day)}</h2>
    <div class="meta"><span class="tag ${d.state}">${STATE[d.state]}</span>작성 ${esc(d.author)}${d.reviewer ? ` · ${d.state === 'approved' ? '승인' : '처리'} ${esc(d.reviewer)}` : ''}</div>
    ${d.state === 'returned' ? `<p class="warn">반려 사유: ${esc(d.reviewNote)}</p>` : ''}
    ${items.length ? `<dl class="sum">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    ${d.missing.length ? `<p class="warn">빠진 것: ${esc(d.missing.join(', '))}</p>` : ''}
    <h3>원문</h3><p style="white-space:pre-wrap;margin:0">${esc(d.raw)}</p>
    <div class="btns">
      ${d.canEdit ? `<a href="#write-${esc(d.id)}"><button type="button">고치기</button></a>` : ''}
      ${d.canApprove && d.state === 'pending' ? '<button class="go" id="ap">승인</button><button class="stop" id="rt">반려</button>' : ''}
      ${d.canApprove && d.state !== 'pending' ? '<button id="ro">확인 대기로 되돌리기</button>' : ''}
      <button id="pr">인쇄·PDF</button>
    </div>
    <p id="st" class="hint"></p>
  </div>`;
  const review = async (action, note = '') => { try { await api('POST', `/api/dailies/${id}/review`, { action, note }); toast(action === 'approve' ? '승인했습니다.' : action === 'return' ? '반려했습니다.' : '되돌렸습니다.'); viewDaily(id); } catch (e) { $('#st').textContent = e.message; } };
  $('#ap')?.addEventListener('click', () => review('approve'));
  $('#ro')?.addEventListener('click', () => review('reopen'));
  $('#rt')?.addEventListener('click', () => {
    const st = $('#st'); st.innerHTML = '<label for="rn">반려 사유 (작성자에게 보입니다)</label><input id="rn" maxlength="300"><div class="btns"><button class="stop" id="rok">반려하기</button></div>';
    $('#rn').focus(); $('#rok').addEventListener('click', () => { const v = $('#rn').value.trim(); if (!v) return $('#rn').focus(); review('return', v); });
  });
  $('#pr').addEventListener('click', () => { try { window.print(); } catch { toast('이 화면에서는 인쇄할 수 없습니다.'); } });
}

// ───────── 결정 ─────────
async function viewDecide() {
  const rows = await api('GET', '/api/decisions');
  const wait = rows.filter((r) => r.status === 'pending'), done = rows.filter((r) => r.status !== 'pending');
  S.badge = wait.length; renderNav('decide');
  V.innerHTML = `<h2>결정 대기</h2>
  <p class="meta">${isOwner() ? '누르면 바로 기록됩니다. 이유는 한 줄이면 충분합니다.' : 'Go·Stop·보류는 소유자만 누를 수 있습니다. 안건은 관리자가 올립니다.'}</p>
  ${wait.map((d) => `<div class="card" data-id="${esc(d.id)}"><b>${esc(d.title)}</b><div class="meta">${esc(d.biz)}${d.due ? ` · 마감 ${esc(d.due)} (${ddLabel(dday(d.due))})` : ''}</div>${d.detail ? `<p style="white-space:pre-wrap;margin:6px 0 0">${esc(d.detail)}</p>` : ''}
    ${isOwner() ? `<label for="c-${esc(d.id)}">이유·조건 (선택)</label><input id="c-${esc(d.id)}" maxlength="300"><div class="btns"><button class="go" data-a="go">Go</button><button class="stop" data-a="stop">Stop</button><button data-a="hold">보류</button></div>` : ''}</div>`).join('') || '<p class="empty">기다리는 결정이 없습니다.</p>'}
  <details class="card"><summary><b>안건 올리기</b></summary><form id="nf"><label for="nt">안건</label><input id="nt" required maxlength="200"><div class="two"><div><label for="nb">사업</label><input id="nb" maxlength="40"></div><div><label for="nd">마감 (선택)</label><input id="nd" type="date"></div></div><label for="nx">설명 (선택)</label><textarea id="nx" maxlength="2000" style="min-height:90px"></textarea><div class="btns"><button class="main">올리기</button></div><p id="nm" class="hint"></p></form></details>
  <h2>결정됨</h2>
  ${done.map((d) => `<div class="card"><span class="tag ${d.status === 'go' ? 'approved' : d.status === 'stop' ? 'returned' : 'pending'}">${DEC[d.status]}</span>${esc(d.title)}<div class="meta">${esc(d.decided_name || '')} · ${esc((d.decided_at || '').slice(0, 10))}${d.comment ? ' · ' + esc(d.comment) : ''}${isOwner() ? ` <button class="link" data-undo="${esc(d.id)}">되돌리기</button>` : ''}</div></div>`).join('') || '<p class="empty">아직 없음</p>'}`;
  V.addEventListener('click', decideClick);
  $('#nf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/decisions', { title: $('#nt').value, biz: $('#nb').value, due: $('#nd').value, detail: $('#nx').value }); toast('안건을 올렸습니다.'); viewDecide(); } catch (er) { $('#nm').textContent = er.message; } });
}
async function decideClick(e) {
  const b = e.target.closest('button[data-a],button[data-undo]'); if (!b) return;
  V.removeEventListener('click', decideClick);
  try {
    if (b.dataset.undo) await api('POST', `/api/decisions/${b.dataset.undo}/decide`, { status: 'pending' });
    else { const card = b.closest('.card'); await api('POST', `/api/decisions/${card.dataset.id}/decide`, { status: b.dataset.a, comment: card.querySelector('input').value }); toast(`${DEC[b.dataset.a]}로 기록했습니다.`); }
  } catch (er) { toast(er.message); }
  viewDecide();
}

// ───────── 관리 ─────────
const ADMIN_TABS = [['members', '구성원'], ['sites', '현장'], ['kinds', '양식'], ['deadlines', '마감'], ['export', '내보내기'], ['audit', '기록']];
const ACT = { 'auth.login': '로그인', 'org.create': '회사 만듦', 'member.join': '가입', 'member.remove': '구성원 내보냄', 'member.role': '등급 바꿈', 'member.link': '로그인 링크 발급', 'invite.create': '초대', 'site.create': '현장 추가', 'site.update': '현장 수정', 'site.members': '현장 배정 바꿈', 'kind.create': '양식 추가', 'kind.update': '양식 수정', 'daily.create': '일보 올림', 'daily.update': '일보 고침', 'daily.approve': '일보 승인', 'daily.return': '일보 반려', 'daily.reopen': '일보 되돌림', 'decision.create': '안건 올림', 'decision.go': 'Go 결정', 'decision.stop': 'Stop 결정', 'decision.hold': '보류', 'decision.pending': '결정 되돌림', 'deadline.create': '마감 추가', 'deadline.done': '마감 완료', 'deadline.open': '마감 다시 열기', 'deadline.missed': '마감 놓침', 'export.dailies': '엑셀 내보내기' };
async function viewAdmin(tab) {
  V.innerHTML = `<h2>관리</h2><div class="tabs">${ADMIN_TABS.map(([k, l]) => `<a href="#admin-${k}"><button class="small" aria-pressed="${k === tab}" ${k === tab ? 'style="background:var(--dark);color:#fff"' : ''}>${l}</button></a>`).join('')}<a href="#me"><button class="small">내 정보</button></a></div><div id="ad"><p class="empty">불러오는 중…</p></div>`;
  const ad = $('#ad');
  if (tab === 'members') return adminMembers(ad);
  if (tab === 'sites') return adminSites(ad);
  if (tab === 'kinds') return adminKinds(ad);
  if (tab === 'deadlines') return adminDeadlines(ad);
  if (tab === 'export') return adminExport(ad);
  if (tab === 'audit') return adminAudit(ad);
}

async function adminMembers(ad) {
  const { members, invites } = await api('GET', '/api/members');
  const roles = isOwner() ? ['owner', 'admin', 'member', 'viewer'] : ['member', 'viewer'];
  ad.innerHTML = `<details class="card" open><summary><b>초대하기</b></summary><form id="inv">
    <div class="two"><div><label for="ie">이메일</label><input id="ie" type="email" required></div><div><label for="ir">등급</label><select id="ir">${(isOwner() ? ['admin', 'member', 'viewer'] : ['member', 'viewer']).map((r) => `<option value="${r}" ${r === 'member' ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select></div></div>
    <label>배정 현장 (직원만, 안 고르면 배정 없는 현장 전체)</label><div class="chips" id="isites" style="flex-wrap:wrap">${S.sites.map((s) => `<button type="button" data-s="${esc(s.id)}" aria-pressed="false">${esc(s.name)}</button>`).join('')}</div>
    <div class="btns"><button class="main">초대 링크 만들기</button></div><div id="il"></div></form></details>
  <p class="meta">등급: 소유자=전부·결정 / 관리자=구성원·현장·양식·승인 / 직원=배정 현장 일보 쓰기 / 열람자=보기만. 빼면 그 즉시 접속이 끊기고, 쓴 일보는 회사에 남습니다.</p>
  <table><thead><tr><th>이름</th><th style="white-space:nowrap">등급</th><th></th></tr></thead><tbody>${members.map((m) => `<tr data-u="${esc(m.id)}"><td>${esc(m.name)}<div class="meta">${esc(m.email)}${m.status === 'removed' ? ' · 회수됨' : ''}</div></td>
    <td style="white-space:nowrap">${m.status === 'active' && m.id !== S.me.id && roles.includes(m.role) ? `<select data-role aria-label="등급">${roles.map((r) => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select>` : ROLE[m.role]}</td>
    <td><div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">${m.status === 'active' && (m.id === S.me.id || roles.includes(m.role)) ? '<button class="small" data-ln style="white-space:nowrap">링크</button> ' : ''}${m.status === 'active' && m.id !== S.me.id && roles.includes(m.role) ? '<button class="small stop" data-rm>빼기</button>' : ''}</div></td></tr>`).join('')}</tbody></table>
  ${invites.length ? `<h3>사용 전 초대</h3>${invites.map((i) => `<div class="meta">${esc(i.email)} · ${ROLE[i.role]} · ${esc(i.expires_at.slice(0, 10))}까지</div>`).join('')}` : ''}`;
  const picked = new Set();
  $('#isites').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); on ? picked.add(b.dataset.s) : picked.delete(b.dataset.s); });
  $('#inv').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', '/api/invites', { email: $('#ie').value, role: $('#ir').value, siteIds: [...picked] });
      $('#il').innerHTML = `<p class="ok">${r.mailed ? '초대 메일을 보냈습니다. ' : ''}아래 링크를 문자·카톡으로 보내세요. 링크를 열면 바로 들어옵니다(7일, 한 번만).</p><input readonly id="lk" value="${esc(r.link)}"><div class="btns"><button type="button" id="cp">링크 복사</button></div>`;
      $('#cp').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.link); toast('복사했습니다.'); } catch { $('#lk').select(); } });
    } catch (er) { $('#il').innerHTML = `<p class="warn">${esc(er.message)}</p>`; }
  });
  ad.querySelectorAll('select[data-role]').forEach((s) => s.addEventListener('change', async () => { try { await api('PATCH', '/api/members/' + s.closest('tr').dataset.u, { role: s.value }); toast('등급을 바꿨습니다.'); } catch (er) { toast(er.message); adminMembers(ad); } }));
  ad.querySelectorAll('button[data-ln]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const r = await api('POST', '/api/members/' + b.closest('tr').dataset.u + '/login-link');
      const tr = b.closest('tr'); const row = document.createElement('tr');
      row.innerHTML = `<td colspan="3"><p class="ok">이 링크를 본인에게 문자·카톡으로 보내세요(7일, 한 번만).</p><input readonly value="${esc(r.link)}"></td>`; tr.after(row);
      try { await navigator.clipboard.writeText(r.link); toast('링크를 복사했습니다.'); } catch {}
    } catch (er) { toast(er.message); }
  }));
  ad.querySelectorAll('button[data-rm]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = '정말 빼기'; return; }
    try { await api('DELETE', '/api/members/' + b.closest('tr').dataset.u); toast('뺐습니다. 접속이 바로 끊깁니다.'); adminMembers(ad); } catch (er) { toast(er.message); }
  }));
}

async function adminSites(ad) {
  const all = S.sites;
  ad.innerHTML = `<details class="card" ${all.length ? '' : 'open'}><summary><b>현장 추가</b></summary><form id="sf">
    <label for="sn">현장 이름</label><input id="sn" required maxlength="60" placeholder="예: 고양탄현 A-3BL 2공구">
    <div class="two"><div><label for="sk">현장 유형(일보 양식)</label><select id="sk">${S.kinds.map((k) => `<option value="${esc(k.id)}">${esc(k.name)}</option>`).join('')}</select></div><div><label for="sb">사업·회사</label><input id="sb" maxlength="40"></div></div>
    <label for="ss">상태</label><select id="ss"><option value="active">진행</option><option value="planned">예정</option></select>
    <div class="btns"><button class="main">추가</button></div><p id="sm" class="hint"></p></form></details>
  ${all.map((s) => `<div class="card" data-s="${esc(s.id)}"><div class="row"><b>${esc(s.name)}</b><span class="tag">${SITE_STATE[s.state]}</span></div><div class="meta">${esc(s.kindName)}${s.biz ? ' · ' + esc(s.biz) : ''}</div>
    <div class="btns"><select data-st aria-label="상태" style="width:auto">${Object.entries(SITE_STATE).map(([k, v]) => `<option value="${k}" ${k === s.state ? 'selected' : ''}>${v}</option>`).join('')}</select><button class="small" data-mem>담당·승인자</button></div><div data-box></div></div>`).join('') || '<p class="empty">현장이 없습니다.</p>'}`;
  $('#sf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/sites', { name: $('#sn').value, kindId: $('#sk').value, biz: $('#sb').value, state: $('#ss').value }); S.sites = await api('GET', '/api/sites'); toast('현장을 추가했습니다.'); adminSites(ad); } catch (er) { $('#sm').textContent = er.message; } });
  ad.querySelectorAll('select[data-st]').forEach((s) => s.addEventListener('change', async () => { try { await api('PATCH', '/api/sites/' + s.closest('.card').dataset.s, { state: s.value }); S.sites = await api('GET', '/api/sites'); toast('바꿨습니다.'); } catch (er) { toast(er.message); } }));
  ad.querySelectorAll('button[data-mem]').forEach((b) => b.addEventListener('click', async () => {
    const card = b.closest('.card'); const sid = card.dataset.s; const box = card.querySelector('[data-box]');
    const [{ members }, cur] = await Promise.all([api('GET', '/api/members'), api('GET', `/api/sites/${sid}/members`)]);
    const map = new Map(cur.map((x) => [x.userId, x.canApprove]));
    box.innerHTML = `<p class="hint">체크한 사람만 이 현장 일보를 씁니다(아무도 체크 안 하면 모든 직원). 승인자는 이 현장 일보를 승인합니다.</p>
      <table><tbody>${members.filter((m) => m.status === 'active' && (m.role === 'member' || m.role === 'viewer')).map((m) => `<tr data-u="${esc(m.id)}"><td>${esc(m.name)}<div class="meta">${ROLE[m.role]}</div></td><td><label style="margin:0;font-weight:500"><input type="checkbox" data-in ${map.has(m.id) ? 'checked' : ''} style="width:auto;min-height:0"> 배정</label></td><td><label style="margin:0;font-weight:500"><input type="checkbox" data-ap ${map.get(m.id) ? 'checked' : ''} style="width:auto;min-height:0"> 승인자</label></td></tr>`).join('') || '<tr><td class="meta">직원이 없습니다. 먼저 초대하세요.</td></tr>'}</tbody></table>
      <div class="btns"><button class="small main" data-save>저장</button></div>`;
    box.querySelector('[data-save]').addEventListener('click', async () => {
      const list = [...box.querySelectorAll('tr[data-u]')].filter((tr) => tr.querySelector('[data-in]').checked || tr.querySelector('[data-ap]').checked).map((tr) => ({ userId: tr.dataset.u, canApprove: tr.querySelector('[data-ap]').checked }));
      try { await api('PUT', `/api/sites/${sid}/members`, { members: list }); toast('저장했습니다.'); box.innerHTML = ''; } catch (er) { toast(er.message); }
    });
  }));
}

async function adminKinds(ad) {
  S.kinds = await api('GET', '/api/kinds');
  const form = (k = {}) => `<form data-k="${esc(k.id || '')}"><label>양식 이름</label><input name="name" required maxlength="40" value="${esc(k.name || '')}">
    <label>정리 항목 (한 줄에 하나, 최대 15)</label><textarea name="items" style="min-height:120px">${esc((k.items || []).join('\n'))}</textarea>
    <label>꼭 확인할 것 (빠지면 표시, 한 줄에 하나)</label><textarea name="checks" style="min-height:80px">${esc((k.checks || []).join('\n'))}</textarea>
    <label>정리 기준 (자동 정리에 알려 줄 현장 특성)</label><input name="guide" maxlength="300" value="${esc(k.guide || '')}">
    <div class="btns"><button class="main small">${k.id ? '저장' : '추가'}</button></div><p class="hint" data-m></p></form>`;
  ad.innerHTML = `<p class="meta">현장 유형마다 일보 정리 항목이 다릅니다. 고치면 그 뒤에 쓰는 일보부터 적용됩니다.</p>
    ${S.kinds.map((k) => `<details class="card"><summary><b>${esc(k.name)}</b> <span class="meta">${k.items.length}항목</span></summary>${form(k)}</details>`).join('')}
    <details class="card"><summary><b>새 양식</b></summary>${form()}</details>`;
  ad.querySelectorAll('form').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const lines = (n) => f.elements[n].value.split('\n').map((x) => x.trim()).filter(Boolean);
    const b = { name: f.elements.name.value, items: lines('items'), checks: lines('checks'), guide: f.elements.guide.value };
    try { if (f.dataset.k) await api('PATCH', '/api/kinds/' + f.dataset.k, b); else await api('POST', '/api/kinds', b); toast('저장했습니다.'); S.sites = await api('GET', '/api/sites'); adminKinds(ad); } catch (er) { f.querySelector('[data-m]').textContent = er.message; }
  }));
}

async function adminDeadlines(ad) {
  const rows = await api('GET', '/api/deadlines');
  ad.innerHTML = `<details class="card"><summary><b>마감 추가</b></summary><form id="df"><div class="two"><div><label for="dd">마감일</label><input id="dd" type="date" required></div><div><label for="db">사업</label><input id="db" maxlength="40"></div></div><label for="dt">내용</label><input id="dt" required maxlength="200"><label for="do">담당</label><input id="do" maxlength="40"><div class="btns"><button class="main">추가</button></div><p id="dm" class="hint"></p></form></details>
  ${rows.map((d) => `<div class="card dl" data-l="${esc(d.id)}"><div class="dd ${d.status === 'open' && (dday(d.due) ?? 9) <= 1 ? 'hot' : ''}">${d.status === 'open' ? ddLabel(dday(d.due)) : d.status === 'done' ? '처리' : '지남'}</div><div>${esc(d.title)}<div class="meta">${esc(d.due)} · ${esc(d.biz)} ${esc(d.owner_text)}</div>${d.status === 'open' ? '<div class="btns"><button class="small go" data-x="done">처리</button><button class="small" data-x="missed">지남</button></div>' : ''}</div></div>`).join('') || '<p class="empty">마감이 없습니다.</p>'}`;
  $('#df').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', '/api/deadlines', { due: $('#dd').value, biz: $('#db').value, title: $('#dt').value, owner: $('#do').value }); adminDeadlines(ad); } catch (er) { $('#dm').textContent = er.message; } });
  ad.querySelectorAll('button[data-x]').forEach((b) => b.addEventListener('click', async () => { try { await api('PATCH', '/api/deadlines/' + b.closest('[data-l]').dataset.l, { status: b.dataset.x }); adminDeadlines(ad); } catch (er) { toast(er.message); } }));
}

function adminExport(ad) {
  const first = today().slice(0, 8) + '01';
  ad.innerHTML = `<div class="card"><p class="meta">기간과 현장을 골라 일보를 엑셀(CSV)로 받습니다. 현장 양식 항목이 열로 나옵니다.</p>
    <div class="two"><div><label for="xf">시작</label><input id="xf" type="date" value="${first}"></div><div><label for="xt">끝</label><input id="xt" type="date" value="${today()}"></div></div>
    <label for="xs">현장</label><select id="xs"><option value="">전체</option>${S.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>
    <div class="btns"><a id="xa" class="noprint"><button type="button" class="main">엑셀로 받기</button></a></div></div>`;
  const upd = () => { const q = new URLSearchParams({ from: $('#xf').value, to: $('#xt').value }); if ($('#xs').value) q.set('site', $('#xs').value); $('#xa').href = '/api/export/dailies.csv?' + q; };
  ad.querySelectorAll('input,select').forEach((x) => x.addEventListener('change', upd)); upd();
}

async function adminAudit(ad) {
  const rows = await api('GET', '/api/audit');
  ad.innerHTML = `<p class="meta">누가 언제 무엇을 했는지 최근 200건입니다. 지울 수 없습니다.</p><table><tbody>${rows.map((r) => `<tr><td class="meta" style="white-space:nowrap">${esc(new Date(r.at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }))}</td><td>${esc(r.name || '')}</td><td>${esc(ACT[r.action] || r.action)}<div class="meta">${esc(r.detail)}</div></td></tr>`).join('')}</tbody></table>`;
}

// ───────── 내 정보 ─────────
function viewMe() {
  renderNav('me');
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  V.innerHTML = `<h2>내 정보</h2><div class="card"><form id="pf"><label for="pn">이름</label><input id="pn" value="${esc(S.me.name)}" maxlength="40"><div class="btns"><button class="small">저장</button></div></form>
    <p class="meta">${esc(S.me.email)}</p></div>
    ${S.orgs.length > 1 ? `<div class="card"><label for="og">회사 바꾸기</label><select id="og">${S.orgs.map((o) => `<option value="${esc(o.id)}" ${o.id === S.org.orgId ? 'selected' : ''}>${esc(o.name)} · ${ROLE[o.role]}</option>`).join('')}</select></div>` : ''}
    ${standalone ? '' : `<div class="card"><b>휴대폰 홈 화면에 설치</b><p class="meta">아이폰: 사파리 아래 공유 버튼 → "홈 화면에 추가". 안드로이드: 크롬 메뉴(⋮) → "앱 설치" 또는 "홈 화면에 추가". 설치하면 앱처럼 열리고, 연결이 끊겨도 일보를 보관했다가 보냅니다.</p>${deferredInstall ? '<div class="btns"><button id="ins" class="main">지금 설치</button></div>' : ''}</div>`}
    <div class="btns"><button id="lo" class="stop">로그아웃</button></div>`;
  $('#pf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('PATCH', '/api/me', { name: $('#pn').value }); S.me.name = $('#pn').value; toast('저장했습니다.'); } catch (er) { toast(er.message); } });
  $('#og')?.addEventListener('change', async (e) => { await api('POST', '/api/me/org', { orgId: e.target.value }); await loadMe(); location.hash = '#home'; route(); });
  $('#ins')?.addEventListener('click', async () => { deferredInstall.prompt(); deferredInstall = null; });
  $('#lo').addEventListener('click', logout);
}
let deferredInstall = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });

// ───────── 시작 ─────────
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
loadMe().then(() => { route(); flushOutbox(); }).catch((e) => { V.innerHTML = `<p class="warn">${esc(e.message)}</p><div class="btns"><button id="rl">다시 시도</button></div>`; $('#rl').addEventListener('click', () => location.reload()); });
}
