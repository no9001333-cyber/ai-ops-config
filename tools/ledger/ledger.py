#!/usr/bin/env python3
"""사업별 자료 장부 (기준판·봉인판·기준 숫자표). 2026-12-11 시작.

  python3 -I 장부/ledger.py 찾기 <사업 이름 또는 부르는 말>   # 그 사업의 기준판·기준 숫자만 출력
  python3 -I 장부/ledger.py 갱신                              # 새 파일을 장부에 올림, 같은 이름의 새 판이면 옛 판 자동 봉인, 숫자 대조, 장부 다시 씀
  python3 -I 장부/ledger.py 봉인 <옛 파일> <새 파일> "<이유>"     # 이름이 다른 새 판으로 바뀔 때 손으로 봉인
  python3 -I 장부/ledger.py 풀기 <봉인 파일>                     # 봉인을 되돌림(원래 자리로)
  python3 -I 장부/ledger.py 점검                               # 숫자 원문 대조 + 봉인 파일 변조 검사 + 미분류 목록 (고치지 않음)
  --시험 : 갱신을 실제로 옮기지 않고 할 일만 출력

원천은 장부/ledger.json 하나. 사업별/*.md 와 _사업목록.md 는 여기서 만들어지므로 손으로 고치지 않습니다.
봉인 = /mnt/project-files/_봉인/<원래 경로> 로 옮기기(지우지 않음) + SHA-256 기록. 이 공유 폴더는 읽기 전용 속성이 먹지 않아
'점검'이 해시로 변조를 잡습니다.
"""
import os, sys, re, json, hashlib, shutil, subprocess, datetime, unicodedata

ROOT = "/mnt/project-files"
HERE = os.path.join(ROOT, "장부")
DB = os.path.join(HERE, "ledger.json")
SEAL = os.path.join(ROOT, "_봉인")
SEAL_LOG = os.path.join(SEAL, "봉인기록.tsv")
OUT = os.path.join(HERE, "사업별")
INDEX = os.path.join(HERE, "_사업목록.md")

# 장부에 올리는 자료(산출물). 코드·그림 원본·작업 데이터는 올리지 않음.
SCAN_DIRS = ["reports", "kan", "kan_villa_room", "emtech_bid", "plans", "brand", "research"]
DOC_EXT = (".pdf", ".pptx", ".docx", ".xlsx", ".md")
SKIP_PARTS = ("/src/", "/_목록/", "/img/", "/gen/", "/__pycache__/", "/_archive", "/scripts/", "/.")
SKIP_FILES = ("README.md",)

def now():
    return (datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9)))).strftime("%Y-%m-%d %H:%M")

def nfc(s):
    return unicodedata.normalize("NFC", s)

def load():
    with open(DB, encoding="utf-8") as f:
        return json.load(f)

def save(db):
    tmp = DB + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(db, f, ensure_ascii=False, indent=1)
    os.replace(tmp, DB)

def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()

def rel(p):
    return nfc(os.path.relpath(os.path.abspath(p), ROOT))

def stem(path):
    """날짜·버전 표시를 뺀 이름 = 같은 문서인지 가리는 열쇠"""
    b = nfc(os.path.splitext(os.path.basename(path))[0])
    b = re.sub(r"[_\-\s]*(20\d\d-?\d\d-?\d\d|v\d+(\.\d+)?|최종|수정본?|개정)$", "", b, flags=re.I)
    b = re.sub(r"[_\-\s]*(20\d\d-?\d\d-?\d\d)$", "", b)
    return b + os.path.splitext(path)[1].lower()

def date_of(path):
    m = re.search(r"(20\d\d)-?(\d\d)-?(\d\d)", os.path.basename(path))
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    t = os.path.getmtime(os.path.join(ROOT, path)) if os.path.exists(os.path.join(ROOT, path)) else 0
    return datetime.datetime.fromtimestamp(t).strftime("%Y-%m-%d")

def scan_files():
    out = []
    for top in SCAN_DIRS:
        for d, ds, fs in os.walk(os.path.join(ROOT, top)):
            ds[:] = [x for x in ds if not x.startswith((".", "_archive")) and x not in ("src", "img", "gen", "__pycache__", "_목록")]
            for f in fs:
                p = rel(os.path.join(d, f))
                if not f.lower().endswith(DOC_EXT) or f in SKIP_FILES or f.startswith(("_", ".")):
                    continue
                if any(s in "/" + p for s in SKIP_PARTS):
                    continue
                if top == "reports" and "/" not in p[len("reports/"):]:
                    continue  # 목록표 자체
                if top == "research" and not f.endswith(".md"):
                    continue
                out.append(p)
    return sorted(out)

def classify(db, path):
    for rule in db["분류규칙"]:
        if any(path.startswith(x) for x in rule.get("폴더", [])) or any(k in os.path.basename(path) for k in rule.get("키워드", [])):
            if any(k in os.path.basename(path) for k in rule.get("제외키워드", [])):
                continue
            return rule["사업"]
    return None

def all_listed(db):
    s = {}
    for key, biz in db["사업"].items():
        for d in biz["기준판"]:
            s[d["파일"]] = key
    return s

def text_of(path, cache={}):
    full = os.path.join(ROOT, path)
    if path in cache:
        return cache[path]
    t = ""
    try:
        if path.endswith(".pdf"):
            t = subprocess.run(["pdftotext", "-layout", full, "-"], capture_output=True, text=True, timeout=120).stdout
        elif path.endswith(".xlsx"):
            import openpyxl
            wb = openpyxl.load_workbook(full, data_only=True, read_only=True)
            t = "\n".join(" ".join("" if c is None else str(c) for c in r) for ws in wb for r in ws.iter_rows(values_only=True))
        else:
            t = open(full, encoding="utf-8", errors="ignore").read()
    except Exception as e:
        t = ""
    t = nfc(t)
    cache[path] = t
    return t

def check_numbers(db, quiet=False):
    bad = []
    for key, biz in db["사업"].items():
        for n in biz.get("기준숫자", []):
            src = n["출처"]
            if not os.path.exists(os.path.join(ROOT, src)):
                n["대조"] = f"출처 없음 {now()[:10]}"
                bad.append((biz["이름"], n["항목"], "출처 파일 없음(봉인됐거나 옮겨짐)"))
                continue
            t = re.sub(r"\s+", "", text_of(src))
            miss = [w for w in n["찾을글자"] if re.sub(r"\s+", "", w) not in t]
            if miss:
                n["대조"] = f"불일치 {now()[:10]}: {', '.join(miss)}"
                bad.append((biz["이름"], n["항목"], "원문에 없음: " + ", ".join(miss)))
            else:
                n["대조"] = f"원문 일치 {now()[:10]}"
    return bad

def log_seal(row):
    new = not os.path.exists(SEAL_LOG)
    with open(SEAL_LOG, "a", encoding="utf-8") as f:
        if new:
            f.write("봉인일시\t원래 경로\t봉인 경로\t대체한 새 판\t이유\tSHA-256\n")
        f.write("\t".join(row) + "\n")

def do_seal(db, old, new, reason, dry=False, key=None):
    old = rel(os.path.join(ROOT, old)) if not old.startswith(ROOT) else rel(old)
    src = os.path.join(ROOT, old)
    if not os.path.isfile(src):
        print("없음:", old); return False
    dst_rel = nfc(os.path.join("_봉인", old))
    dst = os.path.join(ROOT, dst_rel)
    if dry:
        print(f"[시험] 봉인 {old} → {dst_rel}  (새 판 {new})"); return True
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.exists(dst):
        base, ext = os.path.splitext(dst)
        dst = f"{base}_{datetime.datetime.now().strftime('%H%M%S')}{ext}"; dst_rel = rel(dst)
    h = sha(src)
    shutil.move(src, dst)
    try: os.chmod(dst, 0o444)
    except OSError: pass
    log_seal([now(), old, dst_rel, new or "", reason, h])
    key = key or all_listed(db).get(old) or classify(db, old) or "미분류"
    biz = db["사업"].get(key)
    if biz:
        topic = None
        for d in list(biz["기준판"]):
            if d["파일"] == old:
                topic = d["주제"]; biz["기준판"].remove(d)
        biz["봉인"].append({"파일": dst_rel, "원래": old, "대체": new or "", "날짜": now(), "이유": reason, "주제": topic or stem(old), "sha256": h})
        if new and not any(d["파일"] == new for d in biz["기준판"]):
            biz["기준판"].append({"주제": topic or stem(new), "파일": new, "날짜": date_of(new), "설명": ""})
    print(f"봉인: {old} → {dst_rel}")
    return True

def do_unseal(db, sealed):
    sealed = rel(os.path.join(ROOT, sealed)) if not sealed.startswith(ROOT) else rel(sealed)
    for key, biz in db["사업"].items():
        for s in list(biz["봉인"]):
            if s["파일"] == sealed:
                dst = os.path.join(ROOT, s["원래"])
                if os.path.exists(dst):
                    print("원래 자리에 같은 이름 파일이 있어 멈춤:", s["원래"]); return
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                try: os.chmod(os.path.join(ROOT, sealed), 0o644)
                except OSError: pass
                shutil.move(os.path.join(ROOT, sealed), dst)
                biz["봉인"].remove(s)
                biz["기준판"].append({"주제": s["주제"], "파일": s["원래"], "날짜": date_of(s["원래"]), "설명": "봉인 해제"})
                log_seal([now(), sealed, s["원래"], "", "봉인 해제(되돌림)", ""])
                print("봉인 해제:", s["원래"]); return
    print("장부에 없는 봉인 파일:", sealed)

def update(db, dry=False):
    listed = all_listed(db)
    files = scan_files()
    added, sealed, unknown = [], [], []
    for p in files:
        if p in listed:
            continue
        key = classify(db, p)
        if not key:
            unknown.append(p); continue
        biz = db["사업"][key]
        st = stem(p)
        same = [d for d in biz["기준판"] if stem(d["파일"]) == st and d["파일"] != p]
        newer_than_all = all(date_of(p) > date_of(d["파일"]) for d in same)
        if same and newer_than_all and not biz.get("자동봉인안함"):
            for d in same:
                if do_seal(db, d["파일"], p, "같은 문서의 새 판이 나옴(자동)", dry):
                    sealed.append(d["파일"])
            if not dry and not any(d["파일"] == p for d in biz["기준판"]):
                biz["기준판"].append({"주제": same[0]["주제"], "파일": p, "날짜": date_of(p), "설명": same[0].get("설명", "")})
        elif not dry:
            biz["기준판"].append({"주제": nfc(os.path.splitext(os.path.basename(p))[0]), "파일": p, "날짜": date_of(p), "설명": ""})
        added.append((key, p))
    # 장부에 있는데 파일이 사라진 것
    gone = [(k, f) for f, k in listed.items() if not os.path.exists(os.path.join(ROOT, f))]
    db["미분류"] = unknown
    db["사라짐"] = [f for _, f in gone]
    return added, sealed, unknown, gone

def check_seals(db):
    bad = []
    for biz in db["사업"].values():
        for s in biz["봉인"]:
            p = os.path.join(ROOT, s["파일"])
            if not os.path.exists(p):
                bad.append(("없어짐", s["파일"]))
            elif s.get("sha256") and sha(p) != s["sha256"]:
                bad.append(("내용 바뀜", s["파일"]))
    return bad

def render(db):
    os.makedirs(OUT, exist_ok=True)
    idx = ["# 사업별 자료 장부 — 목록", "",
           f"갱신 {now()} · 원천 `장부/ledger.json` · 이 파일과 `사업별/*.md`는 `python3 -I 장부/ledger.py 갱신`이 다시 만듭니다(손으로 고치지 않음).", "",
           "규칙: 사업마다 장부 한 장. **기준판만 씁니다.** 새 판이 나오면 옛 판은 `_봉인/`(원래 경로 그대로)으로 옮기고, 기준 숫자는 새 판 원문과 대조합니다. 지우지 않으므로 `풀기`로 되돌릴 수 있습니다.", "",
           "| 사업 | 부르는 말 | 기준판 | 봉인 | 기준 숫자(원문 일치/전체) | 장부 |", "|---|---|---|---|---|---|"]
    for key, b in db["사업"].items():
        nums = b.get("기준숫자", [])
        ok = sum(1 for n in nums if str(n.get("대조", "")).startswith("원문 일치"))
        idx.append(f"| {b['이름']} | {', '.join(b['부르는말'][:4])} | {len(b['기준판'])} | {len(b['봉인'])} | {ok}/{len(nums)} | [열기](사업별/{key}.md) |")
        md = [f"# {b['이름']} — 자료 장부", "", f"갱신 {now()} · 부르는 말: {', '.join(b['부르는말'])}", ""]
        if b.get("한줄"):
            md += [b["한줄"], ""]
        if nums:
            md += ["## 1. 기준 숫자 (이 표의 숫자만 씁니다)", "", "| 항목 | 값 | 출처(기준판) | 원문 대조 |", "|---|---|---|---|"]
            for n in nums:
                md.append(f"| {n['항목']} | {n['값']} | {n['출처']} | {n.get('대조', '')} |")
            md.append("")
        if b.get("쓰지말것"):
            md += ["## 2. 쓰지 말 것 (폐기·정정된 숫자)", "", "| 값 | 이유 |", "|---|---|"]
            for n in b["쓰지말것"]:
                md.append(f"| {n['값']} | {n['이유']} |")
            md.append("")
        md += ["## 3. 기준판 (현재 쓰는 자료)", "", "| 주제 | 날짜 | 파일 | 설명 |", "|---|---|---|---|"]
        for d in sorted(b["기준판"], key=lambda d: (d.get("묶음", "~"), d["날짜"]), reverse=False):
            md.append(f"| {d['주제']} | {d['날짜']} | {d['파일']} | {d.get('설명', '')} |")
        md.append("")
        if b.get("관련폴더"):
            md += ["관련 폴더(작업 파일·원본): " + " · ".join(f"`{x}`" for x in b["관련폴더"]), ""]
        md += ["## 4. 봉인된 옛 판 (읽기만, 숫자 인용 금지)", ""]
        if b["봉인"]:
            md += ["| 봉인일 | 봉인 파일 | 대체한 새 판 | 바뀐 이유 |", "|---|---|---|---|"]
            for s in b["봉인"]:
                md.append(f"| {s['날짜'][:10]} | {s['파일']} | {s.get('대체', '')} | {s['이유']} |")
        else:
            md.append("없음")
        md.append("")
        if b.get("메모"):
            md += ["## 5. 메모", ""] + [f"- {m}" for m in b["메모"]] + [""]
        with open(os.path.join(OUT, key + ".md"), "w", encoding="utf-8") as f:
            f.write("\n".join(md))
    if db.get("미분류"):
        idx += ["", "## 어느 사업인지 못 가른 파일 (분류 규칙 추가 필요)", ""] + [f"- {x}" for x in db["미분류"]]
    if db.get("사라짐"):
        idx += ["", "## 장부에 있는데 사라진 파일 (확인 필요)", ""] + [f"- {x}" for x in db["사라짐"]]
    with open(INDEX, "w", encoding="utf-8") as f:
        f.write("\n".join(idx) + "\n")

def find(db, q):
    q = q.strip().lower()
    hits = [(k, b) for k, b in db["사업"].items() if q == k or any(q in a.lower() or a.lower() in q for a in b["부르는말"] + [b["이름"]])]
    if not hits:
        print("못 찾음. 사업 목록:", ", ".join(b["이름"] for b in db["사업"].values())); return
    for k, b in hits:
        print(open(os.path.join(OUT, k + ".md"), encoding="utf-8").read())

def main():
    a = sys.argv[1:]
    dry = "--시험" in a
    a = [x for x in a if x != "--시험"]
    if not a:
        print(__doc__); return 0
    db = load()
    cmd = a[0]
    if cmd == "찾기":
        find(db, " ".join(a[1:])); return 0
    if cmd == "봉인":
        if len(a) < 4: print("사용: 봉인 <옛 파일> <새 파일> \"<이유>\""); return 1
        do_seal(db, a[1], rel(os.path.join(ROOT, a[2])), a[3], dry)
    elif cmd == "풀기":
        do_unseal(db, a[1])
    elif cmd == "갱신":
        added, sealed, unknown, gone = update(db, dry)
        print(f"새로 올림 {len(added)} · 자동 봉인 {len(sealed)} · 미분류 {len(unknown)} · 사라짐 {len(gone)}")
        for k, p in added: print("  +", k, p)
        for p in sealed: print("  봉인", p)
        for p in unknown: print("  ?", p)
    elif cmd != "점검":
        print(__doc__); return 1
    if dry:
        return 0
    bad = check_numbers(db)
    seals = check_seals(db)
    if cmd != "점검":
        save(db); render(db)
    else:
        save(db); render(db)
    for b in bad: print("숫자 불일치:", *b)
    for b in seals: print("봉인 이상:", *b)
    print(f"숫자 대조 불일치 {len(bad)} · 봉인 이상 {len(seals)}")
    return 1 if (bad or seals) else 0

if __name__ == "__main__":
    sys.exit(main())
