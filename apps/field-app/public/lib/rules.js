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
// 주민번호 앞뒤를 쉼표·빗금·물결·줄바꿈 등으로 나눈 것
const RRN_SPLIT = /(\d{6})\s*[,/~*·\\|\n]\s*([1-8]\d{6})(?!\d)/g;
// 앞에 다른 숫자가 붙어 있어도(인원 3 900101-1234567), x·#·ㅡ·'의'로 나눠도 잡는다
const RRN_DIRECT = /(?<!\d)(\d{6})\s*[-–—ㅡ_xX#.의]\s*([1-8]\d{6})(?!\d)/g;
const PHONE = /^(01[016789]\d{7,8}|0[2-6]\d{7,9}|1[5-9]\d{6}|080\d{7})$/;
const ACCOUNT_WORD = /(계좌|통장|입금|송금|이체|은행|신한|농협|카카오뱅크|케이뱅크|토스뱅크|새마을금고|우체국|수협|KB|IBK|account)/i;
const NOT_PERSON_NO = /(법인\s*(등록)?\s*번호|사업자\s*(등록)?\s*번호|등기\s*(고유)?\s*번호|고유\s*번호|부동산\s*번호|공고\s*번호|계약\s*번호|S\/?N|시리얼|자재\s*코드|관리\s*번호|맨홀)/i;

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
    const near = t.slice(Math.max(0, r.start - 16), r.start);
    if (NOT_PERSON_NO.test(near)) continue;
    if (d.length === 13 && validBirth(d.slice(0, 6)) && /[1-8]/.test(d[6])) { out.push({ label: '주민등록번호로 보이는 숫자', ...r }); continue; }
    if (d.length >= 15 && d.length <= 16 && luhn(d)) { out.push({ label: '카드번호로 보이는 숫자', ...r }); continue; }
    if (d.length >= 10 && d.length <= 16) {
      const before = t.slice(Math.max(0, r.start - 20), r.start);
      if (ACCOUNT_WORD.test(before)) { out.push({ label: '계좌번호로 보이는 숫자', ...r }); continue; }
    }
  }
  let mm;
  while ((mm = RRN_SPLIT.exec(t))) if (validBirth(mm[1])) out.push({ label: '주민등록번호로 보이는 숫자', text: mm[0], start: mm.index, end: mm.index + mm[0].length });
  while ((mm = RRN_DIRECT.exec(t))) if (validBirth(mm[1]) && !NOT_PERSON_NO.test(t.slice(Math.max(0, mm.index - 16), mm.index)) && !out.some((o) => o.start <= mm.index && o.end >= mm.index + mm[0].length)) out.push({ label: '주민등록번호로 보이는 숫자', text: mm[0], start: mm.index, end: mm.index + mm[0].length });
  // 은행 이름이 번호 뒤에 오는 계좌(예: 110-123-456789 신한)
  for (const r of runs) if (r.digits.length >= 10 && r.digits.length <= 16 && ACCOUNT_WORD.test(t.slice(r.end, r.end + 12)) && !PHONE.test(r.digits) && !out.some((o) => o.start === r.start)) out.push({ label: '계좌번호로 보이는 숫자', ...r });
  const words = [
    [/(급여|월급|연봉|임금)[^\d\n]{0,8}[\d,.]+\s*(원|만|천|억)/, '급여 금액'],
    [/(급여|월급|연봉|임금|일당)[^\n]{0,6}[일이삼사오육칠팔구십백천]+\s*만\s*원/, '급여 금액'],
    [/(비밀번호|패스워드|password|passwd|pw)\s*[:：=은는]\s*\S{4,}/i, '비밀번호'],
    [/(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[bp]-[A-Za-z0-9-]{10,})/, '인증 키·토큰'],
    [/(진단명|병명|질병코드|건강검진\s*결과\s*[:：]|처방전|확진\s*(판정|받|됨)|고혈압|당뇨|디스크\s*(수술|진단|환자)|장애\s*등급|정신과|혈압\s*\d{2,3}\s*\/\s*\d{2,3})/, '건강 정보'],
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

/** 일보 글에서 자동 표시: 안전·요청·날씨. 관리자 처리함·대표 하루 한 장·알림에 쓴다.
 *  문장(줄·마침표·쉼표 단위)마다 따로 보고, "없음·무사고" 같은 부정 문장은 표시하지 않는다. */
export const TAG_RULES = {
  안전: /(안전\s*(사고|이슈|문제)|사고(?!\s*(사업장|실험|싶|방식))|다침|다쳤|(?<!등기|등기부)부상|추락|낙하|(?<!차단기)(?<!차단기 )떨어(짐|졌|질\s*뻔)|미끄러|넘어(짐|졌)|활선|감전|충전부|화재(?!\s*(보험|감지기\s*점검|예방\s*교육|감시자))|불\s*(났|남|붙|이\s*붙)|일산화탄소|가스\s*경보|접질|베임|베였|(?<!열)화상(?!\s*(회의|미팅|통화|연결|으로|면접|강의|카메라|캠))|데였|중대\s*재해|산재\s*(발생|사고)|(인파|관객|관람객|군중|대기\s*줄|팬)[^\n]{0,6}(몰려|몰림)|불\s*날\s*뻔|어지럼|두통[^\n]{0,8}(맨홀|밀폐|탱크|피트)|(맨홀|밀폐|탱크|피트)[^\n]{0,10}(두통|어지럼)|(칠|넘어질|떨어질|미끄러질|부딪힐|충돌할|깔릴|맞을|다칠|끼일)\s*뻔|깔림|기울어|떨어트|떨어뜨|(트러스|세트|무대|발판|자재|비계)[^\n]{0,6}고정\s*(안|미|풀)|볼트[^\n]{0,8}(느슨|풀림|빠짐)|고정\s*핀[^\n]{0,4}빠|LPG[^\n]{0,6}실내|지게차[^\n]{0,6}(근접|접촉|부딪)|공상\s*처리|일보에?\s*(는\s*)?안\s*(쓰|적)|은폐|불꽃|불티|스파크|연기\s*(가\s*)?(나|났|자욱|피어|올라)|(탄|타는)\s*냄새|어지럽|어지러|(손|발|손가락)[^\n]{0,3}(베어|베였|찧|끼여|끼었)|머리[^\n]{0,4}맞|(고압|활선|특고압)[^\n]{0,10}근접|(발판|비계|사다리)[^\n]{0,4}고정\s*불량|아웃트리거[^\n]{0,4}(미설치|안)|보고\s*(하지\s*말|안\s*하기)|누출|가스\s*냄새|붕괴|무너|아차(?!\s*(했|싶|하고))|뻔했|끼임|협착|찍힘|병원|119|구급|질식|(인파|관객|관람객|사람|군중)[^\n]{0,6}밀림|밀림\s*사고|밀려\s*넘어|압사|쏠림|과호흡|저체온|리깅[^\n]{0,12}(풀|느슨|빠)|통제선\s*(없|미설치)|턱끈\s*(안|미)|갇힘|갇혔|산소\s*(농도)?\s*\d|밀폐\s*공간\s*(진입|작업|안|내부)|맨홀\s*(진입|작업)|열사병|쓰러|석면(?![^\n]{0,14}(통제|조사|분석|확인|교육))|개구부\s*(덮개\s*)?(없|미|열려|노출|방치|추락)|안전대\s*(미|안|없)|안전모\s*(미|안|없)|안전난간\s*(없|미)|비계\s*(흔들|기울|불량)|작업\s*허가[^\n]{0,6}(없이|미발급)|감시자\s*(없|미배치)|신호수\s*(없|미배치)|(비계|사다리|구조물|건물|트러스|크레인|발판|거푸집|동바리|옹벽)[^\n]{0,6}흔들|균열(?![^\n]{0,6}보수\s*완료)|침하|전도(?!\s*성)|위험(?!\s*성\s*평가|\s*등급|\s*요인\s*없))/,
  요청: /(부족|모자라|모자람|모자름|안\s*옴|안\s*왔|안\s*와|안\s*들어|미입고|미반입|미도착|지연|필요(함|합니다|해요)?|요청|부탁|보내\s*주|못\s*함|RFI|민원)/,
  날씨: /(우천|비\s*(와서|옴|때문|로\s*인해)|강우|폭우|눈\s*(와서|옴|때문)|폭설|강풍|폭염|한파|결빙|안개)/,
};
const NEAR_MISS = /(아차(?!\s*(했|싶|하고))|보고\s*(하지\s*말|안\s*하기)|뻔|은폐|공상\s*처리)/;
const NEG = /(없음|없었|없습니다|없다|없이\s*완료|무사고|무재해|이상\s*없|특이\s*사항\s*없|해당\s*없|아님|0\s*건|해소|해결됨|조치\s*완료)/;
// 숫자·지표·관계가 "떨어지다·무너지다·흔들리다"인 말(사무·광고·투자 글)은 안전이 아니다.
const METRIC = /(재고|이탈|심의|부도|문구|성능|KPI|정확도|신용\s*등급|판매|타임라인|반응|클릭|톤|시안|연기\s*(가|톤)?\s*무너|감정|시나리오|딜|구조가|일정|스케줄|납기|공정률|시세|가격|단가|CTR|ROAS|CPC|순위|시청률|조회수|금리|매출|수익|주가|지표|리스크|평판|분위기|협상|관계|신뢰|지지율|점유율|전환율|예산|사기|컨디션)/i;
const PHYSICAL = /(현장|작업자|인부|근로자|관객|관람객|직원|고객|사람|병원|119|구급|다친|부상자|크레인|비계|사다리|무대|객실|설비|맨홀)/;
const SOFT = /(떨어|추락|무너|흔들|균열|위험|사고|침하|전도)/;
// 연출·세트·방송·보안 사고는 '사고·병원' 글자가 있어도 현장 안전이 아니다.
const STAGED = /(회의[^\n]{0,4}화상|사례\s*공유|연출|세트|장면|협찬|방송\s*사고|송출[^\n]{0,4}사고|보안\s*사고|유출\s*사고|대응\s*훈련|모의\s*훈련)/;
const NOT_SAFETY = /(매뉴얼|체계\s*점검|처벌법|개정|초안|방지\s*(망|난간|앵커|시설)?[^\n]{0,6}(설치|시공|점검)|설치\s*완료|점검\s*완료|연출|세트|장면|협찬|캠페인\s*촬영|방송\s*사고|송출[^\n]{0,4}사고|보안\s*사고|유출\s*사고|훈련|감기|주제|안전\s*교육|위험\s*성\s*평가|TBM\s*(주제|교육)|주의\s*교육|교육\s*실시)/;
export function autoTags(text) {
  const tags = new Set();
  for (const clause of String(text || '').split(/[\n!?;]|\.(?!\d)|,\s|\s+(?:그리고|그런데|하지만|단|다만)\s+/)) {
    const c = clause.trim();
    if (!c) continue;
    const missingGuard = /(덮개|난간|안전대(\s*걸이)?|안전모|안전망|감시자|신호수|작업\s*허가서?|소화기|환기|통제선|차단\s*표시|흙막이|산소\s*측정|가스\s*측정|접지)\s*(가|이|도|는)?\s*(없|미\s*(착용|설치|체결|배치|발급|측정)|안\s*(함|했|씀|하고|됨))/.test(c);
    const neg = NEG.test(c) && !missingGuard && !NEAR_MISS.test(c);
    const hard = /(뻔|은폐|공상|사고|다침|다쳤|부상|병원|119|구급|쓰러|질식|추락했|떨어졌)/.test(c);
    const metricOnly = METRIC.test(c) && !PHYSICAL.test(c) && !/(다침|다쳤|부상|병원|119|구급|쓰러|질식)/.test(c) && SOFT.test(c);
    if ((TAG_RULES.안전.test(c) || missingGuard) && !neg && !metricOnly && !STAGED.test(c) && (!NOT_SAFETY.test(c) || hard)) tags.add('안전');
    const weather = TAG_RULES.날씨.test(c);
    if (weather && !neg) tags.add('날씨');
    if (TAG_RULES.요청.test(c) && !neg && !(weather && /(중단|중지|지연)/.test(c) && !/(요청|부탁|필요|보내)/.test(c))) tags.add('요청');
  }
  return [...tags];
}
