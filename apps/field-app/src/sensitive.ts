// 넣으면 안 되는 정보(주민번호·계좌·급여·건강·신분증·내역서 원본)를 찾는다.
// 서버와 화면이 같은 규칙을 쓴다(public/app.js 에 같은 목록이 있음 — 바꿀 때 둘 다).
export const SENSITIVE_RULES: [RegExp, string][] = [
  [/\b\d{6}\s?-\s?[1-8]\d{6}\b/, '주민등록번호로 보이는 숫자'],
  [/(계좌|입금\s*계좌|통장)\s*(번호)?\s*[:：]?\s*\d/, '계좌 정보'],
  [/\b\d{3,6}-\d{2,6}-\d{4,8}\b/, '계좌번호로 보이는 숫자'],
  [/(급여|월급|연봉|임금|일당)\s*[:：]?\s*[\d,.]+\s*(원|만|천)/, '급여 금액'],
  [/(진단명|병명|질병|입원|건강검진|처방)/, '건강 정보'],
  [/(신분증|운전면허\s*번호|여권\s*번호|외국인\s*등록\s*번호)/, '신분증 정보'],
  [/(내역서\s*원본|일위대가|단가\s*산출)/, '내역서 원본'],
];

export function findSensitive(...texts: (string | undefined | null)[]): string[] {
  const t = texts.filter(Boolean).join('\n');
  return SENSITIVE_RULES.filter(([r]) => r.test(t)).map(([, label]) => label);
}
