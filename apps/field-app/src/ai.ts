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
