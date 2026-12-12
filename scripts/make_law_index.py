#!/usr/bin/env python3
"""rules/법규기준집.json → rules/법규기준집.md 생성. 사람이 md를 직접 고치지 않습니다."""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
d = json.loads((ROOT / "rules" / "법규기준집.json").read_text(encoding="utf-8"))
L = [
    "# 법규 기준집",
    "",
    f"- 조회일: {d['조회일']} · 출처: {d['출처']}",
    "- 이 표는 \"어디를 보면 되는지\"를 알려 주는 색인입니다. 판단 근거로 쓰기 직전에 반드시 원문을 다시 열어 시행일과 조문을 확인합니다(운영규범 3장).",
    "- 시행령·시행규칙·고시는 같은 사이트의 \"3단비교\"로 확인합니다. 해석이 갈리면 [확인 필요]와 물을 전문가를 적습니다.",
    "- 이 파일은 `scripts/make_law_index.py`가 JSON에서 만듭니다. 고칠 때는 JSON을 고칩니다.",
    "",
    "| 분야 | 법령 | 현행 시행일 | 법률 번호 | 소관 | 자주 쓰는 조문 | 주로 쓰는 에이전트 |",
    "|---|---|---|---|---|---|---|",
]
for x in d["laws"]:
    link = f"[{x['법령']}](https://www.law.go.kr/법령/{x['링크명']})"
    L.append(f"| {x['분야']} | {link} | {x['시행']} | {x['번호']} | {x['소관']} | {x['조문']} | {x['에이전트']} |")
L += [
    "",
    "## 개정 확인 방법",
    "1. 매주 월요일 ② 리서치가 위 법령의 현행 시행일·법률 번호를 원문에서 다시 읽어 JSON과 비교합니다.",
    "2. 다르면 JSON을 고치고 `make_law_index.py`로 이 표를 다시 만든 뒤 PR을 올립니다. PR에는 바뀐 조문과 영향받는 에이전트를 적습니다.",
    "3. 시행 예정(공포 후 미시행) 개정은 신호 대장에 시행일과 함께 적고, 시행일 30일 전에 다시 알립니다.",
    "4. 조회일이 35일을 넘으면 `scripts/check_agents.py`가 경고합니다.",
]
(ROOT / "rules" / "법규기준집.md").write_text("\n".join(L) + "\n", encoding="utf-8")
print(f"{len(d['laws'])}개 법령 → rules/법규기준집.md")
