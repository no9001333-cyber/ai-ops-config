#!/usr/bin/env python3
"""기획 AI 에이전트 지시서 점검: python3 scripts/check_agents.py
- 머리말(name·description·tools·model) 확인
- 필수 칸(역할·입력·출력·금지·검증)과 공통 규칙 참조 확인
- 도구 상한: 외부 발송 도구 금지, 읽기 전용 에이전트는 쓰기 도구 금지
- 금지어 검사(rules/금지어.txt + .local)
실패가 있으면 종료 코드 1."""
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
READ_ONLY = {"plan-legal", "plan-redteam"}
WRITE_TOOLS = {"Write", "Edit", "Bash"}
MODELS = {"opus", "sonnet", "haiku", "inherit"}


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
    files = sorted(p for p in DIR.glob("0[1-9]-*.md"))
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

    if len(files) != 5:
        errors.append(f"기획 AI 지시서는 5개여야 함(현재 {len(files)})")

    reg = json.loads((ROOT / "agents" / "registry.json").read_text(encoding="utf-8"))
    for row in reg["rows"]:
        if row["분류"] == "기획 AI":
            path = ROOT / row.get("지시서", "")
            if not row.get("지시서") or not path.exists():
                errors.append(f"registry {row['번호']}: 지시서 경로 없음/틀림")

    words = load_words()
    scan = list(DIR.glob("*.md")) + list((ROOT / "templates").glob("*.md"))
    for p in scan:
        errors += [f"금지어 {h}" for h in check(p, words)]

    for e in errors:
        print("실패:", e)
    print(f"지시서 {len(files)}개 점검, 실패 {len(errors)}건")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
