#!/usr/bin/env python3
"""출력물 금지어 검사: python3 scripts/check_text.py 파일 [파일...]
금지어는 rules/금지어.txt + rules/금지어.local.txt(있으면). 걸리면 종료 코드 1."""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def load_words():
    words = []
    for name in ("금지어.txt", "금지어.local.txt"):
        p = ROOT / "rules" / name
        if p.exists():
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    words.append(line)
    return words


def check(path, words):
    hits = []
    for no, line in enumerate(pathlib.Path(path).read_text(encoding="utf-8").splitlines(), 1):
        for w in words:
            if w.lower() in line.lower():
                hits.append(f"{path}:{no}: '{w}'")
    return hits


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    words = load_words()
    hits = [h for f in argv for h in check(f, words)]
    for h in hits:
        print(h)
    print(f"금지어 {len(hits)}건")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
