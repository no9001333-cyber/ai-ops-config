#!/usr/bin/env python3
"""에이전트별 저장 공간 만들기(운영규범 8-3): python3 scripts/make_agent_dirs.py <뿌리 폴더> [--all]
기본은 가동 중인 에이전트만, --all이면 목록 전체. 이미 있는 폴더·파일은 건드리지 않습니다."""
import json, pathlib, sys, unicodedata

ROOT = pathlib.Path(__file__).resolve().parent.parent
reg = json.loads((ROOT / "agents" / "registry.json").read_text(encoding="utf-8"))["rows"]
if len(sys.argv) < 2:
    sys.exit("사용: make_agent_dirs.py <뿌리 폴더> [--all]")
base = pathlib.Path(sys.argv[1])
every = "--all" in sys.argv

README = """# {name} 저장 공간

운영규범 8-3. 이 에이전트만 씁니다. 다른 에이전트는 읽기만 합니다.

- 원데이터/ : 이 에이전트가 뽑아낸 가공 전 자료(원문 발췌, 조회 결과, 계산 입력값). 파일 이름 `YYYY-MM-DD_안건_출처.확장자`. 파일 맨 위에 출처(링크·문서)·조회일·꼬리표. 한 번 저장한 원데이터는 고치지 않고, 바뀌면 새 파일로 저장합니다.
- 작업/ : 계산표·중간 정리 등 작업 파일
- 산출물/ : 넘겨준 결과(보고 초안, 판정표, 교육 자료 등). 회사 보고서 최종본은 reports/에 둡니다.
- 학습노트.md : 배운 것(운영규범 12장)
- 실행기록.md : 실행마다 한 줄(날짜 · 안건 · 원데이터 파일 · 산출물 · 책임 에이전트)

확정 숫자는 장부(장부/)가 기준입니다. 원데이터 숫자를 장부에 옮길 때는 장부 절차를 따르고, 장부에 이 원데이터 파일 경로를 근거로 적습니다.
민감 자료(주민번호·계좌·급여·건강·신분증·내역서 원본)는 여기에도 저장하지 않습니다.
"""
made = 0
for r in reg:
    if not every and r["상태"] != "가동 중":
        continue
    code = f"{int(unicodedata.numeric(r['번호'])):02d}"
    d = base / f"{code}_{r['에이전트'].replace(' ', '').replace('/', '·')}"
    for sub in ("원데이터", "작업", "산출물"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    files = {"README.md": README.format(name=f"{r['번호']} {r['에이전트']}"),
             "학습노트.md": f"# {r['번호']} {r['에이전트']} 학습 노트\n\n날짜 | 배운 것 | 근거 | 꼬리표\n",
             "실행기록.md": f"# {r['번호']} {r['에이전트']} 실행 기록\n\n날짜 | 안건 | 원데이터 파일 | 산출물 | 책임 에이전트\n"}
    for fn, txt in files.items():
        p = d / fn
        if not p.exists():
            p.write_text(txt, encoding="utf-8")
    made += 1
print(f"에이전트 저장 공간 {made}개 확인·생성: {base}")
