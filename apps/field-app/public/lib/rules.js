// 화면과 서버가 함께 쓰는 규칙(민감 정보 찾기·자동 표시). 바꾸면 양쪽에 같이 적용된다.

const FULL = /[\uFF01-\uFF5E]/g; // 전각 문자 → 반각(길이 같음)
const DASH = /[\u2010-\u2015\u2212]/g; // 여러 가지 줄표 → -
const KO_DIGIT = { 영: '0', 공: '0', 일: '1', 이: '2', 삼: '3', 사: '4', 오: '5', 육: '6', 륙: '6', 칠: '7', 팔: '8', 구: '9' };

/** 숫자 사이의 띄어쓰기·점·하이픈을 없애고 전각 숫자를 바꾼 글(찾기 전용). 원래 위치를 함께 돌려준다. */
function digitRuns(text) {
  const t = String(text || '').replace(FULL, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(DASH, '-');
  const runs = [];
  const re = /\d(?:[\d .\-_·]*\d)?/g;
  let m;
  while ((m = re.exec(t))) runs.push({ digits: m[0].replace(/\D/g, ''), start: m.index, end: m.index + m[0].length, text: m[0] });
  // 한글로 읽은 숫자(구공공일공일…)
  const kre = /[영공일이삼사오육륙칠팔구](?:[\s.\-]*[영공일이삼사오육륙칠팔구]){9,}/g;
  while ((m = kre.exec(t))) runs.push({ digits: m[0].replace(/[\s.\-]/g, '').split('').map((c) => KO_DIGIT[c]).join(''), start: m.index, end: m.index + m[0].length, text: m[0] });
  return { t, runs };
}

function validBirth(d6) {
  const mm = +d6.slice(2, 4), dd = +d6.slice(4, 6);
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
}
function luhn(s) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) { let d = +s[s.length - 1 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return sum % 10 === 0;
}
const PHONE = /^(01[016789]\d{7,8}|0[2-6]\d{7,9}|1[5-9]\d{6}|080\d{7})$/;
const ACCOUNT_WORD = /(계좌|통장|입금|송금|이체|은행|국민|신한|우리|하나|농협|기업|카카오뱅크|케이뱅크|토스뱅크|새마을|우체국|수협|account)/i;

/**
 * 넣으면 안 되는 정보를 찾는다. [{label, text, start, end}] — text는 문제가 된 부분.
 * 전화번호·장비 시리얼·관리번호는 막지 않는다(현장 베타에서 잘못 막힌 것 반영).
 */
export function findSensitiveDetail(...texts) {
  const out = [];
  const full = texts.filter(Boolean).join('\n');
  const { t, runs } = digitRuns(full);
  for (const r of runs) {
    const d = r.digits;
    if (PHONE.test(d)) continue;
    if (d.length === 13 && validBirth(d.slice(0, 6)) && /[1-8]/.test(d[6])) { out.push({ label: '주민등록번호로 보이는 숫자', ...r }); continue; }
    if (d.length >= 15 && d.length <= 16 && luhn(d)) { out.push({ label: '카드번호로 보이는 숫자', ...r }); continue; }
    if (d.length >= 10 && d.length <= 16) {
      const before = t.slice(Math.max(0, r.start - 20), r.start);
      if (ACCOUNT_WORD.test(before)) { out.push({ label: '계좌번호로 보이는 숫자', ...r }); continue; }
    }
  }
  const words = [
    [/(급여|월급|연봉|임금|일당)\s*[:：]?\s*[\d,.]+\s*(원|만|천)/, '급여 금액'],
    [/(진단명|병명|질병코드|건강검진 결과|처방전)/, '건강 정보'],
    [/(운전면허\s*번호|여권\s*번호|외국인\s*등록\s*번호)\s*[:：]?\s*[A-Z0-9]/i, '신분증 번호'],
    [/(내역서\s*원본|일위대가|단가\s*산출서)/, '내역서 원본'],
  ];
  for (const [re, label] of words) {
    const m = re.exec(t);
    if (m) out.push({ label, text: m[0], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export function findSensitive(...texts) {
  return [...new Set(findSensitiveDetail(...texts).map((x) => x.label))];
}

/** 찾은 부분을 ●로 가린 글(화면의 "가리고 저장"). */
export function maskSensitive(text) {
  const hits = findSensitiveDetail(text).sort((a, b) => b.start - a.start);
  let s = String(text || '').replace(FULL, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(DASH, '-');
  for (const h of hits) s = s.slice(0, h.start) + '●'.repeat(Math.min(8, h.end - h.start)) + s.slice(h.end);
  return s;
}

/** 일보 글에서 자동 표시: 안전·요청. 관리자 처리함·대표 하루 한 장·알림에 쓴다. */
export const TAG_RULES = {
  안전: /(안전\s*(사고|이슈|문제)|사고|다침|다쳤|부상|추락|낙하|활선|감전|화재|불꽃|누출|붕괴|무너|아차|끼임|넘어짐|병원|위험|흔들|균열|침하|전도)/,
  요청: /(부족|모자라|모자람|모자름|안\s*옴|안\s*왔|안\s*와|미입고|미반입|미도착|지연|필요함|요청|못\s*함|중단)/,
};
export function autoTags(text) {
  const t = String(text || '');
  return Object.keys(TAG_RULES).filter((k) => TAG_RULES[k].test(t));
}
