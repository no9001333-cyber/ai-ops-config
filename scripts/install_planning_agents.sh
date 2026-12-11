#!/usr/bin/env bash
# 기획 AI 에이전트를 Claude Code 에이전트 폴더로 복사합니다.
# 사용: scripts/install_planning_agents.sh [대상 폴더, 기본 ~/.claude/agents]
# 지시서 본문이 agents/planning/00-공통규칙.md 를 읽으므로, 이 저장소 폴더에서 실행해야 합니다.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-$HOME/.claude/agents}"
python3 "$ROOT/scripts/check_agents.py"
mkdir -p "$DEST"
for f in "$ROOT"/agents/planning/0[1-9]-*.md; do
  name="$(sed -n 's/^name: *//p' "$f" | head -1)"
  cp "$f" "$DEST/$name.md"
  echo "복사: $name"
done
