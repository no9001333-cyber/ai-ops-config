#!/usr/bin/env python3
"""조직도(AI 에이전트 + 사람) HTML 생성: python3 scripts/make_org_chart.py <출력.html>
원천: agents/registry.json, rules/조직_사람.json. 에이전트 목록이 바뀔 때마다 다시 만듭니다(운영세칙 3)."""
import datetime, html, json, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
E = html.escape
reg = json.loads((ROOT / "agents" / "registry.json").read_text(encoding="utf-8"))["rows"]
ppl = json.loads((ROOT / "rules" / "조직_사람.json").read_text(encoding="utf-8"))["사람"]

def grade(m):
    m = (m or "").lower()
    if m.startswith("opus 높음"): g = "상"
    elif m.startswith("opus"): g = "중"
    elif m.startswith("sonnet"): g = "기본"
    elif m.startswith("haiku"): g = "경량"
    else: g = "미정"
    return g + (" + 최상 교차검토" if "fable" in m else "")

ROLE = {"①": "판별·단계 판정·결정 카드 초안", "②": "1차 출처 조사·신호 대장", "③": "법령·규정 판정, 법령 개정 적용",
        "④": "블라인드 재계산·반대 의견", "⑤": "보고서·출력물", "㉚": "사람 인사 관리·조직 지도·평가(정성)",
        "㉛": "시스템 가동 감시(예약·절차·사용량·병목)",
        "㉝": "민감 자료·비밀 노출·계정·설정 점검(감사)",
        "㉞": "자체 앱·자동 장치 운영·배포·고장 대응",
        "㉟": "신규 용역 2종 사업화·실적·관문"}
FUNC = [("규칙 제정", ["③"]), ("집행", ["①", "②", "⑤", "㉚", "㉞", "㉟"]), ("감사", ["④", "㉛", "㉝"])]
by = {r["번호"]: r for r in reg}

def card(r, small=False):
    name = r["에이전트"] + (f" ({E(r['이름'])})" if r.get("이름") else "")
    live = r["상태"] == "가동 중"
    cls = "card on" if live else "card off"
    role = f"<div class='role'>{E(ROLE.get(r['번호'], ''))}</div>" if not small else ""
    return (f"<div class='{cls}{' sm' if small else ''}'><div class='nm'><b>{r['번호']} {E(name)}</b></div>{role}"
            f"<div class='meta'>능력 {grade(r.get('모델'))} · 자율 {r.get('수준', '-')} · {E(r['상태'])}</div></div>")

plan = [r for r in reg if r["분류"] == "기획 AI"]
ops = [r for r in reg if r["분류"] != "기획 AI"]
groups = []
for r in ops:
    if r["분류"] not in groups: groups.append(r["분류"])
n_live = sum(r["상태"] == "가동 중" for r in reg)
lv = {}
for r in reg: lv[r.get("수준", "-")] = lv.get(r.get("수준", "-"), 0) + 1
today = datetime.date.today().isoformat()

people = "".join(f"<div class='card person{' plan' if not p['상태'].startswith('재직') else ''}'><b>{E(p['자리'])}</b><div class='role'>{E(p['하는 일'])}</div><div class='meta'>{E(p['상태'])}</div></div>" for p in ppl)
funcs = "".join(f"<div class='col'><div class='colh'>{f}</div>{''.join(card(by[n]) for n in ns if n in by)}</div>" for f, ns in FUNC)
extra = [r for r in plan if not any(r['번호'] in ns for _, ns in FUNC)]
if extra:
    funcs += f"<div class='col'><div class='colh'>기타</div>{''.join(card(r) for r in extra)}</div>"
opsh = "".join(f"<div class='grp'><div class='colh'>{E(g)}</div><div class='wrap'>{''.join(card(r, True) for r in ops if r['분류'] == g)}</div></div>" for g in groups)

H = f"""<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>조직도</title><style>
@page{{size:A4 portrait;margin:12mm;}}
@font-face{{font-family:NG;src:url("file:///mnt/project-files/3d/door_stopper/NanumGothic-Regular.ttf");}}
@font-face{{font-family:NG;font-weight:bold;src:url("file:///mnt/project-files/3d/door_stopper/NanumGothic-Bold.ttf");}}
body{{font-family:NG,sans-serif;font-size:10.5pt;color:#111;margin:0;line-height:1.35}}
h1{{font-size:19pt;color:#1d2f45;margin:0}} .sub{{color:#555;font-size:9.5pt;border-bottom:2px solid #1d2f45;padding-bottom:1.5mm;margin-bottom:2.5mm}}
h2{{font-size:12.5pt;color:#1d2f45;border-left:4px solid #1d2f45;padding-left:2mm;margin:3mm 0 1.5mm}}
.row{{display:flex;gap:2mm;flex-wrap:wrap}} .card{{border:1.3px solid #1d2f45;border-radius:2mm;padding:1.4mm 2mm;background:#fff;break-inside:avoid}}
.person{{flex:1 1 40%;background:#f3f6f9}} .person.plan{{border-style:dashed;background:#fff;color:#444}}
.band{{border:1.5px solid #1d2f45;background:#e8eef4;padding:2mm 3mm;margin:2.5mm 0;text-align:center}}
.cols{{display:flex;gap:2mm}} .col{{flex:1;display:flex;flex-direction:column;gap:1.5mm}} .colh{{font-weight:bold;color:#1d2f45;border-bottom:1px solid #9aa;margin-bottom:1mm}}
.on{{background:#fff}} .off{{border-style:dashed;color:#444}} .role{{font-size:9.5pt}} .meta{{font-size:9pt;color:#555}}
.grp{{margin-bottom:2mm;break-inside:avoid}} .wrap{{display:flex;flex-wrap:wrap;gap:1.5mm}} .sm{{flex:0 0 calc(33.3% - 1.5mm);box-sizing:border-box}}
.note{{font-size:9pt;color:#444;margin-top:1mm}} table{{border-collapse:collapse;font-size:10pt}} td,th{{border:1px solid #9aa;padding:0.8mm 2mm}}
</style></head><body>
<h1>조직도 (AI 에이전트 + 사람)</h1>
<div class="sub">기준일 {today} · 원천: 에이전트 목록, 사람 자리 목록 · 에이전트 목록이 바뀔 때마다 다시 만듭니다</div>
<h2>사람 (결정)</h2><div class="row">{people}</div>
<div class="band"><b>기획 AI: 정리·조율</b> — 상관이 아니라 각 에이전트의 결과를 모아 총괄 책임자에게 정리해 올리는 자리<br><span class="note">소통판 관리 · 의견이 갈리면 투표 진행 · 최상위 모델 배정</span></div>
<h2>기획 AI 에이전트 (상하관계 없이 나란히, 기능별로 견제)</h2><div class="cols">{funcs}</div>
<h2>운영 AI 에이전트 (가동 전 대기, 가동 첫날부터 같은 규범 적용)</h2>{opsh}
<h2>요약</h2>
<table><tr><th>에이전트</th><td>{len(reg)}개 (가동 {n_live} · 대기 {len(reg)-n_live})</td><th>자율 수준</th><td>{' · '.join(f'{k} {v}' for k, v in sorted(lv.items()))}</td></tr>
<tr><th>사람 자리</th><td>재직 {sum(p['상태'].startswith('재직') for p in ppl)} · 계획 {sum(not p['상태'].startswith('재직') for p in ppl)}</td><th>표시</th><td>실선=가동·재직, 점선=대기·계획</td></tr></table>
<div class="note">능력 등급: 상(상위 모델·생각 강도 높음) / 중(상위 모델) / 기본(중간 모델) / 경량(소형 모델). 자율 L0 시험 중 · L1 전수 확인 · L2 표본 확인 · L3 위임 · L4 상한. 선과 위치는 보고 순서가 아니라 기능 구분입니다.</div>
</body></html>"""
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "조직도.html"
out.write_text(H, encoding="utf-8")
print(f"조직도: {out} (에이전트 {len(reg)}, 사람 자리 {len(ppl)})")
