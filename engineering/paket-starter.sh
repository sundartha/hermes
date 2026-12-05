#!/bin/bash
# Starter (#7205): greift offene Issues mit Label "bereit" auf und startet ihre Kette ausschließlich über paket-start. Im Zweifel nicht starten, Grund ins Log.
# Aufruf: paket-starter.sh [--zeigen]   (--zeigen gibt nur aus, was gestartet würde)
set -u
REPO_GH=sundartha/hermes; LABEL=bereit
E=$(cd "$(dirname "$0")" && pwd)
K=${KETTEN:-$E/ketten}; REGELN=${REGELN:-$HOME/seneca/regeln}; START=${PAKET_START:-$HOME/bin/paket-start}
ZEIGEN=0; [ "${1:-}" = "--zeigen" ] && ZEIGEN=1
mkdir -p "$K"; LOG=$K/starter.log
log() { [ $ZEIGEN = 1 ] || printf '%s #%s %s\n' "$(date -u +%FT%TZ)" "$1" "$2" >> "$LOG"; }
scheitert() { log - "Lauf abgebrochen: $1"; echo "paket-starter: $1" >&2; exit 2; }

exec 9> "$K/starter.lock"
flock -n 9 || { log - "Lauf übersprungen: ein anderer Lauf ist aktiv"; exit 0; }

MAX=$(awk '$1=="bahnen_max"{print $2}' "$REGELN" 2>/dev/null)
[[ $MAX =~ ^[0-9]+$ ]] || scheitert "Regel bahnen_max nicht lesbar"

laeuft() { pgrep -f "paket.sh $1( |$)" > /dev/null; }
belegt=0
for d in "$K"/paket-[0-9]*/; do
  [ -d "$d" ] || continue
  i=${d%/}; i=${i##*paket-}
  laeuft "$i" || continue
  [ "$(jq -r .phase "$d/phase" 2>/dev/null)" = wartet-pr ] || belegt=$((belegt + 1))
done

if [ $ZEIGEN = 0 ]; then
  gh label list -R $REPO_GH --search $LABEL --json name --jq '.[].name' 2>/dev/null | grep -qx $LABEL \
    || gh label create $LABEL -R $REPO_GH --description "Das Bausystem startet dieses Issue selbst" > /dev/null 2>&1 \
    || scheitert "Label $LABEL fehlt und lässt sich nicht anlegen"
fi

KANDIDATEN=$(gh issue list -R $REPO_GH --label $LABEL --state open --limit 200 --json number,createdAt --jq 'sort_by(.createdAt, .number) | .[].number') || scheitert "gh issue list gescheitert"
PRS=$(gh pr list -R $REPO_GH --state open --limit 200 --json number,headRefName,body) || scheitert "gh pr list gescheitert"

for n in $KANDIDATEN; do
  if [ -f "$K/paket-$n/abgelegt.txt" ]; then log "$n" "übersprungen: abgelegt"; continue; fi
  if laeuft "$n" || [ -d "$K/paket-$n" ]; then log "$n" "übersprungen: Kette läuft, wartet oder liegt schon vor"; continue; fi
  pr=$(printf '%s' "$PRS" | jq -r --arg i "$n" '.[] | select((.headRefName | startswith("paket/" + $i + "-") or startswith("system/" + $i + "-")) or ((.body // "") | test("(Refs|Closes|Teil von) #" + $i + "([^0-9A-Za-z_]|$)"))) | "#\(.number)"' | head -1)
  if [ -n "$pr" ]; then log "$n" "übersprungen: offener PR $pr"; continue; fi
  offen=$(gh api "repos/$REPO_GH/issues/$n/dependencies/blocked_by" --jq '[.[] | select(.state == "open")] | length' 2>/dev/null)
  [[ $offen =~ ^[0-9]+$ ]] || { log "$n" "übersprungen: Abhängigkeiten nicht lesbar"; continue; }
  if [ "$offen" -gt 0 ]; then log "$n" "übersprungen: $offen offene Abhängigkeit(en)"; continue; fi
  if [ "$belegt" -ge "$MAX" ]; then log "$n" "übersprungen: keine freien Plätze ($belegt von $MAX)"; continue; fi
  belegt=$((belegt + 1))
  if [ $ZEIGEN = 1 ]; then echo "würde starten: $n"; continue; fi
  if "$START" "$n" 9>&- > /dev/null 2>&1; then log "$n" "gestartet"; else log "$n" "übersprungen: paket-start scheiterte"; belegt=$((belegt - 1)); fi
done
