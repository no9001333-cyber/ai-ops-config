// 현장 한 화면: 현장·날짜는 저절로, 말하고(또는 적고) 사진 찍고 "올리기" 한 번. 더 할 말이 생기면 같은 화면에서 또 올리면 오늘 일보에 이어 붙는다.
import { $, esc, api, S, store, mine, toast, today, addDay, uid, writable, sendOrKeep, keptLine, shrinkPhoto, attachMic, V, STATE, ordersBox } from './core.js';
import { findSensitiveDetail, maskSensitive, autoTags } from '../lib/rules.js';

export async function viewField(site) {
  const sites = writable();
  const draftKey = mine('draft');
  const draft = store.get(draftKey, {});
  let day = draft.site === site.id && draft.day ? draft.day : today();
  let tags = new Set(draft.site === site.id ? draft.tags || [] : []);
  let photos = []; // {blob, url}
  // 오전 일보 세 가지: 어제 계획대로 됐는지 · 오늘 진행(날씨·돌발) · 오늘 어디서 무엇을(글)
  let yplan = draft.site === site.id ? draft.yplan || '' : '';
  let prog = draft.site === site.id ? draft.prog || '' : '';
  store.set(mine('site'), site.id);

  V.innerHTML = `
  ${sites.length > 1 ? `<div class="chips" id="sites">${sites.map((s) => `<button data-s="${esc(s.id)}" aria-pressed="${s.id === site.id}">${esc(s.name)}</button>`).join('')}</div>` : `<p class="sitename">${esc(site.name)}</p>`}
  <div id="attBox" class="att"></div>
  <div id="ordBox"></div>
  <div id="retBox"></div>
  <div id="todayBox" class="card today"><span class="meta">오늘 일보 불러오는 중…</span></div>
  <form id="f" class="write">
    <div class="dayline"><span id="dayTxt"></span> <button type="button" class="link" id="dayBtn">날짜 바꾸기</button><input type="date" id="day" hidden max="${today()}" min="${addDay(today(), -30)}"></div>
    <p class="hint due">오전 9시까지 한 번에: 어제 계획 · 오늘 진행 · 오늘 어디서 무엇을</p>
    <div id="ybox" class="qrow" hidden><span class="ql">어제 계획</span><span class="chips" id="yplan"><button type="button" data-v="계획대로">계획대로</button><button type="button" data-v="일부만">일부만</button><button type="button" data-v="못 함">못 함</button></span><div class="meta" id="yline"></div></div>
    <div class="qrow"><span class="ql">오늘 진행</span><span class="chips" id="prog"><button type="button" data-v="정상">정상</button><button type="button" data-v="날씨로 지연">날씨로 지연</button><button type="button" data-v="돌발·중지">돌발·중지</button></span></div>
    <div class="qrow"><span class="ql">오늘 인원</span><input id="ppl" type="number" inputmode="numeric" min="1" max="500" placeholder="명" style="width:90px;min-height:40px;font-size:16px"> <span class="meta">우리 반·우리 팀 오늘 나온 사람 수</span></div>
    <div class="inputrow">
      <textarea id="raw" maxlength="4000" aria-label="오늘 어디서 무엇을" placeholder="오늘 어디서 무엇을 하는지 마이크를 누르고 말하세요.&#10;예: 101동 3층 입선, 통신 3명 전기 4명, 필요: UTP 2박스."></textarea>
      <button type="button" id="mic" class="mic" aria-label="말로 입력" aria-pressed="false"><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg></button>
    </div>
    <div class="row meta"><span id="cnt">0 / 4000</span><button type="button" class="link" id="yday">어제 것 불러오기</button></div>
    <p class="hint guide">${esc(site.kindName)}: ${esc(site.checks.length ? site.checks.join(' · ') : site.items.slice(0, 5).join(' · '))}</p>
    <div class="chips tagrow"><button type="button" data-t="안전" class="t-safe">안전</button><button type="button" data-t="요청" class="t-req">요청·부족</button>
      <label class="photo-btn"><input type="file" id="pic" accept="image/*" capture="environment" multiple hidden>사진</label></div>
    <div id="thumbs" class="thumbs"></div>
    <div id="warn" class="warn" hidden></div>
    <button class="main big" id="send">올리기</button>
    <p id="st" class="hint" role="status"></p>
  </form>`;

  ordersBox($('#ordBox'));
  attBox(site);
  // 반려된 일보는 첫 화면 맨 위에(알림을 안 켜도 보이게)
  api('GET', '/api/board').then((b) => { const r = (b.returned || []); if (r.length) $('#retBox').innerHTML = `<div class="card warn"><b>반려 ${r.length}건 — 눌러서 고쳐 주세요</b>${r.map((x) => `<a class="meta" style="display:block" href="#d-${esc(x.id)}">${esc(x.day.slice(5))} ${esc(x.site)}: ${esc(x.review_note || '')}</a>`).join('')}</div>`; }).catch(() => {});
  const raw = $('#raw'), cnt = $('#cnt');
  raw.value = draft.site === site.id ? draft.raw || '' : '';
  const save = () => store.set(draftKey, { site: site.id, day, raw: raw.value, tags: [...tags], yplan, prog });
  const drawQ = () => {
    V.querySelectorAll('#yplan [data-v]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === yplan));
    V.querySelectorAll('#prog [data-v]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === prog));
  };
  $('#yplan').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; yplan = yplan === b.dataset.v ? '' : b.dataset.v; drawQ(); save(); });
  $('#prog').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; prog = prog === b.dataset.v ? '' : b.dataset.v; drawQ(); save(); });
  drawQ();
  // 어제 일보가 있으면 마지막 줄을 보여 주고 계획대로 됐는지 한 번 누르게
  const loadYday = () => api('GET', `/api/dailies?mine=1&site=${encodeURIComponent(site.id)}&to=${addDay(day, -1)}&limit=1`).then((r) => {
    const d = r[0]; if (!d) { $('#ybox').hidden = true; return; }
    const last = d.raw.split('\n').filter((l) => l && !/^(\[\d{2}:\d{2}\]\s*)?(어제 계획|오늘 진행):/.test(l)).pop() || '';
    $('#yline').textContent = `${d.day.slice(5)}: ${last.replace(/^\[\d{2}:\d{2}\]\s*/, '').slice(0, 60)}`; $('#ybox').hidden = false;
  }).catch(() => {});
  loadYday();
  const drawTags = () => {
    const auto = autoTags(raw.value);
    V.querySelectorAll('.tagrow [data-t]').forEach((b) => { const on = tags.has(b.dataset.t) || auto.includes(b.dataset.t); b.setAttribute('aria-pressed', on); b.title = auto.includes(b.dataset.t) && !tags.has(b.dataset.t) ? '내용을 보고 자동으로 붙었습니다' : ''; });
  };
  const onInput = () => { cnt.textContent = `${raw.value.length} / 4000`; $('#warn').hidden = true; drawTags(); save(); };
  const drawDay = () => { $('#dayTxt').textContent = day === today() ? `오늘 ${day}` : `${day} (지난 날짜)`; $('#day').value = day; };
  drawDay(); onInput();

  $('#sites')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) location.hash = '#write-' + b.dataset.s; });
  $('#dayBtn').addEventListener('click', () => { const d = $('#day'); d.hidden = !d.hidden; if (!d.hidden) d.showPicker?.(); });
  $('#day').addEventListener('change', (e) => { if (e.target.value) { day = e.target.value; drawDay(); save(); loadToday(); loadYday(); } });
  raw.addEventListener('input', onInput);
  attachMic($('#mic'), raw, onInput);
  V.querySelector('.tagrow').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (!b) return; tags.has(b.dataset.t) ? tags.delete(b.dataset.t) : tags.add(b.dataset.t); drawTags(); save(); });

  // 사진: 고르는 즉시 줄여 둔다
  $('#pic').addEventListener('change', async (e) => {
    for (const f of [...e.target.files].slice(0, 10)) {
      try { const blob = await shrinkPhoto(f); photos.push({ blob, url: URL.createObjectURL(blob) }); } catch (er) { toast(er.message); }
    }
    e.target.value = ''; drawThumbs();
  });
  const drawThumbs = () => {
    $('#thumbs').innerHTML = photos.map((p, i) => `<figure><img src="${p.url}" alt="사진 ${i + 1}"><button type="button" data-x="${i}" aria-label="사진 빼기">×</button></figure>`).join('');
  };
  $('#thumbs').addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (b) { URL.revokeObjectURL(photos[+b.dataset.x].url); photos.splice(+b.dataset.x, 1); drawThumbs(); } });

  // 어제 것 불러오기: 어제 내 일보를 시각 표시 없이 넣고 고치게
  $('#yday').addEventListener('click', async () => {
    try {
      const rows = await api('GET', `/api/dailies?mine=1&site=${encodeURIComponent(site.id)}&to=${addDay(day, -1)}&limit=1`);
      if (!rows.length) return toast('불러올 지난 일보가 없습니다.');
      const t = rows[0].raw.split('\n').map((l) => l.replace(/^\[\d{2}:\d{2}\]\s*/, '')).join('\n');
      raw.value = (raw.value ? raw.value + '\n' : '') + t; onInput(); raw.focus();
      toast(`${rows[0].day} 일보를 넣었습니다. 바뀐 곳만 고치세요.`);
    } catch (er) { toast(er.message); }
  });

  // 오늘 이미 올린 것: 한 화면에서 확인(따로 들어가 볼 필요 없음)
  async function loadToday() {
    const box = $('#todayBox');
    // 휴대폰에 보관된 글이 있으면 한 줄로 늘 보이게(다시 들어가 확인하지 않아도 되게)
    const kept = await keptLine();
    try {
      const rows = await api('GET', `/api/dailies?mine=1&site=${encodeURIComponent(site.id)}&from=${day}&to=${day}&limit=5`);
      const d = rows[0];
      if (!d) { box.innerHTML = kept + `<span class="meta">${day === today() ? '오늘' : day} 아직 올린 것이 없습니다.</span>`; return; }
      const lines = d.raw.split('\n');
      box.innerHTML = kept + `<div class="row"><b>${day === today() ? '오늘' : day} 올린 것 ${lines.length}번</b><span class="tag ${d.state}">${STATE[d.state]}</span></div>
        ${d.state === 'returned' ? `<p class="warn">반려: ${esc(d.reviewNote)} — 아래에 고칠 내용을 말하고 올리면 다시 확인 요청됩니다.</p>` : ''}
        <div class="lines">${lines.slice(-3).map((l) => `<div>${esc(l)}</div>`).join('')}${lines.length > 3 ? `<a href="#d-${esc(d.id)}" class="meta">전체 보기</a>` : ''}</div>
        ${d.tags.length ? `<div>${d.tags.map((t) => `<span class="tag ${t === '안전' ? 'hot' : 'pending'}">${esc(t)}</span>`).join('')}</div>` : ''}`;
      api('GET', `/api/dailies/${d.id}`).then((x) => { const f = (x.feedback || []).slice(-2); if (f.length) box.insertAdjacentHTML('beforeend', f.map((y) => `<div class="fb"><b>${esc(y.by || '')}</b> ${esc(y.text)}</div>`).join('')); }).catch(() => {});
    } catch { box.innerHTML = kept + '<span class="meta">연결이 없어 오늘 올린 것을 못 불러왔습니다. 써서 올리면 휴대폰에 보관했다가 보냅니다.</span>'; }
  }
  loadToday();

  const showWarn = (html) => { const w = $('#warn'); w.innerHTML = html; w.hidden = false; };
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const typed = raw.value.trim();
    const text = [yplan ? `어제 계획: ${yplan}` : '', prog ? `오늘 진행: ${prog}` : '', typed].filter(Boolean).join('\n');
    if (!text && !photos.length) { raw.focus(); return toast('말하거나 적거나 사진을 넣어 주세요.'); }
    const sendTags = new Set(tags); if ((yplan && yplan !== '계획대로') || (prog && prog !== '정상')) sendTags.add('지연');
    const hits = findSensitiveDetail(typed);
    if (hits.length) {
      showWarn(`넣을 수 없는 정보가 있습니다: <b>${hits.map((h) => esc(h.text)).join(', ')}</b> (${esc([...new Set(hits.map((h) => h.label))].join(', '))})
        <div class="btns"><button type="button" id="mask" class="small">그 부분 가리고 올리기</button></div>`);
      $('#mask').addEventListener('click', () => { raw.value = maskSensitive(raw.value); onInput(); $('#send').click(); });
      return;
    }
    const btn = $('#send'); btn.disabled = true; $('#st').textContent = '올리는 중…';
    try {
      let phone = 0, server = 0;
      if (text) {
        const r = await sendOrKeep('daily', { siteId: site.id, day, raw: text, tags: [...sendTags], people: Math.min(500, Math.max(0, parseInt($('#ppl')?.value, 10) || 0)) || undefined, clientId: uid() });
        r.saved === 'phone' ? phone++ : server++;
      }
      for (const p of photos) {
        const r = await sendOrKeep('photo', { siteId: site.id, day, clientId: uid() }, { blob: p.blob });
        r.saved === 'phone' ? phone++ : server++;
        URL.revokeObjectURL(p.url);
      }
      photos = []; drawThumbs(); raw.value = ''; tags.clear(); yplan = ''; prog = ''; drawQ(); onInput(); store.set(draftKey, {});
      if (day !== today()) { day = today(); drawDay(); loadToday(); } // 지난 날 보완 뒤에는 오늘로 돌아옴
      $('#st').textContent = '';
      toast(phone ? '연결이 없어 휴대폰에 보관했습니다. 연결되면 저절로 보냅니다.' : '올렸습니다. 더 할 말이 있으면 또 올리면 이어 붙습니다.');
      loadToday();
    } catch (er) { showWarn(esc(er.message)); $('#st').textContent = ''; }
    finally { btn.disabled = false; }
  });
}

// 출근 체크(한 번 누름). 1인 현장이면 올린 일보가 그대로 현장 일보로 확정돼 위로 올라간다고 알려 줌
const hm = (iso) => iso ? new Date(new Date(iso).getTime() + 9 * 36e5).toISOString().slice(11, 16) : '';
export async function attBox(site) {
  const el = $('#attBox');
  if (!el) return;
  let a;
  try { a = await api('GET', `/api/attend?siteId=${encodeURIComponent(site.id)}`); } catch { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="card slim attrow">${a.in
    ? `<span><b>출근 ${hm(a.in)}</b>${a.out ? ` · 퇴근 ${hm(a.out)}` : ''}${a.src && a.src !== 'app' ? ' <span class="meta">(출입문)</span>' : ''}</span>${a.out ? '' : '<button class="small" id="attOut">퇴근</button>'}`
    : '<span class="meta">아직 출근 전</span><button class="main" id="attIn">출근 체크</button>'}</div>
    ${a.solo ? '<p class="hint">혼자 맡은 현장입니다. 올린 일보가 그대로 현장 일보로 확정돼 위로 올라갑니다.</p>' : ''}`;
  const go = async (action) => { try { await api('POST', '/api/attend', { siteId: site.id, action }); attBox(site); } catch (e) { toast(e.message); } };
  $('#attIn')?.addEventListener('click', () => go('in'));
  $('#attOut')?.addEventListener('click', () => go('out'));
}
