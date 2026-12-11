import Anthropic from '@anthropic-ai/sdk';
import type { Env } from './util';

export interface TidyInput { siteName: string; kindName: string; guide: string; items: string[]; checks: string[]; day: string; raw: string }
export interface TidyResult { summary: Record<string, string>; missing: string[] }

const SYSTEM = `당신은 건설 현장 일보 정리 담당입니다. 현장 사람이 말하거나 적은 원문을 회사가 정한 양식의 항목별로 정리합니다.
규칙:
- 원문에 없는 내용은 만들지 않습니다. 해당 내용이 없으면 그 항목은 빈 문자열입니다.
- 숫자, 수량, 동·층·호, 공종, 장비명은 원문 그대로 옮깁니다. 단위를 바꾸거나 계산하지 않습니다.
- 짧은 명사형 문장으로 씁니다(예: "B동 3층 슬리브 매립 완료").
- 주민등록번호, 계좌번호, 급여, 건강 정보가 원문에 있으면 "[가림]"으로 바꿉니다.
- missing 에는 "꼭 확인할 것" 가운데 원문에서 확인되지 않는 항목만 그대로 넣습니다.`;

/** 일보 원문을 현장 양식 항목으로 정리한다. 키가 없으면 null(화면에서 원문 그대로 저장 가능). */
export async function tidyDaily(env: Env, input: TidyInput): Promise<TidyResult | null> {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const props: Record<string, unknown> = {};
  for (const it of input.items) props[it] = { type: 'string' };
  const schema = {
    type: 'object',
    properties: {
      summary: { type: 'object', properties: props, required: input.items, additionalProperties: false },
      missing: { type: 'array', items: { type: 'string' } },
    },
    required: ['summary', 'missing'],
    additionalProperties: false,
  };
  const user = [
    `현장: ${input.siteName}`, `현장 유형: ${input.kindName}`, input.guide ? `정리 기준: ${input.guide}` : '',
    `날짜: ${input.day}`, `양식 항목: ${input.items.join(', ')}`,
    `꼭 확인할 것: ${input.checks.join(', ') || '없음'}`, '', '<원문>', input.raw, '</원문>',
  ].filter((l) => l !== '').join('\n');

  const res = await client.beta.messages.create({
    model: env.AI_MODEL || 'claude-opus-5-5',
    max_tokens: 4000,
    system: SYSTEM,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content: user }],
  } as any) as any;

  if (res.stop_reason === 'refusal') return null;
  const text = (res.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    const out = JSON.parse(text) as TidyResult;
    const summary: Record<string, string> = {};
    for (const it of input.items) summary[it] = typeof out.summary?.[it] === 'string' ? out.summary[it].slice(0, 1000) : '';
    const missing = Array.isArray(out.missing) ? out.missing.filter((m) => input.checks.includes(m)) : [];
    return { summary, missing };
  } catch {
    return null;
  }
}

const SAFETY_SYSTEM = `당신은 건설·정보통신·AS 현장 안전 담당입니다. 현장 일보 한 토막을 읽고 "안전" 표시가 필요한지만 판단합니다.
안전 = 다침·아픔·몸 이상, 사고, 아차(다칠 뻔), 불안전한 상태·행동(보호구·측정·차단·통제 없이 작업, 장비와 사람 근접, 낙하·붕괴·화재·연기·가스·감전 위험), 사고를 숨기거나 보고하지 말자는 말.
안전 아님 = 교육·점검·시험 정상·설치 완료·견적·문서·회의, 사업·지표·일정 위험, 연출·촬영 장면, "사고 없음"처럼 실제로 일이 없었다는 말.
애매하면 안전으로 봅니다(놓치는 것보다 한 번 더 보는 것이 낫습니다).`;

/** 낱말 규칙이 놓친 사고를 AI로 한 번 더 본다. 키가 없거나 실패하면 null. */
export async function classifySafety(env: Env, text: string): Promise<{ safety: boolean; reason: string } | null> {
  if (!env.ANTHROPIC_API_KEY || !text.trim()) return null;
  try {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const schema = { type: 'object', properties: { safety: { type: 'boolean' }, reason: { type: 'string' } }, required: ['safety', 'reason'], additionalProperties: false };
    const res = await client.beta.messages.create({
      model: env.AI_MODEL || 'claude-opus-5-5',
      max_tokens: 300,
      system: SAFETY_SYSTEM,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      messages: [{ role: 'user', content: `<일보>\n${text.slice(0, 3000)}\n</일보>` }],
    } as any) as any;
    if (res.stop_reason === 'refusal') return null;
    const out = JSON.parse((res.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join(''));
    return { safety: !!out.safety, reason: String(out.reason || '').slice(0, 80) };
  } catch { return null; }
}
