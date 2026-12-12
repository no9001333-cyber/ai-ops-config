#!/usr/bin/env python3
"""기획 AI 에이전트 지시서 점검: python3 scripts/check_agents.py
- 머리말(name·description·tools·model) 확인
- 필수 칸(역할·입력·출력·금지·검증)과 공통 규칙 참조 확인
- 도구 상한: 외부 발송 도구 금지, 읽기 전용 에이전트는 쓰기 도구 금지
- 금지어 검사(rules/금지어.txt + .local)
실패가 있으면 종료 코드 1."""
import datetime
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIR = ROOT / "agents" / "planning"
sys.path.insert(0, str(ROOT / "scripts"))
from check_text import load_words, check  # noqa: E402

REQUIRED_SECTIONS = ["## 역할", "## 입력", "## 출력", "## 금지", "## 검증"]
ALLOWED_TOOLS = {"Read", "Grep", "Glob", "Write", "Edit", "Bash", "WebSearch", "WebFetch"}
READ_ONLY = {"plan-legal", "plan-redteam", "plan-security"}
WRITE_TOOLS = {"Write", "Edit", "Bash"}
MODELS = {"opus", "sonnet", "haiku", "fable", "inherit"}


def front_matter(text):
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    if not m:
        return None
    fm = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            fm[k.strip()] = v.strip()
    return fm


def main():
    errors = []
    files = sorted(p for p in DIR.glob("[0-9][0-9]-*.md") if not p.name.startswith("00-"))
    names = set()
    for p in files:
        text = p.read_text(encoding="utf-8")
        fm = front_matter(text)
        if fm is None:
            errors.append(f"{p.name}: 머리말 없음")
            continue
        for key in ("name", "description", "tools", "model"):
            if not fm.get(key):
                errors.append(f"{p.name}: 머리말 '{key}' 없음")
        name = fm.get("name", "")
        if not re.fullmatch(r"[a-z][a-z0-9-]*", name):
            errors.append(f"{p.name}: name은 영문 소문자·하이픈만")
        if name in names:
            errors.append(f"{p.name}: name 중복 {name}")
        names.add(name)
        if fm.get("model") not in MODELS:
            errors.append(f"{p.name}: model 값 확인 {fm.get('model')}")
        tools = {t.strip() for t in fm.get("tools", "").split(",") if t.strip()}
        if tools - ALLOWED_TOOLS:
            errors.append(f"{p.name}: 허용 밖 도구 {sorted(tools - ALLOWED_TOOLS)}")
        if name in READ_ONLY and tools & WRITE_TOOLS:
            errors.append(f"{p.name}: 읽기 전용인데 쓰기 도구 {sorted(tools & WRITE_TOOLS)}")
        for sec in REQUIRED_SECTIONS:
            if sec not in text:
                errors.append(f"{p.name}: 칸 없음 {sec}")
        if "00-공통규칙.md" not in text:
            errors.append(f"{p.name}: 공통 규칙 참조 없음")

    reg = json.loads((ROOT / "agents" / "registry.json").read_text(encoding="utf-8"))
    n_plan = sum(1 for r in reg["rows"] if r["분류"] == "기획 AI")
    if len(files) != n_plan:
        errors.append(f"기획 AI 지시서 수({len(files)})가 registry 기획 AI 수({n_plan})와 다름")
    for r in reg["rows"]:
        if r.get("수준") not in {"L0", "L1", "L2", "L3", "L4"}:
            errors.append(f"registry {r['번호']}: 수준(L0~L4) 없음")
    for row in reg["rows"]:
        if row["분류"] == "기획 AI":
            path = ROOT / row.get("지시서", "")
            if not row.get("지시서") or not path.exists():
                errors.append(f"registry {row['번호']}: 지시서 경로 없음/틀림")

    # 법규 기준집
    lj = json.loads((ROOT / "rules" / "법규기준집.json").read_text(encoding="utf-8"))
    for x in lj["laws"]:
        for key in ("법령", "링크명", "시행", "번호", "소관", "조문"):
            if not x.get(key):
                errors.append(f"법규기준집 {x.get('법령')}: '{key}' 없음")
    age = (datetime.date.today() - datetime.date.fromisoformat(lj["조회일"])).days
    if age > 35:
        print(f"경고: 법규 기준집 조회일이 {age}일 지났습니다. 원문 재확인 필요")
    md = (ROOT / "rules" / "법규기준집.md").read_text(encoding="utf-8")
    for x in lj["laws"]:
        if x["시행"] not in md or x["법령"] not in md:
            errors.append(f"법규기준집.md가 JSON과 다름: {x['법령']} (make_law_index.py 다시 실행)")
    for doc in ("에이전트_운영규범.md", "운영세칙.md"):
        if not (ROOT / "rules" / doc).exists():
            errors.append(f"rules/{doc} 없음")
    common = (DIR / "00-공통규칙.md").read_text(encoding="utf-8")
    for ref in ("에이전트_운영규범.md", "운영세칙.md", "법규기준집.md"):
        if ref not in common:
            errors.append(f"공통 규칙에 {ref} 참조 없음")

    words = load_words()
    scan = list(DIR.glob("*.md")) + list((ROOT / "templates").glob("*.md")) + list((ROOT / "rules").glob("*.md"))
    for p in scan:
        errors += [f"금지어 {h}" for h in check(p, words)]

    for e in errors:
        print("실패:", e)
    print(f"지시서 {len(files)}개 점검, 실패 {len(errors)}건")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
