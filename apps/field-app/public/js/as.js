// AS 방문 한 화면: 방문 한 건 = 카드 하나. 장소 고르고, 말하고, 결과 누르고, 서명 받고 "저장하고 다음".
import { attBox } from './field.js';
import { $, esc, api, store, mine, toast, today, addDay, nowHM, uid, writable, sendOrKeep, keptLine, shrinkPhoto, attachMic, V, ordersBox } from './core.js';
import { findSensitiveDetail, maskSensitive, autoTags } from '../lib/rules.js';

const RESULT = [['done', '완료'], ['revisit', '재방문'], ['quote', '견적']];
const NOSIGN = ['부재', '고객 거부', '공용부', '전화로 확인'];

// 일보 상세에서 '고쳐서 다시 올리기'를 누르면 그 날짜로 한 건 저장
function fixDay() { const f = store.get(mine('draft'), {}); return f.day && f.day < today() && f.day >= addDay(today(), -30) ? f.day : today(); }
export async function viewAS(site) {
  api('GET', '/api/board').then((b) => { const r = (b.returned || []); const el = document.getElementById('retBox'); if (r.length && el) el.innerHTML = `<div class="card warn"><b>반려 ${r.length}건 — 눌러서 고쳐 주세요</b>${r.map((x) => `<a class="meta" style="display:block" href="#d-${esc(x.id)}">${esc(x.day.slice(5))} ${esc(x.site)}: ${esc(x.review_note || '')}</a>`).join('')}</div>`; }).catch(() => {});
  const sites = writable();
  store.set(mine('site'), site.id);
  const key = mine('asDraft');
  setTimeout(() => document.getElementById('toToday')?.addEventListener('click', () => { store.set(mine('draft'), {}); viewAS(site); }), 0);
  const d0 = store.get(key, {});
  const st = { result: 'done', noSign: '', arrived: nowHM(), photos: [], signed: false, ...(d0.site === site.id ? d0 : {}) };
  st.photos = [];

  V.innerHTML = `
  ${sites.length > 1 ? `<div class="chips" id="sites">${sites.map((s) => `<button data-s="${esc(s.id)}" aria-pressed="${s.id === site.id}">${esc(s.name)}</button>`).join('')}</div>` : `<p class="sitename">${esc(site.name)}</p>`}
  <div id="attBox" class="att"></div>
  <div id="ordBox"></div>
  <div id="retBox"></div>
  ${fixDay() !== today() ? `<p class="warn">${esc(fixDay())} 일보 보완 중입니다. 저장하면 그날로 들어갑니다. <button type="button" class="link" id="toToday">오늘로</button></p>` : ''}
  <div id="todayBox" class="card today"><span class="meta">오늘 방문 불러오는 중…</span></div>
  <form id="f" class="write">
    <label for="place">어디 (단지·동호수·고객)</label>
    <input id="place" maxlength="80" autocomplete="off" placeholder="예: 푸른마을 101-1203">
    <div class="chips" id="places"></div>
    <div class="row meta"><span>도착 <b id="arr"></b></span><button type="button" class="link" id="arrNow">지금으로</button></div>
    <label for="body">증상·한 일</label>
    <div class="inputrow">
      <textarea id="body" maxlength="2000" placeholder="마이크를 누르고 말하세요. 예: 월패드 화면 안 켜짐, 본체 교체, 정상 작동 확인."></textarea>
      <button type="button" id="mic" class="mic" aria-label="말로 입력" aria-pressed="false"><svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/></svg></button>
    </div>
    <label>결과</label>
    <div class="seg" id="res">${RESULT.map(([k, l]) => `<button type="button" data-r="${k}">${l}</button>`).join('')}</div>
    <div id="revBox" hidden><label for="rev">다시 갈 날</label><input id="rev" type="date" min="${today()}"></div>
    <label for="parts">쓴 부품 (선택)</label><input id="parts" maxlength="200" placeholder="예: 월패드 1, 커넥터 2">
    <div class="chips tagrow"><button type="button" id="safe" class="t-safe" aria-pressed="false" title="다치거나 위험했으면 누르세요. 대표에게 바로 알림이 갑니다.">안전</button><label class="photo-btn"><input type="file" id="pic" accept="image/*" capture="environment" multiple hidden>사진</label></div>
    <div id="thumbs" class="thumbs"></div>
    <label>고객 확인</label>
    <div class="signwrap"><canvas id="sign" width="600" height="220" aria-label="서명 칸"></canvas><button type="button" class="link" id="clr">지우기</button></div>
    <input id="signer" maxlength="30" placeholder="확인한 분 (예: 입주민, 관리소장)">
    <div class="chips" id="ns"><span class="meta">서명 못 받음:</span>${NOSIGN.map((n) => `<button type="button" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>
    <div id="warn" class="warn" hidden></div>
    <button class="main big" id="send">저장하고 다음</button>
    <p id="msg" class="hint" role="status"></p>
  </form>`;

  const place = $('#place'), body = $('#body');
  const safeBtn = $('#safe'); const drawSafe = () => safeBtn.setAttribute('aria-pressed', !!st.safe || autoTags(body.value).includes('안전'));
  safeBtn.addEventListener('click', () => { st.safe = !st.safe; drawSafe(); }); body.addEventListener('input', drawSafe); drawSafe();
  place.value = st.place || ''; body.value = st.body || ''; $('#parts').value = st.parts || ''; $('#signer').value = st.signer || ''; $('#rev').value = st.rev || addDay(today(), 1);
  const save = () => store.set(key, { site: site.id, place: place.value, body: body.value, parts: $('#parts').value, signer: $('#signer').value, result: st.result, rev: $('#rev').value, noSign: st.noSign, arrived: st.arrived });
  const draw = () => {
    $('#arr').textContent = st.arrived;
    V.querySelectorAll('#res [data-r]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.r === st.result));
    $('#revBox').hidden = st.result !== 'revisit';
    V.querySelectorAll('#ns [data-n]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.n === st.noSign));
  };
  draw();
  ordersBox($('#ordBox')); attBox(site);
  ['input', 'change'].forEach((ev) => $('#f').addEventListener(ev, () => { $('#warn').hidden = true; save(); }));
  $('#sites')?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) location.hash = '#write-' + b.dataset.s; });
  $('#arrNow').addEventListener('click', () => { st.arrived = nowHM(); draw(); save(); });
  $('#res').addEventListener('click', (e) => { const b = e.target.closest('[data-r]'); if (b) { st.result = b.dataset.r; draw(); save(); } });
  $('#ns').addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (b) { st.noSign = st.noSign === b.dataset.n ? '' : b.dataset.n; draw(); save(); } });
  attachMic($('#mic'), body, save);

  // 최근 장소 칩
  api('GET', `/api/visits/places?site=${encodeURIComponent(site.id)}`).then((ps) => {
    $('#places').innerHTML = ps.map((p) => `<button type="button" data-p="${esc(p)}">${esc(p)}</button>`).join('');
  }).catch(() => {});
  $('#places').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) { place.value = b.dataset.p; save(); body.focus(); } });

  // 서명 칸(손가락으로)
  const cv = $('#sign'), cx = cv.getContext('2d');
  const clearSign = () => { cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.strokeStyle = '#000'; cx.lineWidth = 4; cx.lineCap = 'round'; st.signed = false; };
  clearSign();
  let drawing = false;
  const pt = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.addEventListener('pointerdown', (e) => { drawing = true; cv.setPointerCapture(e.pointerId); cx.beginPath(); cx.moveTo(...pt(e)); e.preventDefault(); });
  cv.addEventListener('pointermove', (e) => { if (!drawing) return; cx.lineTo(...pt(e)); cx.stroke(); st.signed = true; st.noSign = ''; draw(); });
  ['pointerup', 'pointercancel'].forEach((t) => cv.addEventListener(t, () => (drawing = false)));
  $('#clr').addEventListener('click', clearSign);

  $('#pic').addEventListener('change', async (e) => {
    for (const f of [...e.target.files].slice(0, 6)) { try { const blob = await shrinkPhoto(f); st.photos.push({ blob, url: URL.createObjectURL(blob) }); } catch (er) { toast(er.message); } }
    e.target.value = ''; drawThumbs();
  });
  const drawThumbs = () => { $('#thumbs').innerHTML = st.photos.map((p, i) => `<figure><img src="${p.url}" alt="사진 ${i + 1}"><button type="button" data-x="${i}" aria-label="사진 빼기">×</button></figure>`).join(''); };
  $('#thumbs').addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (b) { st.photos.splice(+b.dataset.x, 1); drawThumbs(); } });

  async function loadToday() {
    const box = $('#todayBox');
    const kept = await keptLine();
    try {
      const rows = await api('GET', `/api/dailies?mine=1&site=${encodeURIComponent(site.id)}&from=${today()}&to=${today()}&limit=1`);
      if (!rows[0]) { box.innerHTML = kept + '<span class="meta">오늘 방문 기록이 아직 없습니다.</span>'; return; }
      const { visits } = await api('GET', `/api/dailies/${rows[0].id}/photos`);
      const n = (r) => visits.filter((v) => v.result === r).length;
      box.innerHTML = kept + `<div class="row"><b>오늘 방문 ${visits.length}건</b><span class="meta">완료 ${n('done')} · 재방문 ${n('revisit')} · 견적 ${n('quote')}</span></div>
        <div class="lines">${visits.slice(-3).map((v) => `<div>${esc(v.arrivedAt)} ${esc(v.place)} · ${esc(RESULT.find((x) => x[0] === v.result)?.[1] || '')}</div>`).join('')}</div>`;
    } catch { box.innerHTML = kept + '<span class="meta">연결이 없어 오늘 기록을 못 불러왔습니다. 저장하면 휴대폰에 보관했다가 보냅니다.</span>'; }
  }
  loadToday();

  const warn = (h) => { const w = $('#warn'); w.innerHTML = h; w.hidden = false; };
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!place.value.trim()) { place.focus(); return warn('어디인지 적어 주세요.'); }
    if (st.result === 'revisit' && !$('#rev').value) return warn('다시 갈 날을 골라 주세요.');
    if (!st.signed && !st.noSign) return warn('고객 서명을 받거나, 못 받은 이유를 눌러 주세요.');
    const hits = findSensitiveDetail(place.value, body.value, $('#parts').value, $('#signer').value);
    if (hits.length) {
      warn(`넣을 수 없는 정보: <b>${hits.map((h) => esc(h.text)).join(', ')}</b><div class="btns"><button type="button" class="small" id="mask">가리고 저장</button></div>`);
      $('#mask').addEventListener('click', () => { body.value = maskSensitive(body.value); place.value = maskSensitive(place.value); $('#send').click(); });
      return;
    }
    const payload = { siteId: site.id, place: place.value.trim(), body: body.value.trim(), result: st.result, revisitDay: st.result === 'revisit' ? $('#rev').value : '',
      parts: $('#parts').value.trim(), signer: $('#signer').value.trim(), noSignReason: st.signed ? '' : st.noSign, sign: st.signed ? cv.toDataURL('image/png') : '', arrivedAt: st.arrived, clientId: uid(), day: fixDay(), tags: (st.safe || autoTags(body.value).includes('안전')) ? ['안전'] : [] }; // 날짜는 누른 순간 기준(자정 넘어 전송돼도 그날로)
    const btn = $('#send'); btn.disabled = true; $('#msg').textContent = '저장하는 중…';
    try {
      const r = await sendOrKeep('visit', payload);
      let phone = r.saved === 'phone';
      for (const p of st.photos) { const x = await sendOrKeep('photo', { siteId: site.id, day: payload.day, caption: payload.place, clientId: uid() }, { blob: p.blob }); phone ||= x.saved === 'phone'; }
      toast(phone ? '연결이 없어 휴대폰에 보관했습니다. 연결되면 저절로 보냅니다.' : `저장했습니다: ${payload.place}`);
      if (payload.day !== today()) store.set(mine('draft'), {}); // 지난 날 보완은 한 건 하고 오늘로 돌아옴
      store.set(key, {}); Object.assign(st, { result: 'done', noSign: '', arrived: nowHM(), photos: [], safe: false }); drawSafe();
      place.value = ''; body.value = ''; $('#parts').value = ''; $('#signer').value = ''; clearSign(); drawThumbs(); draw();
      $('#msg').textContent = ''; window.scrollTo(0, 0); loadToday();
      api('GET', `/api/visits/places?site=${encodeURIComponent(site.id)}`).then((ps) => { $('#places').innerHTML = ps.map((p) => `<button type="button" data-p="${esc(p)}">${esc(p)}</button>`).join(''); }).catch(() => {});
    } catch (er) { warn(esc(er.message)); $('#msg').textContent = ''; }
    finally { btn.disabled = false; }
  });
}
