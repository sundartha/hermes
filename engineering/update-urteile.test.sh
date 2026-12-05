#!/bin/zsh
S=${1:-${0:A:h}/paket.sh}
T=$(mktemp -d); fehler=0
pruefe() { [[ "$2" == "$3" ]] && echo "ok   $1" || { echo "ROT  $1: '$2' != '$3'"; fehler=1; }; }
# 7053: Update-PRs (dependabot/*) bekommen je Kopf genau ein Prüf-Urteil, eines zur Zeit, in der Reihenfolge der PR-Nummern; PASS setzt das Approve mit der Migrationsprüfung, FAIL nur einen Kommentar; einreihen_freigegebene nimmt dependabot/* mit. Die Funktionen werden aus paket.sh gelesen, gh liefert die PR-Liste aus einer Vorgabe.
UO=$(sed -n "/^update_offen() {/,/^}/p" $S); UU=$(sed -n "/^update_urteile() {/,/^}/p" $S); EFG=$(sed -n '/^einreihen_freigegebene() {/,/^}/p' $S)
[ -n "$EFG" ] || { echo "ROT  einreihen_freigegebene nicht in paket.sh gefunden"; exit 1; }
pruefe "update_urteile steht in paket.sh" "$([ -n "$UU" ] && echo ja)" "ja"
eval "$UO"; eval "$UU"; eval "$EFG"
KETTEN=$T/upd; LOG=$T/upd-log; mkdir -p $KETTEN $LOG
PRS_JSON='[{"number":12,"headRefName":"dependabot/npm_and_yarn/b-2.0.0","headRefOid":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb12","isDraft":false,"mergeStateStatus":"CLEAN"},{"number":11,"headRefName":"dependabot/npm_and_yarn/a-1.1.0","headRefOid":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa11","isDraft":false,"mergeStateStatus":"CLEAN"},{"number":13,"headRefName":"dependabot/npm_and_yarn/c-3.0.0","headRefOid":"cccccccccccccccccccccccccccccccccccccc13","isDraft":true,"mergeStateStatus":"CLEAN"},{"number":9,"headRefName":"feature/x","headRefOid":"ffffffffffffffffffffffffffffffffffffff09","isDraft":false,"mergeStateStatus":"CLEAN"}]'
gh() { case "$1 $2" in "pr list") local q; while [ $# -gt 0 ]; do [ "$1" = --jq ] && q=$2; shift; done; print -r -- "$PRS_JSON" | jq -r "$q";; "pr comment") local b n=$3; while [ $# -gt 0 ]; do [ "$1" = --body ] && b=$2; shift; done; print -r -- "$n|$b" >> $T/upd-kommentare;; esac; }
GENEHMIGT=""; approve() { [[ " $GENEHMIGT " == *" $1 $2 "* ]]; }
sitzung() { echo "$1" >> $T/upd-sitzungen; print -r -- "$2" > $T/upd-auftrag; print -r -- "$ERGEBNIS" > $LOG/$1.log; }
freigabe_review() { print -r -- "$1|$2" >> $T/upd-approves; }
MIGR=$'## Migrationsprüfung\n### Paket: a\nQuelle: https://example.org/a\nAuszug: x\nNutzung: git grep a: 0 Treffer'
uneu() { rm -f $T/upd-sitzungen $T/upd-approves $T/upd-kommentare $KETTEN/update-urteile.txt; rm -rf $KETTEN/update-urteil.sperre; }
uneu; ERGEBNIS="$MIGR"$'\n\nPASS'; update_urteile
pruefe "Update-PR ohne Approve bekommt ein Urteil, kleinste Nummer zuerst, Entwurf und fremder Zweig nicht" "$(cat $T/upd-sitzungen)" "pruefer-upd-11-aaaaaaa"
pruefe "Merker je PR und Kopf" "$(cat $KETTEN/update-urteile.txt)" "11 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa11"
pruefe "PASS setzt das Approve mit der Migrationspruefung, ohne die Ergebniszeile" "$(cut -d'|' -f1 $T/upd-approves | head -1) $(grep -c '^## Migrationsprüfung$' $T/upd-approves) $(grep -c '^Nutzung: git grep a: 0 Treffer$' $T/upd-approves) $(grep -c '^PASS$' $T/upd-approves)" "11 1 1 0"
pruefe "PASS schreibt keinen FAIL-Kommentar" "$([ -e $T/upd-kommentare ] && echo da)" ""
pruefe "Pruef-Auftrag nennt pruefer.md, update-eingabe und die Migrationspruefung" "$(grep -c 'pruefer.md' $T/upd-auftrag)$(grep -c 'node tools/freigabe.mjs update-eingabe' $T/upd-auftrag)$(grep -c '## Migrationsprüfung' $T/upd-auftrag)$(grep -c 'nichts auf GitHub' $T/upd-auftrag)" "1111"
update_urteile; pruefe "naechster Aufruf nimmt den naechsten PR, derselbe Kopf nie zweimal" "$(cat $T/upd-sitzungen | tr '\n' ' ')" "pruefer-upd-11-aaaaaaa pruefer-upd-12-bbbbbbb "
update_urteile; pruefe "alle Koepfe geprueft: keine weitere Sitzung" "$(wc -l < $T/upd-sitzungen | tr -d ' ')" "2"
PRS_JSON=${PRS_JSON/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa11/aaaaaaaaabaaaaaaaaaaaaaaaaaaaaaaaaaaaa11}; update_urteile
pruefe "neuer Kopf bekommt wieder ein Urteil" "$(tail -1 $T/upd-sitzungen) $(tail -1 $KETTEN/update-urteile.txt)" "pruefer-upd-11-aaaaaaa 11 aaaaaaaaabaaaaaaaaaaaaaaaaaaaaaaaaaaaa11"
uneu; GENEHMIGT="11 aaaaaaaaabaaaaaaaaaaaaaaaaaaaaaaaaaaaa11"; update_urteile
pruefe "Approve auf dem Kopf: kein Urteil fuer diesen PR" "$(cat $T/upd-sitzungen)" "pruefer-upd-12-bbbbbbb"
GENEHMIGT=""
uneu; ERGEBNIS=$'Befund: Bruch in a\nFAIL Changelog bricht die Nutzung'; update_urteile
pruefe "FAIL setzt kein Approve" "$([ -e $T/upd-approves ] && echo da)" ""
pruefe "FAIL steht als Kommentar am PR mit Kopf und Satz" "$(head -1 $T/upd-kommentare)" "11|FAIL aaaaaaa update: Changelog bricht die Nutzung"
pruefe "FAIL-Kommentar traegt die Lesung" "$(grep -c '^Befund: Bruch in a$' $T/upd-kommentare)" "1"
uneu; rm -f $KETTEN/update-urteil-versuche.txt; ERGEBNIS=""; update_urteile; ERGEBNIS="$MIGR"$'\n\nPASS'; update_urteile
pruefe "Sitzung ohne Ergebnis: derselbe Kopf bekommt beim naechsten Aufruf wieder ein Urteil" "$(cat $T/upd-sitzungen | tr '\n' ' ')$(cat $KETTEN/update-urteile.txt)" "pruefer-upd-11-aaaaaaa pruefer-upd-11-aaaaaaa 11 aaaaaaaaabaaaaaaaaaaaaaaaaaaaaaaaaaaaa11"
pruefe "Sitzung ohne Ergebnis schreibt keinen Kommentar" "$([ -e $T/upd-kommentare ] && echo da)" ""
uneu; rm -f $KETTEN/update-urteil-versuche.txt; ERGEBNIS=$'Abbruch\nkein Ergebnis'; update_urteile; update_urteile
pruefe "zwei Versuche ohne Ergebnis: noch keine Meldung, kein Merker" "$([ -e $T/upd-kommentare ] && echo da)$([ -e $KETTEN/update-urteile.txt ] && echo merker)" ""
update_urteile
pruefe "dritter Versuch ohne Ergebnis meldet am PR, einmal" "$(cat $T/upd-kommentare)" "11|Update-Urteil für Kopf aaaaaaa nach 3 Versuchen ohne Ergebnis; ein neuer Kopf bekommt wieder ein Urteil."
update_urteile
pruefe "nach der Hoechstzahl kommt der naechste PR dran, keine zweite Meldung" "$(cat $T/upd-sitzungen | tr '\n' ' ')$(wc -l < $T/upd-kommentare | tr -d ' ')" "pruefer-upd-11-aaaaaaa pruefer-upd-11-aaaaaaa pruefer-upd-11-aaaaaaa pruefer-upd-12-bbbbbbb 1"
rm -f $KETTEN/update-urteil-versuche.txt
uneu; mkdir -p $KETTEN/update-urteil.sperre; echo $$ > $KETTEN/update-urteil.sperre/pid; update_urteile
pruefe "Sperre eines laufenden Urteils: keine zweite Sitzung" "$([ -e $T/upd-sitzungen ] && echo da) $(cat $KETTEN/update-urteil.sperre/pid)" " $$"
uneu; mkdir -p $KETTEN/update-urteil.sperre; echo 999999 > $KETTEN/update-urteil.sperre/pid; ERGEBNIS=PASS; update_urteile
pruefe "verwaiste Sperre wird uebernommen und danach freigegeben" "$(cat $T/upd-sitzungen) $([ -e $KETTEN/update-urteil.sperre ] && echo da)" "pruefer-upd-11-aaaaaaa "
eval "$(grep '^pcmd() {' $S)"
sneu() { uneu; rm -f $KETTEN/update-urteil-versuche.txt; }
sneu; mkdir -p $KETTEN/update-urteil.sperre; ERGEBNIS=PASS; update_urteile
pruefe "Sperre ohne pid-Datei gilt als belegt: keine Sitzung, Sperre bleibt" "$([ -e $T/upd-sitzungen ] && echo da) $([ -d $KETTEN/update-urteil.sperre ] && echo da)" " da"
sneu; mkdir -p $KETTEN/update-urteil.sperre; : > $KETTEN/update-urteil.sperre/pid; update_urteile
pruefe "Sperre mit leerer PID gilt als belegt: keine Sitzung, Sperre bleibt" "$([ -e $T/upd-sitzungen ] && echo da) $([ -d $KETTEN/update-urteil.sperre ] && echo da)" " da"
sleep 30 & FP=$!
sneu; mkdir -p $KETTEN/update-urteil.sperre; echo $FP > $KETTEN/update-urteil.sperre/pid; update_urteile
pruefe "Sperre mit lebender fremder PID ohne paket.sh wird uebernommen und freigegeben" "$(cat $T/upd-sitzungen) $([ -e $KETTEN/update-urteil.sperre ] && echo da)" "pruefer-upd-11-aaaaaaa "
kill $FP 2>/dev/null
zsh -c 'sleep 30; :' paket.sh & PP=$!
sneu; mkdir -p $KETTEN/update-urteil.sperre; echo $PP > $KETTEN/update-urteil.sperre/pid; update_urteile
pruefe "Sperre eines lebenden paket.sh-Prozesses: keine Sitzung, pid unveraendert" "$([ -e $T/upd-sitzungen ] && echo da) $(cat $KETTEN/update-urteil.sperre/pid)" " $PP"
pkill -P $PP 2>/dev/null; kill $PP 2>/dev/null
sitzung() { echo "$1" >> $T/upd-sitzungen; print -r -- "$ERGEBNIS" > $LOG/$1.log; [ -n "${UEBERNIMMT:-}" ] && echo $UEBERNIMMT > $KETTEN/update-urteil.sperre/pid; }
sneu; UEBERNIMMT=424242; update_urteile
pruefe "von einem anderen Ende uebernommene Sperre bleibt beim Freigeben mit dessen PID stehen" "$(cat $T/upd-sitzungen) $(cat $KETTEN/update-urteil.sperre/pid 2>/dev/null)" "pruefer-upd-11-aaaaaaa 424242"
sneu; UEBERNIMMT=$$; update_urteile
pruefe "Sperre mit der eigenen PID ist nach dem Urteil weg" "$(cat $T/upd-sitzungen) $([ -e $KETTEN/update-urteil.sperre ] && echo da)" "pruefer-upd-11-aaaaaaa "
unset UEBERNIMMT
pruefe "ende ruft update_urteile neben einreihen_freigegebene" "$(grep -c '^  anstoss; update_urteile; einreihen_freigegebene' $S)" "1"
pruefe "freigabe_review setzt einen mitgegebenen Text als Approve-Text" "$(grep -E '^freigabe_review\(\) \{' $S | grep -o -- '--approve --body "\${2:-Freigabe nach PASS des Prüf-Agenten (von der Kette gesetzt)}"' | wc -l | tr -d ' ')" "1"
pruefe "Pruef-Sitzung fuer Update-PRs zaehlt nicht als Start der Kette" "$(grep -c 'case \$1 in entscheiden-\*|pruefer-upd-\*) ;;' $S)" "1"
unset -f approve sitzung freigabe_review
AUFR=$T/upd-einreihen; : > $AUFR; : > $KETTEN/einreihen.txt; : > $KETTEN/rerun.txt; : > $KETTEN/nachgetragen.txt
approve() { return 0; }; eingereiht() { return 1; }; von_hand_heraus() { return 1; }; aendert_workflows() { return 1; }; freigabe_review() { echo "$1" >> $AUFR; }; rote_neu() { echo "rote_neu $1" >> $AUFR; }
PRS_JSON='[{"number":21,"headRefName":"dependabot/npm_and_yarn/d-1.0.1","headRefOid":"dddddddddddddddddddddddddddddddddddddd21","isDraft":false,"mergeStateStatus":"CLEAN"}]'; einreihen_freigegebene
pruefe "freigegebener gruener Update-PR wird eingereiht" "$(cat $AUFR)" "21"
: > $AUFR; PRS_JSON='[{"number":22,"headRefName":"dependabot/npm_and_yarn/e-1.0.1","headRefOid":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee22","isDraft":false,"mergeStateStatus":"BLOCKED"}]'
gh() { case "$1 $2" in "pr list") local q; while [ $# -gt 0 ]; do [ "$1" = --jq ] && q=$2; shift; done; print -r -- "$PRS_JSON" | jq -r "$q";; "pr checks") printf 'Freigabe-Prüfung\tfail\n';; esac; }
einreihen_freigegebene; pruefe "freigegebener Update-PR mit altem rotem Lauf wird neu gestartet" "$(cat $AUFR)" "rote_neu 22"
unset -f gh approve eingereiht von_hand_heraus aendert_workflows freigabe_review rote_neu
[ $fehler = 0 ] && echo "ALLES GRUEN" || exit 1
