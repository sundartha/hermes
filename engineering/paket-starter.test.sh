#!/bin/bash
# Verhaltenstest zu paket-starter.sh (#7205): gestubbte gh, pgrep und paket-start, Ketten- und Regelordner im Temp-Verzeichnis.
S=${1:-$(cd "$(dirname "$0")" && pwd)/paket-starter.sh}
T=$(mktemp -d); fehler=0
mkdir -p $T/bin
cat > $T/bin/gh <<'STUB'
#!/bin/bash
[ -z "$GH_KAPUTT" ] || exit 1
args=("$@"); filter=""
for ((j=0; j<${#args[@]}; j++)); do [ "${args[j]}" = "--jq" ] && filter=${args[j+1]}; done
ausgabe() { if [ -n "$filter" ]; then jq -r "$filter" "$1"; else cat "$1"; fi; }
case "$1 $2" in
  "label list") cat "$LABELS" ;;
  "label create") echo "$3" >> "$LABEL_NEU" ;;
  "issue list") ausgabe "$ISSUES" ;;
  "pr list") ausgabe "$PRS" ;;
  "api repos/sundartha/hermes/issues/"*) n=${2#repos/sundartha/hermes/issues/}; n=${n%%/*}; ausgabe "$T_DEP/dep-$n.json" ;;
  *) exit 1 ;;
esac
STUB
cat > $T/bin/pgrep <<'STUB'
#!/bin/bash
nr=${2#paket.sh }; nr=${nr%%(*}; grep -qx -- "$nr" "$LAUFEN"
STUB
cat > $T/bin/paket-start <<'STUB'
#!/bin/bash
echo "$1" >> "$GESTARTET"; mkdir -p "$KETTEN/paket-$1"
[ -z "$HINTERGRUND" ] || ( nohup sleep 20 > /dev/null 2>&1 & echo $! >> "$KETTEN/../bg.pid" )
STUB
chmod +x $T/bin/*
export PATH=$T/bin:$PATH T_DEP=$T KETTEN=$T/ketten REGELN=$T/regeln PAKET_START=$T/bin/paket-start
export LABELS=$T/labels LABEL_NEU=$T/label-neu ISSUES=$T/issues.json PRS=$T/prs.json LAUFEN=$T/laufen GESTARTET=$T/gestartet
pruefe() { [[ "$2" == "$3" ]] && echo "ok   $1" || { echo "ROT  $1: '$2' != '$3'"; fehler=1; }; }
neu() { rm -rf $T/ketten $T/dep-*.json $LABEL_NEU; mkdir -p $T/ketten; echo bereit > $LABELS; echo '[]' > $PRS; : > $LAUFEN; : > $GESTARTET
  echo "bahnen_max ${1:-5}" > $REGELN; echo '[]' > $ISSUES; unset GH_KAPUTT; }
issues() { local s="[" k=""; for n in "$@"; do s="$s$k{\"number\":$n,\"createdAt\":\"2026-12-0${n: -1}T10:00:00Z\"}"; k=","; done; echo "$s]" > $ISSUES; }
dep() { printf '%s\n' "$2" > $T/dep-$1.json; }
gestartet() { tr '\n' ' ' < $GESTARTET; }
log() { cut -d' ' -f2- $T/ketten/starter.log | tr '\n' '|'; }

[ -f "$S" ] || { echo "ROT  paket-starter.sh fehlt"; exit 1; }

neu; issues 11; dep 11 '[]'; bash "$S"; pruefe "ohne Blocker startet" "$(gestartet)" "11 "
pruefe "Log nennt Zeitstempel und Start" "$(grep -cE '^20[0-9-]+T[0-9:]+Z #11 gestartet$' $T/ketten/starter.log)" "1"
neu; issues 12; dep 12 '[{"number":3,"state":"open"}]'; bash "$S"; pruefe "offener Blocker startet nicht" "$(gestartet)" ""
pruefe "offener Blocker steht im Log" "$(log)" "#12 übersprungen: 1 offene Abhängigkeit(en)|"
neu; issues 13; dep 13 '[{"number":3,"state":"closed"}]'; bash "$S"; pruefe "geschlossener Blocker startet" "$(gestartet)" "13 "
neu; issues 14; dep 14 '[{"number":3,"state":"closed"},{"number":4,"state":"open"}]'; bash "$S"; pruefe "ein offener von zwei Blockern hält" "$(gestartet)" ""

neu; issues 21; dep 21 '[]'; echo 21 > $LAUFEN; mkdir $T/ketten/paket-21; bash "$S"; pruefe "laufende Kette startet nicht doppelt" "$(gestartet)" ""
neu; issues 22; dep 22 '[]'; mkdir $T/ketten/paket-22; echo '{"phase":"wartet-pr"}' > $T/ketten/paket-22/phase; echo 22 > $LAUFEN; bash "$S"; pruefe "wartende Kette startet nicht doppelt" "$(gestartet)" ""
neu; issues 23; dep 23 '[]'; mkdir $T/ketten/paket-23; echo "x" > $T/ketten/paket-23/abgelegt.txt; bash "$S"; pruefe "abgelegte Kette startet nicht" "$(gestartet)" ""
pruefe "abgelegt steht im Log" "$(log)" "#23 übersprungen: abgelegt|"
neu; issues 24; dep 24 '[]'; mkdir $T/ketten/paket-24; bash "$S"; pruefe "vorhandener Kettenordner startet nicht" "$(gestartet)" ""
neu; issues 25; dep 25 '[]'; echo 25 > $LAUFEN; bash "$S"; pruefe "laufender Prozess ohne Ordner startet nicht" "$(gestartet)" ""

neu; issues 31; dep 31 '[]'; echo '[{"number":9,"headRefName":"paket/31-x","body":""}]' > $PRS; bash "$S"; pruefe "PR mit Kopf paket/31-* hält" "$(gestartet)" ""
neu; issues 32; dep 32 '[]'; echo '[{"number":9,"headRefName":"system/32-x","body":""}]' > $PRS; bash "$S"; pruefe "PR mit Kopf system/32-* hält" "$(gestartet)" ""
for w in Refs Closes "Teil von"; do neu; issues 33; dep 33 '[]'; echo "[{\"number\":9,\"headRefName\":\"a/b\",\"body\":\"$w #33.\"}]" > $PRS; bash "$S"; pruefe "PR-Text $w hält" "$(gestartet)" ""; done
neu; issues 34; dep 34 '[]'; echo '[{"number":9,"headRefName":"paket/340-x","body":"Refs #340"}]' > $PRS; bash "$S"; pruefe "PR zu längerer Nummer hält nicht" "$(gestartet)" "34 "

neu 2; issues 41 42 43; for n in 41 42 43; do dep $n '[]'; done; bash "$S"; pruefe "freie Plätze begrenzen, älteste zuerst" "$(gestartet)" "41 42 "
pruefe "voller Platz steht im Log" "$(log | grep -c '#43 übersprungen: keine freien Plätze (2 von 2)')" "1"
neu 2; issues 51 52 53; for n in 51 52 53; do dep $n '[]'; done; echo 7 > $LAUFEN; mkdir $T/ketten/paket-7; echo 8 >> $LAUFEN; mkdir $T/ketten/paket-8; bash "$S"; pruefe "volle Plätze starten nichts" "$(gestartet)" ""
neu 2; issues 54; dep 54 '[]'; echo 7 > $LAUFEN; mkdir $T/ketten/paket-7; echo 8 >> $LAUFEN; mkdir $T/ketten/paket-8; echo '{"phase":"wartet-pr"}' > $T/ketten/paket-8/phase; bash "$S"; pruefe "wartende Kette belegt keinen Platz" "$(gestartet)" "54 "
neu; issues 65 62 64; for n in 62 64 65; do dep $n '[]'; done; bash "$S"; pruefe "Reihenfolge nach Alter" "$(gestartet)" "62 64 65 "

neu; issues 71 72; dep 71 '[]'; dep 72 '[]'; bash "$S" --zeigen > $T/aus; pruefe "--zeigen startet nichts" "$(gestartet)" ""
pruefe "--zeigen nennt, was startet" "$(tr '\n' '|' < $T/aus)" "würde starten: 71|würde starten: 72|"
pruefe "--zeigen schreibt kein Log" "$([ -e $T/ketten/starter.log ] && echo da)" ""

neu; issues 81 82 83; for n in 81 82 83; do dep $n '[]'; done; bash "$S" & bash "$S" & wait; pruefe "zwei gleichzeitige Läufe starten nichts doppelt" "$(sort $GESTARTET | uniq -d | wc -l | tr -d ' ')" "0"
pruefe "gleichzeitige Läufe starten alle genau einmal" "$(sort $GESTARTET | tr '\n' ' ')" "81 82 83 "
neu; issues 84; dep 84 '[]'; exec 8> $T/ketten/starter.lock; flock 8; bash "$S"; pruefe "gehaltene Sperre: kein Start" "$(gestartet)" ""; exec 8>&-
pruefe "gehaltene Sperre steht im Log" "$(log)" "#- Lauf übersprungen: ein anderer Lauf ist aktiv|"
neu; issues 85 86; dep 85 '[]'; dep 86 '[]'; echo "bahnen_max 1" > $REGELN; HINTERGRUND=1 bash "$S"; echo 85 > $LAUFEN; rm -rf $T/ketten/paket-85; HINTERGRUND=1 bash "$S"
pruefe "Hintergrundprozess des Starts hält die Sperre nicht" "$(grep -c 'Lauf übersprungen' $T/ketten/starter.log)" "0"
[ ! -f $T/bg.pid ] || kill $(cat $T/bg.pid) 2>/dev/null; rm -f $T/bg.pid

neu; rm $LABELS; : > $LABELS; issues 91; dep 91 '[]'; bash "$S"; pruefe "fehlendes Label wird angelegt" "$(cat $LABEL_NEU)" "bereit"
neu; bash "$S"; pruefe "vorhandenes Label wird nicht neu angelegt" "$([ -e $LABEL_NEU ] && echo da)" ""
neu; issues 92; dep 92 '[]'; GH_KAPUTT=1 bash "$S" 2>/dev/null; rc=$?; pruefe "scheiterndes gh startet nichts" "$rc $(gestartet)" "2 "
neu; issues 93; bash "$S"; pruefe "unlesbare Abhängigkeiten starten nicht" "$(gestartet)" ""
neu; issues 94; dep 94 '[]'; rm $REGELN; bash "$S" 2>/dev/null; rc=$?; pruefe "fehlende Regel bahnen_max startet nicht" "$rc $(gestartet)" "2 "
echo "fehler=$fehler"; exit $fehler
