#!/bin/zsh
# Verhaltenstest zu paket.sh (Rücklauf-Stelle): Liegt der PR eines Häppchens auf system/<name>, findet die Kette den Worktree paket-<name> (Branch paket/<name>) wie bei paket/<name>. Die Stelle wird aus paket.sh selbst gelesen, nicht nachgebaut.
S=${1:-${0:A:h}/paket.sh}
T=$(mktemp -d); fehler=0
gitr() { git -C "$REPO" "$@"; }   # paket.sh ruft git im Ordner REPO über gitr auf (Sperre, Issue 5760); der Test nutzt es ohne Sperre

REPO=$T/repo; mkdir -p $REPO && git -C $REPO init -q -b master && git -C $REPO commit -q --allow-empty -m a
git -C $REPO worktree add -q $T/wt-x1 -b paket/x1 >/dev/null
STELLE=$(grep -E '^kopie_von\(\) \{' $S | head -1)   # 24.11.: eine Funktion für Rücklauf und Wegräumen
[ -n "$STELLE" ] || { echo "ROT  Stelle nicht in paket.sh gefunden"; exit 1; }
eval "$STELLE"; suche() { kopie_von "$1"; }
pruefe() { [[ "$2" == "$3" ]] && echo "ok   $1" || { echo "ROT  $1: '$2' != '$3'"; fehler=1; }; }
W=$(cd $T/wt-x1 && pwd -P)
pruefe "PR auf paket/x1 findet den Worktree" "$(suche paket/x1)" "$W"
pruefe "PR auf system/x1 findet denselben Worktree" "$(suche system/x1)" "$W"
WEG=$(grep -E '^wegraeumen\(\) \{' $S | head -1); [ -n "$WEG" ] || { echo "ROT  wegraeumen nicht in paket.sh gefunden"; exit 1; }; eval "$WEG"   # 24.11.: die Kette räumt die Arbeitskopie eines gemergten/geschlossenen PR selbst weg
git -C $REPO worktree add -q $T/wt-y -b paket/y >/dev/null; gh() { echo paket/y; }; wegraeumen 1; unset -f gh
pruefe "wegraeumen entfernt Arbeitskopie und Zweig des PR" "$(ls $T | grep -c "^wt-y$")$(git -C $REPO branch --list paket/y | wc -l | tr -d ' ')" "00"
pruefe "fremder Zweig findet keinen Worktree" "$(suche andere/x1)" ""
# Geschlossener PR ohne Merge: Merge-Schleife und Selbstneustart-Wartender warten nicht 60 bzw. 15 Minuten, sondern gehen weiter (4178, 17.11.). Beide Stellen werden aus paket.sh gelesen.
SCHLEIFE=$(grep -o 'prj \$PR; S=\$PRS; \[ "\$S" = MERGED \] && break; \[ "\$S" = CLOSED \] && {[^}]*}' $S | head -1)
[ -n "$SCHLEIFE" ] || { echo "ROT  Schleifenstelle fuer CLOSED nicht in paket.sh gefunden"; exit 1; }
runde() { PRS=$1; LOG=$T; PR=9; prj() { :; }; for _ in 1 2; do echo runde; for _ in 1 2; do eval "$SCHLEIFE"; echo durch; done; echo ende; done; }
pruefe "geschlossener PR springt in die naechste Runde" "$(runde CLOSED | tr '\n' ' ')" "runde runde "
pruefe "offener PR bleibt in der Schleife" "$(runde OPEN | tr '\n' ' ')" "runde durch durch ende runde durch durch ende "
pruefe "gemergter PR verlaesst die Merge-Schleife" "$(runde MERGED | tr '\n' ' ')" "runde ende runde ende "
WARTER=$(grep -o 'case "${Q% \*}" in MERGED|CLOSED) break ;; esac' $S | head -1)
pruefe "Wartender endet auch bei CLOSED" "$([ -n "$WARTER" ] && echo ja)" "ja"
# Übersprungen-Zweig (bau-$N übersprungen): freigeben greift bei rotem Kopf nie, ohne Obergrenze läuft die while-Schleife endlos (PR 5311, Kette #5006, 19.11.). Ab der vierten Runde in Folge auf demselben Kopf hält die Kette statt weiterzudrehen.
UEBER=$(grep -o 'echo "bau-\$N übersprungen[^#]*' $S | head -1)
[ -n "$UEBER" ] || { echo "ROT  Übersprungen-Stelle nicht in paket.sh gefunden"; exit 1; }
runde_ueber() { LOG=$T/ueber-$1; rm -rf $LOG; mkdir -p $LOG; PR=5311; PRK=$1; freigeben() { :; }; einstufung() { echo "sonnet -"; }
  for _ in 1 2 3 4 5; do ( eval "$UEBER" ) 2>/dev/null; [ -s $LOG/halt.txt ] && { echo halt; return; }; echo weiter; done; }
pruefe "gleicher roter Kopf haelt nach 3 Runden statt endlos weiterzudrehen" "$(runde_ueber kopfA)" "weiter
weiter
weiter
halt"
pruefe "neuer Kopf setzt den Zaehler zurueck" "$(LOG=$T/ueber-neu; rm -rf $LOG; mkdir -p $LOG; PR=5311; freigeben() { :; }; einstufung() { echo "sonnet -"; }; for k in a a a b; do PRK=$k; ( eval "$UEBER" ) 2>/dev/null; done; tail -1 $LOG/uebersprungen.txt)" "5311 b 1"
# CI-ROT-1119: PASS auf unverändertem Kopf wird nur bei grüner CI übersprungen; bei roter CI geht die Kette in die Rücklauf-Schleife statt zu überspringen (2973, 5006).
pruefe "Skip-Bedingung prueft die CI" "$(grep -c 'pass_auf_kopf \$PR \$PRK && { case "$(ci_lage \$PR)" in gruen) ;; \*) CIROT=1' $S)" "1"
pruefe "Schleife betritt PASS-PR bei roter CI" "$(grep -c '\[ "\$PRM" = CONFLICTING \] || \[ -n "\$CIROT" \]; do' $S)" "1"
pruefe "rote CI startet keinen neuen Bau" "$(grep -c 'elif \[ -n "\$CIROT" \]; then :' $S)" "1"
# 5473: pcmd mit fehlender PID (Elternprozess schon weg) bricht unter set -u nicht ab und liefert leer; mit PID weiter die Befehlszeile.
PCMD=$(grep -o '^pcmd() {[^#]*' $S | head -1)
[ -n "$PCMD" ] || { echo "ROT  pcmd nicht in paket.sh gefunden"; exit 1; }
pruefe "pcmd ohne PID bricht nicht ab" "$(STELLE=$PCMD zsh -c 'set -u; eval "$STELLE"; pcmd; pcmd ""; echo ok' 2>&1)" "ok"
pruefe "pcmd mit PID liefert die Befehlszeile" "$(STELLE=$PCMD zsh -c 'set -u; eval "$STELLE"; [ -n "$(pcmd $$)" ] && echo ja' 2>&1)" "ja"
# A-VA2YWR 19.11. (5137, 5491): Halt-Grund der Nachbesserung ehrlich. Kopf seit dem letzten Nachtrag unverändert = nicht umgesetzt; dreimal umgesetzt = Grenze; sonst weiter. Die Stelle wird aus paket.sh gelesen.
NBST=$(grep -A2 -m1 'KN=\$(kopf \$PR); KL=' $S)
[ -n "$NBST" ] || { echo "ROT  Nachbesserungs-Stelle nicht in paket.sh gefunden"; exit 1; }
nb() { local D=$(mktemp -d); LOG=$D; PR=9; N=1; R=1; : > $LOG/bau-1-bewerten-1.log; kopf() { echo "$KOPFNEU"; }; [ -n "$1" ] && printf "$1" > $LOG/nachbessern.txt; [ -n "$2" ] && echo "9 $2" > $LOG/nachbessern-kopf.txt; KOPFNEU=$3; eval "$NBST"; echo "$HG" | cut -c1-30; }
pruefe "erster Nachtrag: weiter" "$(nb '' '' aaa)" ""
pruefe "Kopf unveraendert seit Nachtrag: nicht umgesetzt" "$(nb '9\n' aaa aaa)" "Bau hat den letzten Plan-Nacht"
pruefe "dreimal umgesetzt: Grenze" "$(nb '9\n9\n9\n' aaa bbb)" "Nachbesserungsgrenze erreicht "
pruefe "zweimal umgesetzt: weiter" "$(nb '9\n9\n' aaa bbb)" ""
pruefe "Halt-Kommentar mit letzter Bewertung steht im Issue" "$(grep -c 'Paket hält bei PR #\$PR: \$HG. Letzte Bewertung' $S)" "1"
# A-5UNP4V 25.11.: Startgrenze zählt nur, wenn starts.txt frisch ist (PAKET_STARTS_FRIST, 360 min); ein alter Zähler (5x) lässt den Start zu, ein frischer hält. Die Stelle wird aus paket.sh gelesen.
GRENZE=$(grep -m1 'sechster Start ohne Merge' $S | sed 's/   # zählt nur.*//')
[ -n "$GRENZE" ] || { echo "ROT  Startgrenze nicht in paket.sh gefunden"; exit 1; }
grenze() { local D=$(mktemp -d); LOG=$D; START=h1; ( for _ in 1 2 3 4 5; do echo h1; done ) > $LOG/starts.txt; [ -n "$1" ] && touch -t $(date -d "$1 hours ago" +%Y%m%d%H%M 2>/dev/null || date -v-${1}H +%Y%m%d%H%M) $LOG/starts.txt; ( eval "$GRENZE" ) 2>/dev/null; [ -s $LOG/halt.txt ] && echo halt || echo frei; }
pruefe "frischer Zaehler (5 Starts) haelt" "$(grenze)" "halt"
pruefe "7 h alter Zaehler (5 Starts) startet" "$(grenze 7)" "frei"
# wt-steuerung (Issue 5760): alle Git-Aufrufe im gemeinsamen Ordner laufen unter einer Sperre; ein index.lock-Zusammenstoß wird wiederholt statt zu scheitern
GITR=$(grep -E '^gitr\(\) \{' $S | sed 's/   # 21\.11\..*//')
[ -n "$GITR" ] || { echo "ROT  gitr in paket.sh nicht gefunden"; exit 1; }
pruefe "paket.sh ruft git im Ordner REPO nur noch ueber gitr auf" "$(grep -v '^gitr()' $S | grep -c 'git -C "\$REPO"')" "0"
G=$T/gr; mkdir -p $G && git -C $G init -q -b master && git -C $G commit -q --allow-empty -m a
KETTEN=$T/k; mkdir -p $KETTEN; REPO=$G; eval "$GITR"
touch $G/.git/index.lock; ( sleep 3; mv $G/.git/index.lock $T/lock.weg ) &
gitr checkout -q --detach master; pruefe "index.lock-Zusammenstoss wird wiederholt und gelingt" "$?" "0"; wait
( gitr checkout -q --detach master & gitr checkout -q --detach master & gitr checkout -q --detach master & wait ) 2>/dev/null
pruefe "drei gleichzeitige Checkouts unter der Sperre" "$(git -C $G rev-parse --abbrev-ref HEAD)" "HEAD"
GL=$(grep -E '^gitr\(\) \{' $S | sed 's/   # 21\.11\..*//')
pruefe "gitr nimmt unter Linux flock und unter Darwin lockf" "$(print -r -- "$GL" | grep -c 'flock -w 120.*lockf -k -t 120\|lockf -k -t 120.*flock -w 120')" "1"
pruefe "ausgeloest sucht den CI-Lauf ueber die Workflow-Datei, nicht ueber den Laufnamen" "$(grep -E '^ausgeloest\(\)' $S | grep -c 'index(".github/workflows/ci.yml")')" "1"
pruefe "ausgeloest liest nicht mehr den Laufnamen CI" "$(grep -E '^ausgeloest\(\)' $S | grep -c 'index("CI")')" "0"
# Anspruch (#4438): die Kette erkennt offene PRs des Issues an Kopf und Text und gibt WARTET=<PR> aus, wenn bau "ist in Arbeit" meldet.
pruefe "Bau-Prompt erkennt offene PRs an Kopf paket/ISSUE-* und system/ISSUE-*" "$(grep -c 'offenen PR zum Issue (Kopf paket/\$ISSUE-\* oder system/\$ISSUE-\*, oder im Text .Refs #\$ISSUE., .Closes #\$ISSUE. oder .Teil von #\$ISSUE.): übernimm ihn' $S)" "1"
pruefe "Kette wartet auf die PR-Nummer aus ist in Arbeit" "$(grep -c "Antwortet bau mit 'ist in Arbeit' und nennt eine PR-Nummer, schreib davor eine eigene Zeile WARTET=<diese Nummer> und als letzte Zeile PR=keiner" $S)" "1"
pruefe "Entscheidungs-Sitzung sucht offene PRs des Issues an Kopf und Text" "$(grep -c "falls es einen offenen PR zum Issue gibt (Kopf paket/\$ISSUE-\* oder system/\$ISSUE-\*" $S)" "1"
# freigabe-am-pr (25.11.): Die Freigabe-Prüfung am PR ist bis zum Approve rot (Es fehlt das KI-Urteil). Die Kette darf dadurch nicht halten (Deadlock), jede andere Ursache bleibt ein Halt. Die Stelle wird aus paket.sh gelesen, gh ist ein Ersatz.
PFL=$(grep -E '^pflicht_ausser_urteil\(\) \{' $S | sed 's/   # freigabe-am-pr.*//')
[ -n "$PFL" ] || { echo "ROT  pflicht_ausser_urteil nicht in paket.sh gefunden"; exit 1; }; eval "$PFL"
TAB=$(printf '\t')
gh() { case "$1 $2" in "pr checks") [ -n "${CHECKS-x}" ] && printf '%b' "$CHECKS" ;; "run view") echo x >> $T/rvn.count; [ "$(wc -l < $T/rvn.count)" -gt ${LEER_BIS:-0} ] && printf '%s' "$LOGTEXT" ;; "run rerun") echo "$3" >> $T/rerun.ids ;; esac; }
PASSALLE="CI${TAB}pass${TAB}1m${TAB}https://x/runs/1/job/2\nTestschutz${TAB}pass${TAB}1s${TAB}https://x/runs/3/job/4\n"
FREI_ROT="Freigabe-Prüfung${TAB}fail${TAB}5s${TAB}https://x/runs/77/job/8\n"
CHECKS="$PASSALLE$FREI_ROT"; LOGTEXT="Es fehlt das KI-Urteil: ein Approve von Antonio20045 oder jonas986 auf dem Stand abc1234."
pflicht_ausser_urteil 5; pruefe "nur das KI-Urteil fehlt: kein Halt" "$?" "0"
LOGTEXT="x.js: Prüfregel auf Branch paket/a. Es fehlt das KI-Urteil: ein Approve."
pflicht_ausser_urteil 5; pruefe "Prüfregel-Befund bleibt ein Halt" "$?" "1"
LOGTEXT="Code unter src/ kommt nur vom Bau-Agenten (x); Es fehlt das KI-Urteil: ein Approve."
pflicht_ausser_urteil 5; pruefe "src/ von anderem Autor bleibt ein Halt" "$?" "1"
CHECKS="${PASSALLE}Tests 1/3${TAB}fail${TAB}1m${TAB}https://x/runs/9/job/1\n$FREI_ROT"; LOGTEXT="Es fehlt das KI-Urteil: ein Approve."
pflicht_ausser_urteil 5; pruefe "andere rote Prüfung bleibt ein Halt" "$?" "1"
pruefe "andere rote Prüfung: PAU_GRUND nennt den Checknamen (rot, nicht pending)" "$PAU_GRUND" "ROT:Tests 1/3"
CHECKS="${PASSALLE}Tests 1/3${TAB}pending${TAB}0${TAB}https://x/runs/9/job/1\n$FREI_ROT"
pflicht_ausser_urteil 5; pruefe "andere offene Prüfung bleibt ein Halt" "$?" "1"
pruefe "andere offene (pending) Prüfung: PAU_GRUND ist PENDING, nicht ROT" "$PAU_GRUND" "PENDING"
CHECKS="${PASSALLE}Freigabe-Prüfung${TAB}pass${TAB}5s${TAB}https://x/runs/77/job/8\n"
pflicht_ausser_urteil 5; pruefe "alles grün: kein Halt" "$?" "0"
CHECKS=""; pflicht_ausser_urteil 5; pruefe "keine Auskunft von GitHub ist kein Freibrief" "$?" "1"
VP="Vorprobe Node 26 6/6${TAB}fail${TAB}9m${TAB}https://x/runs/9/job/1\n"
ST='Mutation ${{ matrix.teil }}/${{ strategy.job-total }}'"${TAB}fail${TAB}0${TAB}https://x/runs/9/job/3\n"
CHECKS="$PASSALLE$VP$ST"; pflicht_ausser_urteil 5; pruefe "rote freiwillige Vorprobe und rotes Überbleibsel eines abgebrochenen Laufs (Name mit unaufgelöster Matrix) halten nicht" "$?" "0"
CHECKS="$PASSALLE${VP}Vorprobe Node 25 1/6${TAB}pending${TAB}0${TAB}https://x/runs/9/job/2\n$FREI_ROT"; LOGTEXT="Es fehlt das KI-Urteil: ein Approve."; pflicht_ausser_urteil 5; pruefe "Vorprobe rot/offen plus nur fehlendes KI-Urteil: kein Halt" "$?" "0"
# A-WZN9ZN 26.11.: cwarten wertete gh pr checks' eigenen Exit-Code aus (1, sobald irgendein Check rot ist, auch die Freigabe-Prüfung, die erst durch das von PASS ausgelöste Approve grün wird, während andere Checks noch laufen) statt der Checks ohne die Freigabe-Prüfung zu bewerten (Halt "PR 6365: PASS, aber Checks weiter rot", Kette 6343, 26.11. 19:16). Die Stelle wird aus paket.sh gelesen, derselbe gh-Ersatz wie oben.
CWST=$(grep -oP 'O=\$\(gh pr checks \$1 -R sundartha/hermes 2>/dev/null\);.*?fi;' $S | head -1)
[ -n "$CWST" ] || { echo "ROT  cwarten-Stelle nicht in paket.sh gefunden"; exit 1; }
cw() { eval "$CWST"; echo $rc; }
CHECKS="${FREI_ROT}Tests 1/3${TAB}pending${TAB}0${TAB}https://x/runs/9/job/1\n"
pruefe "nur Freigabe-Prüfung rot, Rest wartet noch: cwarten wartet weiter" "$(cw 6365)" "8"
CHECKS="${FREI_ROT}Tests 1/3${TAB}pass${TAB}1m${TAB}https://x/runs/9/job/1\n"
pruefe "nur Freigabe-Prüfung rot, Rest ist fertig und grün: cwarten bleibt rot (Gesamtzustand wie gh)" "$(cw 6365)" "1"
CHECKS="${FREI_ROT}Tests 1/3${TAB}fail${TAB}1m${TAB}https://x/runs/9/job/1\n"
pruefe "ein anderer Check ist rot: cwarten bleibt rot" "$(cw 6365)" "1"
CHECKS="$PASSALLE"
pruefe "alles grün: cwarten ist grün" "$(cw 6365)" "0"
CHECKS="${PASSALLE}Vorprobe Node 26 6/6${TAB}fail${TAB}9m${TAB}https://x/runs/9/job/1\nVorprobe Node 25 1/6${TAB}pending${TAB}0${TAB}https://x/runs/9/job/2\n$ST"
pruefe "Vorprobe rot oder offen und Überbleibsel mit unaufgelöster Matrix: cwarten ist grün" "$(cw 6365)" "0"
CHECKS=""
pruefe "keine Auskunft von GitHub: cwarten bleibt rot" "$(cw 6365)" "1"
unset -f cw
# A-K5M3CC 26.11.: Der Aufruf nach PASS lautet `cwarten $PR ... || pflicht_ausser_urteil $PR || { halt }`; ist cwarten bei Freigabe rot/Rest grün nicht mehr grün (0), läuft die Kette weiter zu pflicht_ausser_urteil statt direkt zu freigeben.
CWFULL=$(grep -E '^cwarten\(\) \{' $S | sed 's/   # 17\.11\..*//')
[ -n "$CWFULL" ] || { echo "ROT  cwarten nicht in paket.sh gefunden"; exit 1; }
eval "$CWFULL"
phase() { :; }
CHECKS="${FREI_ROT}Tests 1/3${TAB}pass${TAB}1m${TAB}https://x/runs/9/job/1\n"
PFLAUFGERUFEN=0
pflicht_ausser_urteil() { PFLAUFGERUFEN=1; return 0; }
cwarten 6365 > /dev/null 2>&1 || pflicht_ausser_urteil 6365
pruefe "Freigabe rot, Rest grün: Aufrufkette laeuft weiter zu pflicht_ausser_urteil" "$PFLAUFGERUFEN" "1"
unset -f phase cwarten; eval "$PFL"
CHECKS=""; pflicht_ausser_urteil 5
pruefe "leere gh-Antwort: PAU_GRUND ist FEHLER, nicht ROT oder PENDING (A-TGA9A5-Nachbesserung 26.11.)" "$PAU_GRUND" "FEHLER"
# A-DXDZU8 26.11.: Ein abgelaufenes oder leeres Log ($G leer, z. B. nach Ablauf) gab bisher sofort "fail" zurück und hielt die Kette im Deadlock ("PASS, aber Checks weiter rot"), obwohl die Freigabe-Prüfung erst durch das von PASS ausgelöste Approve grün werden kann. Jetzt wird der Lauf einmal je Kopf (Lauf-ID) neu gestartet und auf ein lesbares Log gewartet, erst dann wie bisher entschieden.
PAKET_URTEIL_WARTE=0; LOG=$T/urteil; mkdir -p $LOG
rerunids() { tr '\n' ' ' < $T/rerun.ids 2>/dev/null; }
CHECKS="$PASSALLE$FREI_ROT"
rm -f $T/rvn.count $T/rerun.ids; LEER_BIS=1; LOGTEXT="Es fehlt das KI-Urteil: ein Approve."
pflicht_ausser_urteil 5; pruefe "leeres Log: einmal neu gestartet, danach wie gewohnt kein Halt" "$?|$(rerunids)" "0|77 "
rm -f $T/rvn.count $T/rerun.ids $LOG/neulog.txt; LEER_BIS=1; LOGTEXT="x.js: Prüfregel auf Branch paket/a. Es fehlt das KI-Urteil."
pflicht_ausser_urteil 5; pruefe "leeres Log, nach dem Neustart ein Prüfregel-Befund: Halt bleibt" "$?" "1"
rm -f $T/rvn.count $T/rerun.ids $LOG/neulog.txt; LEER_BIS=99; LOGTEXT="Es fehlt das KI-Urteil: ein Approve."
pflicht_ausser_urteil 5; pruefe "Log bleibt leer: Halt, kein Deadlock-Freibrief" "$?" "1"
rm -f $T/rvn.count $T/rerun.ids; LEER_BIS=99
pflicht_ausser_urteil 5; pruefe "derselbe Kopf wird nicht zweimal neu gestartet" "$?|$(rerunids)" "1|"
unset -f gh
pruefe "cwarten kommt vor der Ausnahme für das KI-Urteil" "$(grep -c 'cwarten \$PR > /dev/null 2>&1 || pflicht_ausser_urteil \$PR ||' $S)" "1"
pruefe "freigeben wartet nach dem Approve auf die grüne Freigabe-Prüfung" "$(grep -E '^freigeben\(\)' $S | grep -cF 'exit 1; }; urteil_gruen $1;')" "1"
# A-TGA9A5 26.11.: Merge-Warten lief über 60 Runden (je Runde mehrere gh/API-Aufrufe plus sleep 60), damit länger als die zugesagten 60 Min. (6183, 6344, früher 5927 standen 1,5 h+); es gab keinen Halt dafür, dass der PR-Kopf kein Approve hat oder ein Pflicht-Check außer der Freigabe-Prüfung rot ist. Jetzt läuft die Frist per Wanduhr ($SECONDS) und etwa alle 5 Min. prüft eine reine Funktion (merge_entscheidung), ob gehalten, freigegeben, neu gestartet oder weitergewartet wird.
pruefe "Merge-Warten zählt keine Runden mehr (seq 1 60)" "$(grep -c 'for _ in \$(seq 1 60)' $S)" "0"
pruefe "Merge-Warten läuft per Wanduhr (SECONDS) mit der zugesagten 60-Minuten-Frist" "$(grep -c 'phase merge "PR \$PR" 3600; MWT=\$SECONDS; MWLETZT=\$SECONDS; while (( SECONDS - MWT < 3600 ))' $S)" "1"
pruefe "etwa alle 5 Min. (300 s), nicht jede Runde, wird der Kopf geprüft" "$(grep -c 'SECONDS - MWLETZT >= 300' $S)" "1"
MENT=$(sed -n '/^merge_entscheidung() {/,/^}$/p' $S); [ -n "$MENT" ] || { echo "ROT  merge_entscheidung nicht in paket.sh gefunden"; exit 1; }; eval "$MENT"
pruefe "Approve da, nichts rot: weiter warten" "$(merge_entscheidung 1 "" 0)" "WEITER"
pruefe "Approve da, nichts rot, PASS da: weiter warten (schon freigegeben, nicht nochmal)" "$(merge_entscheidung 1 "" 1)" "WEITER"
pruefe "kein Approve, kein PASS: Halt mit Grund" "$(merge_entscheidung 0 "" 0)" "HALT:kein Approve auf dem aktuellen Kopf"
pruefe "kein Approve, aber gültiges PASS: freigeben statt warten" "$(merge_entscheidung 0 "" 1)" "FREIGEBEN"
pruefe "Freigabe-Prüfung rot, kein Approve: Halt mit eigenem Grund" "$(merge_entscheidung 0 "ROT:Freigabe-Prüfung" 0)" "HALT:Pflicht-Check außer Freigabe-Prüfung rot"
pruefe "Freigabe-Prüfung rot, auch mit PASS aber ohne Approve: trotzdem Halt (nicht freigeben)" "$(merge_entscheidung 0 "ROT:Freigabe-Prüfung" 1)" "HALT:Pflicht-Check außer Freigabe-Prüfung rot"
pruefe "Freigabe-Prüfung rot, Approve vorhanden: rote_neu statt Halt" "$(merge_entscheidung 1 "ROT:Freigabe-Prüfung" 0)" "ROTE_NEU"
pruefe "Freigabe-Prüfung rot, Approve und PASS vorhanden: trotzdem rote_neu statt Halt" "$(merge_entscheidung 1 "ROT:Freigabe-Prüfung" 1)" "ROTE_NEU"
pruefe "CI rot, Approve vorhanden: wie Freigabe-Prüfung rote_neu statt Halt" "$(merge_entscheidung 1 "ROT:CI" 0)" "ROTE_NEU"
# Nachbesserung A-TGA9A5 26.11. (Prüferurteil FAIL zu PR 6388): ein echter anderer Pflicht-Check (nicht Freigabe-Prüfung/CI, nicht pending) bleibt auch mit Approve ein Halt, statt für immer rote_neu zu bleiben (Befund 2 des Urteils); pending zählt dabei nie als rot (Befund 3); eine leere/fehlgeschlagene gh-Antwort (FEHLER) löst in merge_entscheidung selbst nie einen eigenen Halt-Grund aus, das Zweimal-Messen dafür sitzt an der Aufrufstelle (Befund 1).
pruefe "echter anderer Pflicht-Check rot, Approve vorhanden: trotzdem Halt, nicht rote_neu" "$(merge_entscheidung 1 "ROT:Tests" 0)" "HALT:Pflicht-Check rot (Tests)"
pruefe "echter anderer Pflicht-Check rot, kein Approve: Halt nennt den Checknamen" "$(merge_entscheidung 0 "ROT:Tests" 0)" "HALT:Pflicht-Check rot (Tests)"
pruefe "pending (kein Approve): kein Halt wegen 'rot', nur der normale kein-Approve-Halt" "$(merge_entscheidung 0 "PENDING" 0)" "HALT:kein Approve auf dem aktuellen Kopf"
pruefe "pending, Approve vorhanden: weiter warten, kein Neustart, kein Halt" "$(merge_entscheidung 1 "PENDING" 0)" "WEITER"
pruefe "leere/fehlgeschlagene gh-Antwort (FEHLER), Approve vorhanden: weiter warten" "$(merge_entscheidung 1 "FEHLER" 0)" "WEITER"
pruefe "leere/fehlgeschlagene gh-Antwort (FEHLER), kein Approve, aber PASS: trotzdem freigeben" "$(merge_entscheidung 0 "FEHLER" 1)" "FREIGEBEN"
# Verhaltenstest der eingebauten 5-Minuten-Prüfung selbst (Mocks für approve, pflicht_ausser_urteil, pass_auf_kopf, rote_neu, freigeben): die Stelle wird aus paket.sh gelesen, nicht nachgebaut.
PRUEF=$(sed -n '/^    if \[ "\$S" = OPEN \] && (( SECONDS - MWLETZT >= 300 )); then/,/^    fi$/p' $S); [ -n "$PRUEF" ] || { echo "ROT  5-Minuten-Prüfstelle nicht in paket.sh gefunden"; exit 1; }
pruefstelle() {   # $1 Approve 1/0, $2 pflicht_ausser_urteil-Rückgabe (0 fein, 1 Befund), $3 PASS 1/0, $4 Sekunden seit letzter Prüfung, $5 PAU_GRUND bei Befund (ROT:<Name>, PENDING oder FEHLER), $6 Ordner für mehrere Messungen hintereinander (leer = neue, isolierte erste Messung mit frischem Zähler)
  local D=${6:-$(mktemp -d)} FA=$1 FR=$2 FP=$3 FG=$5; LOG=$D; PR=9; PRK=kopfabc; S=OPEN; MWLETZT=$(( SECONDS - $4 ))
  rm -f $D/halt.txt $D/aufrufe.txt
  MWHALT=""; MWHALTN=0; [ -f $D/zaehler.txt ] && { MWHALT=$(sed -n 1p $D/zaehler.txt); MWHALTN=$(sed -n 2p $D/zaehler.txt); }
  approve() { return $(( FA == 1 ? 0 : 1 )); }; pflicht_ausser_urteil() { PAU_GRUND=$FG; return $FR; }; pass_auf_kopf() { return $(( FP == 1 ? 0 : 1 )); }
  rote_neu() { echo "rote_neu $1" >> $D/aufrufe.txt; }; freigeben() { echo "freigeben $1" >> $D/aufrufe.txt; }
  ( eval "$PRUEF"; print -r -- "$MWHALT"$'\n'"$MWHALTN" > $D/zaehler.txt ) 2>/dev/null
  if [ -s $D/halt.txt ]; then echo "halt: $(cat $D/halt.txt)"; elif [ -s $D/aufrufe.txt ]; then cat $D/aufrufe.txt; else echo "weiter"; fi
}
pruefe "Frist (5 Min.) noch nicht erreicht: keine Prüfung, einfach weiter" "$(pruefstelle 0 1 0 60 "ROT:Tests")" "weiter"
pruefe "Frist erreicht, kein Approve, aber PASS: freigeben statt warten" "$(pruefstelle 0 0 1 300)" "freigeben 9"
pruefe "Frist erreicht, Approve da, Freigabe-Prüfung-Befund: rote_neu statt Halt" "$(pruefstelle 1 1 0 300 "ROT:Freigabe-Prüfung")" "rote_neu 9"
pruefe "Frist erreicht, Approve da, alles grün: einfach weiter" "$(pruefstelle 1 0 0 300)" "weiter"
pruefe "Frist erreicht, Approve da, nur pending: weiter, kein Neustart, kein Halt" "$(pruefstelle 1 1 0 300 PENDING)" "weiter"
# Befund 1 des Urteils zu PR 6388: eine einzelne leere/fehlgeschlagene gh-Antwort (FEHLER) darf nie allein halten, auch wenn kein Approve da ist und sie damit wie ein Halt-Kandidat aussieht.
D1=$(mktemp -d)
pruefe "eine einzelne leere gh-Antwort ohne Approve hält NICHT (erste Messung, Zähler 1)" "$(pruefstelle 0 1 0 300 FEHLER $D1)" "weiter"
pruefe "danach wieder alles in Ordnung: kein Halt, Zähler wurde nicht fälschlich fortgeschrieben" "$(pruefstelle 1 0 0 300 "" $D1)" "weiter"
# Befund 2+3: ein echter anderer Pflicht-Check (nicht pending, nicht Freigabe-Prüfung/CI) hält mit Approve erst nach der zweiten übereinstimmenden Messung, mit Grund, der den Checknamen oder "Pflicht-Check rot" nennt.
D2=$(mktemp -d)
pruefe "Approve da, echter anderer Pflicht-Check rot: erste Messung hält noch nicht" "$(pruefstelle 1 1 0 300 "ROT:Tests" $D2)" "weiter"
pruefe "Approve da, derselbe rote Check ein zweites Mal (5 Min. später): jetzt Halt mit Checknamen" "$(pruefstelle 1 1 0 300 "ROT:Tests" $D2)" "halt: PR 9: Pflicht-Check rot (Tests) (Kopf kopfabc)"
# pending darf nie als "rot" zählen, auch nicht ohne Approve; es bleibt höchstens der normale kein-Approve-Halt (nach zwei Messungen), nie ein Halt-Text mit "rot".
D3=$(mktemp -d)
pruefe "kein Approve, nur pending: erste Messung hält noch nicht" "$(pruefstelle 0 1 0 300 PENDING $D3)" "weiter"
pruefe "kein Approve, pending bleibt: zweite Messung hält wegen fehlendem Approve, nicht wegen 'rot'" "$(pruefstelle 0 1 0 300 PENDING $D3)" "halt: PR 9: kein Approve auf dem aktuellen Kopf (Kopf kopfabc)"

# #6964: Einreihen ist eine neue Freigabe der Prüf-App (freigabe.yml, Job "Einreihen nach Freigabe" merkt Auto-Merge mit dem Workflow-Token vor); die Kette nutzt keinen gespeicherten Nutzer-Login mehr.
FRG=$(grep -E '^freigeben\(\) \{' $S | head -1); [ -n "$FRG" ] || { echo "ROT  freigeben nicht in paket.sh gefunden"; exit 1; }
freigeben_lauf() {   # $1 PR-Nummer, $2 Zahl der Lesungen von eingereiht, nach der der PR in der Queue steht (-1 = von Anfang an, 0 = nie)
  LOG=$(mktemp -d); QUEUE_AB=$2; LESUNGEN=0; : > $LOG/aufrufe.txt
  approve() { return 0; }; von_hand_heraus() { return 1; }; urteil_gruen() { :; }; pass_am_pr() { :; }; sleep() { :; }
  eingereiht() { LESUNGEN=$(( LESUNGEN + 1 )); [ "$QUEUE_AB" -ne 0 ] && [ $LESUNGEN -gt "$QUEUE_AB" ]; }
  aendert_workflows() { [ "$WORKFLOW_PR" = 1 ]; }
  freigabe_review() { echo "review $1 $2" >> $LOG/aufrufe.txt; }
  ( eval "$FRG"; freigeben "$1" ) 2>/dev/null
  [ -s $LOG/halt.txt ] && cat $LOG/halt.txt || echo "(kein Halt)"; cat $LOG/aufrufe.txt $LOG/nachgetragen.txt 2>/dev/null
}
pruefe "Queue-Platz erscheint nach dem Job: neue Freigabe der Prüf-App, kein Halt" "$(freigeben_lauf 6293 3 | tr '\n' '|')" "(kein Halt)|review 6293 Neue Freigabe zum Einreihen (von der Kette gesetzt)|PR 6293: Einreihen angestoßen|"
pruefe "Job reiht nicht ein: Halt 'Freigabe nicht ausgeführt'" "$(freigeben_lauf 6293 0 | head -1)" "Freigabe nicht ausgeführt (PR 6293)"
pruefe "PR ändert Workflow-Dateien: Halt mit Grund und PR-Nummer, keine Freigabe" "$(WORKFLOW_PR=1 freigeben_lauf 6293 3 | tr '\n' '|')" "Einreihen braucht einen Menschen: Merge when ready klicken (PR 6293), der Workflow-Token darf keine Workflow-Dateien einreihen|"
pruefe "einreihen_freigegebene und Wieder-Einreihen überspringen Workflow-PRs" "$(grep -c '! aendert_workflows' $S)" "2"
pruefe "PR schon in der Queue: keine zweite Freigabe" "$(freigeben_lauf 6293 -1 | tr '\n' '|')" "(kein Halt)|"
pruefe "paket.sh ruft nirgends gh als Nutzer-Login" "$(grep -c 'antonio *(\|antonio pr \|antonio api \|env -u GH_TOKEN' $S)" "0"
pruefe "Urteils-Label und Approve laufen über die Prüf-App" "$(grep -c 'pruefer_app api -X POST repos/sundartha/hermes/issues/\$PR/labels\|pruefer_app pr review' $S)" "2"
pruefe "freigabe.yml reiht nur nach Freigabe der Prüf-App auf dem Kopf ein" "$(grep -c "review.user.login == 'sundartha-pruefer\[bot\]' && github.event.review.commit_id == github.event.pull_request.head.sha" ${S:h}/../.github/workflows/freigabe.yml)" "1"

# Kette #6183/PR 6402, 26.11.: WARTET=<PR> auf einem offenen eigenen Zweig (paket/<ISSUE>-*) lief nie an, weil kein Prüfer draufwartete. Ist WA selbst ein solcher PR, läuft die Kette wie bei einem gemeldeten PR=<WA> weiter statt zu halten.
STELLE_WARTET=$(grep -oE 'WA=\$\(grep -oE .WARTET=\[0-9\]\+. \$LOG/bau-\$N\.log \| tail -1 \| cut -d= -f2\); if .*fi; fi' $S | head -1)
[ -n "$STELLE_WARTET" ] || { echo "ROT  WARTET-Stelle nicht in paket.sh gefunden"; exit 1; }
wa() { local D=$(mktemp -d); LOG=$D; N=1; ISSUE=6183; echo "$2" > $LOG/bau-1.log; ERGEBNIS=$1; local MOCK=$3; gh() { echo "$MOCK"; }
  ( eval "$STELLE_WARTET" 2>/dev/null; echo "ERGEBNIS=$ERGEBNIS" > $LOG/erg.txt ) 2>/dev/null
  echo "$(cat $LOG/erg.txt 2>/dev/null)|WA_FILE=$(cat $LOG/wartet-auf.txt 2>/dev/null)|HALT=$(cat $LOG/halt.txt 2>/dev/null)"; }
pruefe "WA ist offener PR auf eigenem Zweig: laeuft als PR weiter statt zu halten" "$(wa keiner "WARTET=6402" "paket/6183-foo")" "ERGEBNIS=6402|WA_FILE=|HALT="
pruefe "WA ist kein offener eigener Zweig (Issue, Vorgaenger, fremder PR): haelt wie bisher" "$(wa keiner "WARTET=6402" "")" "|WA_FILE=6402|HALT=wartet auf PR 6402 (Neustart danach von selbst, sobald #6402 geschlossen ist)"
pruefe "ist der Bau schon mit PR=<nummer> fertig, greift die WARTET-Pruefung gar nicht" "$(wa 5555 "PR=5555" "paket/6183-foo")" "ERGEBNIS=5555|WA_FILE=|HALT="
KU2=$(sed -n '/^konto_umzug() {/,/sleep 20; }$/p' $S)
[ -n "$KU2" ] || { echo "ROT  konto_umzug nicht in paket.sh gefunden"; exit 1; }
sleep() { :; }; APPU=/dev/null; LOG=$T/ku; mkdir -p $LOG; KULOG=$T/ku.aufrufe; : > $KULOG
kopf() { echo 256de60c953363f8ec35596801cdd4df874929b2; }
gitr() { echo "gitr $*" >> $KULOG; }
gh() { case "$*" in
  "pr view 6411 "*"headRefName"*) echo system/6183-6c ;;
  "api --paginate repos/sundartha/hermes/pulls/6411/files "*) case "${DATEIEN:-0}" in 0) echo docs/a.md ;; 1) echo src/x.ts ;; viele) seq -f "docs/d%g.md" 1 100; [ -z "${ABGEBROCHEN:-}" ] && echo src/x.ts; [ -z "${ABGEBROCHEN:-}" ] || return 1 ;; leer) ;; esac ;;
  "pr view 6411 "*"body"*) echo "Teil von #6183" ;;
  "pr view 6411 "*"title"*) echo "Paket 6183-6c" ;;
  "pr list "*"--head system/6183-6c-2 "*) ;;
  "pr list "*"--head paket/6183-6c "*) echo 6409 ;;
  "pr list "*"--head system/6183-6c "*) echo 6411 ;;
  "pr create "*) echo "$*" >> $KULOG; echo https://github.com/sundartha/hermes/pull/6500 ;;
  "pr close "*) echo "gh $*" >> $KULOG ;;
esac; }
eval "$KU2"; NEU=; konto_umzug 6411
pruefe "Antonios PR wird auf einen App-PR mit neuem system/-Zweig übernommen" "$NEU" "6500"
pruefe "derselbe Kopf geht auf den neuen Zweig" "$(grep -c 'push -q hermes 256de60c953363f8ec35596801cdd4df874929b2:refs/heads/system/6183-6c-2' $KULOG)" "1"
pruefe "der neue PR hat den neuen Zweig als Kopf" "$(grep -c 'pr create .*--head system/6183-6c-2' $KULOG)" "1"
pruefe "alter PR und paket/-Zwilling werden mit Verweis geschlossen" "$(grep 'pr close' $KULOG | grep -c 'Übernommen in #6500')" "2"
pruefe "paket.sh ruft konto_umzug statt zu halten, wenn der PR Antonio20045 gehört" "$(grep -c '\[ "\$A" = Antonio20045 \] && konto_umzug \$PR && PR=\$NEU' $S)" "1"
gh() { case "$*" in
  "pr view 6411 "*"headRefName"*) echo system/6183-6c ;;
  "api --paginate repos/sundartha/hermes/pulls/6411/files "*) case "${DATEIEN:-0}" in 0) echo docs/a.md ;; 1) echo src/x.ts ;; viele) seq -f "docs/d%g.md" 1 100; [ -z "${ABGEBROCHEN:-}" ] && echo src/x.ts; [ -z "${ABGEBROCHEN:-}" ] || return 1 ;; leer) ;; esac ;;
  "pr view 6411 "*"body"*) echo "Teil von #6183" ;;
  "pr view 6411 "*"title"*) echo "Paket 6183-6c" ;;
  "pr list "*"--head system/6183-6c-2 "*) echo 6500 ;;
  "pr list "*"--head paket/6183-6c "*) echo 6409 ;;
  "pr list "*"--head system/6183-6c "*) echo 6411 ;;
  "pr create "*) echo "$*" >> $KULOG ;;
  "pr close "*) echo "gh $*" >> $KULOG ;;
esac; }
: > $KULOG; NEU=; konto_umzug 6411
pruefe "Ziel-PR liegt schon vor: er wird weiterverwendet" "$NEU" "6500"
pruefe "Ziel-PR liegt schon vor: weder Push noch neuer PR" "$(grep -c 'push\|pr create' $KULOG)" "0"
pruefe "Ziel-PR liegt schon vor: der Ziel-PR bleibt offen" "$(grep -c 'pr close 6500' $KULOG)" "0"
DATEIEN=1; : > $KULOG; NEU=; konto_umzug 6411; RC=$?
pruefe "PR mit Änderung unter src/ wird nicht auf die App übernommen" "$RC|$NEU|$(grep -c 'push\|pr create\|pr close' $KULOG)" "1||0"
DATEIEN=viele; : > $KULOG; NEU=; konto_umzug 6411; RC=$?
pruefe "PR mit mehr als 100 Dateien und src/ erst nach der ersten Seite wird nicht umgezogen" "$RC|$NEU|$(grep -c 'push\|pr create\|pr close' $KULOG)" "1||0"
ABGEBROCHEN=1; : > $KULOG; NEU=; konto_umzug 6411; RC=$?
pruefe "scheitert der Abruf der Dateiliste mitten in den Seiten, zieht der PR nicht um" "$RC|$NEU|$(grep -c 'push\|pr create\|pr close' $KULOG)" "1||0"
unset ABGEBROCHEN
DATEIEN=leer; : > $KULOG; NEU=; konto_umzug 6411; RC=$?
pruefe "leere Dateiliste zieht nicht um" "$RC|$NEU|$(grep -c 'push\|pr create\|pr close' $KULOG)" "1||0"
unset DATEIEN
gitr() { git -C "$REPO" "$@"; }; LOG=$T/kv; mkdir -p $LOG; : > $LOG/nachgetragen.txt
git -C $REPO worktree add -q $T/wt-b -b paket/6174-begriffe >/dev/null; git -C $REPO worktree add -q $T/wt-b2 -b paket/6174-begriffe-2 >/dev/null
W1=$(cd $T/wt-b && pwd -P); W2=$(cd $T/wt-b2 && pwd -P)
pruefe "paket/<name>-2 findet den eigenen Worktree, nicht den ohne -2" "$(kopie_von paket/6174-begriffe-2)" "$W2"
pruefe "system/<name>-2 ohne Umzugs-Eintrag findet den eigenen Worktree" "$(kopie_von system/6174-begriffe-2)" "$W2"
git -C $REPO worktree remove --force $T/wt-b2; git -C $REPO branch -q -D paket/6174-begriffe-2
pruefe "ohne Umzugs-Eintrag fällt -2 nie auf den Worktree ohne -2 zurück" "$(kopie_von system/6174-begriffe-2)" ""
echo "PR 9: unter Antonios Konto, übernommen auf system/6174-begriffe-2 als #9" >> $LOG/nachgetragen.txt
pruefe "mit Umzugs-Eintrag findet system/<name>-2 den Worktree ohne -2" "$(kopie_von system/6174-begriffe-2)" "$W1"
GRUNDF=$(grep -E '^grund\(\) \{' $S | sed 's/   # festes Kennwort.*//')
[ -n "$GRUNDF" ] || { echo "ROT  grund nicht in paket.sh gefunden"; exit 1; }
eval "$GRUNDF"
pruefe "Halt 'nicht gemergt nach' hat ein eigenes Kennwort" "$(grund 'PR 7: nicht gemergt nach 30 Min.')" "nicht-gemergt"
pruefe "Halt 'Pflicht-Checks nicht ausgelöst' hat ein eigenes Kennwort" "$(grund 'PR 7: Pflicht-Checks auf Kopf abc nicht ausgelöst')" "checks-nicht-ausgeloest"
pruefe "Halt 'Nachbesserungsgrenze' hat ein eigenes Kennwort" "$(grund 'PR 7: Nachbesserungsgrenze erreicht')" "nachbesserungsgrenze"
pruefe "Halt 'Freigabe nicht ausgeführt' hat ein eigenes Kennwort" "$(grund 'PR 7: Freigabe nicht ausgeführt')" "freigabe-fehlt"
pruefe "Halt 'Bau ohne PR-Nummer' hat ein eigenes Kennwort" "$(grund 'Bau ohne PR-Nummer')" "bau-ohne-pr"
pruefe "Halt 'unverändertem Kopf' hat ein eigenes Kennwort" "$(grund 'PR 7: Prüfer mit unverändertem Kopf')" "ohne-fortschritt"
pruefe "Halt 'Rebase ohne neuen Stand' hat ein eigenes Kennwort" "$(grund 'PR 7: Rebase ohne neuen Stand')" "ohne-fortschritt"
pruefe "Halt 'URSACHE:' hat ein eigenes Kennwort" "$(grund 'URSACHE: Test rot')" "ursache-genannt"
pruefe "Halt mit genannter Ursache hat ein eigenes Kennwort" "$(grund 'Nächster Schritt: Die genannte Ursache beheben (Plan)')" "ursache-genannt"
pruefe "mensch bleibt mensch" "$(grund 'MENSCH: Entscheidung')" "mensch"
pruefe "sechster Start bleibt startgrenze" "$(grund 'sechster Start')" "startgrenze"
pruefe "Halt nach drei Selbstneustarts hat ein eigenes Kennwort" "$(grund 'Kein Mensch nötig: Die Kette hat sich dreimal selbst neu gestartet (Kennwort sonst 3), der Grund bleibt.')" "neustarts-aufgebraucht"
pruefe "Halt 'Plan-Nachtrag nicht umgesetzt' hat ein eigenes Kennwort" "$(grund 'Bau hat den letzten Plan-Nachtrag nicht umgesetzt (PR-Kopf seit dem Nachtrag unverändert)')" "nachtrag-nicht-umgesetzt"
pruefe "unbekannter Halt bleibt sonst" "$(grund 'etwas ganz anderes')" "sonst"
PHF=$(grep -E '^phase\(\) \{' $S | sed 's/   # LAGE-1115.*//')
[ -n "$PHF" ] || { echo "ROT  phase nicht in paket.sh gefunden"; exit 1; }
eval "$PHF"; LOG=$T/verl; mkdir -p $LOG
phase ci "PR 5" 60; phase halt "sonst: PR 5 haengt" 0
pruefe "phase haengt jeden Wechsel mit Zeit und Grund an verlauf.txt" "$(cut -d' ' -f2- $LOG/verlauf.txt | tr '\n' '|')" "ci PR 5|halt sonst: PR 5 haengt|"
pruefe "Zeit in verlauf.txt ist eine Epoche" "$(cut -d' ' -f1 $LOG/verlauf.txt | grep -cE '^[0-9]{10}$')" "2"
LOG=$T/verl-weg; phase ci "PR 6" 0
pruefe "Schreibfehler im Verlauf bricht phase nie ab" "$?" "0"
LOG=$T/verl-ordner; mkdir -p $LOG/verlauf.txt; phase ci "PR 6" 0; RC=$?
pruefe "nur verlauf.txt nicht beschreibbar: phase liefert 0 und schreibt die neue Phase" "$RC|$(grep -c '"phase":"ci".*"wartet_auf":"PR 6"' $LOG/phase)" "0|1"
HBF=$(grep -E '^halt_behandeln\(\) \{' $S)
[ -n "$HBF" ] || { echo "ROT  halt_behandeln nicht in paket.sh gefunden"; exit 1; }
eval "$HBF"; LOG=$T/hb; mkdir -p $LOG; echo "PR 7: nicht gemergt nach 30 Min." > $LOG/halt.txt
entscheiden() { return 1; }; selbstneustart() { return 1; }; naechster() { echo weiter; }; melden() { :; }
halt_behandeln
pruefe "halt_behandeln schreibt das Kennwort in die Phase" "$(tail -1 $LOG/verlauf.txt | cut -d' ' -f2-)" "halt nicht-gemergt: PR 7: nicht gemergt nach 30 Min."
hbgrund() { LOG=$T/hb-$1; rm -rf $LOG; mkdir -p $LOG; echo "$2" > $LOG/halt.txt; local i; for i in {1..$4}; do echo "$3 1" >> $LOG/halt-neustarts.txt; done; halt_behandeln; cat $LOG/halt-grund.txt; }
pruefe "dreimal nicht-gemergt aufgebraucht steht als neustarts-aufgebraucht in halt-grund.txt" "$(hbgrund a 'PR 7: nicht gemergt nach 30 Min.' nicht-gemergt 3)" "neustarts-aufgebraucht"
pruefe "dreimal sonst aufgebraucht steht als neustarts-aufgebraucht in halt-grund.txt" "$(hbgrund b 'Irgendwas' sonst 3)" "neustarts-aufgebraucht"
pruefe "zwei Neustarts nicht-gemergt behalten das Kennwort" "$(hbgrund c 'PR 7: nicht gemergt nach 30 Min.' nicht-gemergt 2)" "nicht-gemergt"
pruefe "zwei Neustarts sonst behalten das Kennwort" "$(hbgrund d 'Irgendwas' sonst 2)" "sonst"
pruefe "mensch behaelt das Kennwort auch nach dreimal" "$(hbgrund e 'MENSCH: Frage' mensch 3)" "mensch"
pruefe "startgrenze behaelt das Kennwort auch nach dreimal" "$(hbgrund f 'sechster Start' startgrenze 3)" "startgrenze"
pruefe "wartet-pr behaelt das Kennwort auch nach dreimal" "$(hbgrund g 'wartet auf PR 9' wartet-pr 3)" "wartet-pr"
SNF=$(sed -n '/^selbstneustart() {/,/^}/p' $S | sed 's/   # wartet-auf.txt weg.*//')
pruefe "selbstneustart steht in paket.sh" "$([ -n "$SNF" ] && echo ja)" "ja"
eval "$SNF"; phase() { :; }
LOG=$T/hb-echt; rm -rf $LOG; mkdir -p $LOG; echo "Irgendwas" > $LOG/halt.txt; printf 'sonst 1\nsonst 1\nsonst 1\n' > $LOG/halt-neustarts.txt
halt_behandeln
pruefe "nach dreimal sonst startet das echte selbstneustart nicht mehr und die Zeilen bleiben bei drei" "$(wc -l < $LOG/halt-neustarts.txt | tr -d ' ')|$(cat $LOG/halt-grund.txt)" "3|neustarts-aufgebraucht"
NSF=$(sed -n '/^naechster() {/,/esac; }$/p' $S)
pruefe "naechster steht in paket.sh" "$([ -n "$NSF" ] && echo ja)" "ja"
eval "$NSF"; melden() { echo "$2" > $LOG/gemeldet.txt; }
hbschritt() { hbgrund $1 "$2" $3 3 > /dev/null; echo "$(sed -n 's/^Nächster Schritt:.*(Kennwort \([^,]*\),.*/\1/p' $LOG/halt.txt)|$(sed -n 's/.*(Kennwort \([^,]*\),.*/\1/p' $LOG/gemeldet.txt)"; }
pruefe "nach dreimal nicht-gemergt nennen halt.txt und Meldung das verbrauchte Kennwort" "$(hbschritt h 'PR 7: nicht gemergt nach 30 Min.' nicht-gemergt)" "nicht-gemergt|nicht-gemergt"
pruefe "nach dreimal sonst nennen halt.txt und Meldung das verbrauchte Kennwort" "$(hbschritt i 'Irgendwas' sonst)" "sonst|sonst"
# 6516 Häppchen 2: eine stehende Kette (kein Prozess, nicht fertig, nicht abgelegt, Phase älter als Regel anstoss_min) wird mit paket-start angestoßen; mensch und startgrenze nie; je Grund und Häppchen höchstens anstoss_max Anstöße; jeder Anstoß steht in verlauf.txt. Die Stellen werden aus paket.sh gelesen.
REGF=$(sed -n '/^regel() {/,/^}$/p' $S); GRF=$(grep -E '^grund\(\) \{' $S); ANF=$(sed -n '/^anstoss_eine() {/,/^}$/p' $S)
pruefe "anstoss_eine, regel und grund stehen in paket.sh" "$([ -n "$REGF" ] && [ -n "$GRF" ] && [ -n "$ANF" ] && echo ja)" "ja"
eval "$REGF"; eval "$GRF"; eval "$ANF"
REGELN=$T/regeln-anstoss; printf 'anstoss_min 30\nanstoss_max 3\nbahnen_alt_tage 14\n' > $REGELN; KETTEN=$T/ketten-anstoss; mkdir -p $KETTEN
PAKET_START=$T/start-mock.sh; printf '#!/bin/sh\necho "$1" >> %s/gestartet.txt\n' $T > $PAKET_START; chmod +x $PAKET_START
pgrep() { return 1; }
bahn() { local D=$KETTEN/paket-$1; rm -rf $D; mkdir -p $D; printf '{"phase":"%s","seit":0,"wartet_auf":"","frist":null,"pid":1}' $2 > $D/phase; touch -d "$3 minutes ago" $D/phase; [ -n "$4" ] && echo "$4" > $D/halt.txt; return 0; }
anstosse() { rm -f $T/gestartet.txt; anstoss_eine $KETTEN/paket-$1; cat $T/gestartet.txt 2>/dev/null | tr '\n' ' '; }
bahn 11 halt 45 "PR 7: nicht gemergt nach 30 Min."
pruefe "stehende Kette mit nicht-gemergt wird angestossen" "$(anstosse 11)" "11 "
pruefe "Anstoss steht mit Zeit und Grund in verlauf.txt" "$(cut -d' ' -f2-3 $KETTEN/paket-11/verlauf.txt)" "anstoss nicht-gemergt"
pruefe "Zeit des Anstosses ist eine Epoche" "$(cut -d' ' -f1 $KETTEN/paket-11/verlauf.txt | grep -cE '^[0-9]{10}$')" "1"
pruefe "ohne neue Phase kein zweiter Anstoss" "$(anstosse 11)" ""
bahn 12 halt 45 "PR 7: nicht gemergt nach 30 Min."; printf 'nicht-gemergt 1\nnicht-gemergt 1\n' > $KETTEN/paket-12/anstoss.txt; touch -d "50 minutes ago" $KETTEN/paket-12/anstoss.txt
pruefe "dritter Anstoss ohne Fortschritt noch erlaubt" "$(anstosse 12)" "12 "
bahn 13 halt 45 "PR 7: nicht gemergt nach 30 Min."; printf 'nicht-gemergt 1\nnicht-gemergt 1\nnicht-gemergt 1\n' > $KETTEN/paket-13/anstoss.txt; touch -d "50 minutes ago" $KETTEN/paket-13/anstoss.txt
pruefe "nach anstoss_max ohne Fortschritt kein Anstoss mehr" "$(anstosse 13)" ""
echo "PR 5 gemergt" > $KETTEN/paket-13/gemergt.txt
pruefe "ein gemergtes Haeppchen gibt neue Anstoesse frei" "$(anstosse 13)" "13 "
bahn 14 halt 45 "MENSCH: Geld"
pruefe "Halt mit Kennwort mensch wird nicht angestossen" "$(anstosse 14)" ""
bahn 15 halt 45 "Kette hat den sechsten Start ohne Merge: sechster Start"
pruefe "Halt mit Kennwort startgrenze wird nicht angestossen" "$(anstosse 15)" ""
bahn 16 halt 20 "PR 7: nicht gemergt nach 30 Min."
pruefe "Phase juenger als anstoss_min wird nicht angestossen" "$(anstosse 16)" ""
bahn 17 halt 45 "PR 7: nicht gemergt nach 30 Min."; echo "$(date -u +%FT%TZ) erledigt" > $KETTEN/paket-17/abgelegt.txt
pruefe "abgelegte Bahn wird nicht angestossen" "$(anstosse 17)" ""
bahn 18 halt $((15 * 1440 + 5)) "PR 7: nicht gemergt nach 30 Min."
pruefe "Bahn aelter als bahnen_alt_tage wird nicht angestossen" "$(anstosse 18)" ""
bahn 19 fertig 45 ""
pruefe "fertige Bahn wird nicht angestossen" "$(anstosse 19)" ""
bahn 20 halt 45 "PR 7: nicht gemergt nach 30 Min."; pgrep() { return 0; }
pruefe "laufende Kette wird nicht angestossen" "$(anstosse 20)" ""
pgrep() { return 1; }
bahn 21 ci 45 ""
pruefe "in anderer Phase stehengeblieben wird angestossen" "$(anstosse 21)" "21 "
pruefe "Grund steht in verlauf.txt der stehengebliebenen Bahn" "$(cut -d' ' -f2-3 $KETTEN/paket-21/verlauf.txt)" "anstoss stehen-geblieben"
bahn 22 halt 45 "MENSCH: Geld"; echo mensch > $KETTEN/paket-22/halt-grund.txt; echo "Nächster Schritt: Antonio fragen" >> $KETTEN/paket-22/halt.txt
pruefe "mensch nach halt_behandeln wird nicht angestossen" "$(anstosse 22)" ""
bahn 23 halt 45 "Kette hat den sechsten Start ohne Merge: sechster Start"; echo startgrenze > $KETTEN/paket-23/halt-grund.txt; echo "Nächster Schritt: Start pruefen" >> $KETTEN/paket-23/halt.txt
pruefe "startgrenze nach halt_behandeln wird nicht angestossen" "$(anstosse 23)" ""
bahn 24 halt 45 "PR 7: nicht gemergt nach 30 Min."; echo nicht-gemergt > $KETTEN/paket-24/halt-grund.txt; echo "Nächster Schritt: PR ansehen" >> $KETTEN/paket-24/halt.txt
pruefe "nicht-gemergt nach halt_behandeln wird angestossen" "$(anstosse 24)" "24 "
pruefe "Grund nach halt_behandeln steht in verlauf.txt" "$(cut -d' ' -f2-3 $KETTEN/paket-24/verlauf.txt)" "anstoss nicht-gemergt"
bahn 25 halt 45 "MENSCH: Geld"; echo "Nächster Schritt: Antonio fragen" >> $KETTEN/paket-25/halt.txt
pruefe "mensch ohne halt-grund.txt wird nicht angestossen" "$(anstosse 25)" ""
AKT=$(awk '/^aktuell\(\) \{/{p=1} p{print} p&&/rebase\.txt; \}$/{exit}' $S)
[ -n "$AKT" ] || { echo "ROT  aktuell nicht in paket.sh gefunden"; exit 1; }
eval "$AKT"
akt() { LOG=$(mktemp -d); APPU=$LOG/app.sh; : > $APPU; touch $LOG/rebase.txt $LOG/rebase-fehler.txt $LOG/graphql.txt; GQ=$1; BEHIND=$2; kopf() { printf '%040d\n' 7; }; sleep() { :; }
  gh() { case "$*" in "pr view"*) echo NODEID;; "api graphql"*) echo "$*" >> $LOG/graphql.txt; [ "$GQ" = ok ] && echo '{}' || { echo "Resource not accessible by integration"; return 1; };; "api repos"*) echo $BEHIND;; esac; }
  aktuell 9 > $LOG/aus.txt 2>&1; echo "$? $(grep -c REBASE $LOG/graphql.txt) $(cat $LOG/rebase.txt | wc -l | tr -d ' ') $(grep -c 'Resource not accessible' $LOG/rebase-fehler.txt)"; }
pruefe "PR hinter master wird per GraphQL rebased und der neue Kopf vermerkt" "$(akt ok 20)" "0 1 1 0"
pruefe "scheiternder Rebase steht im Log und liefert 1" "$(akt fail 20)" "1 1 0 1"
pruefe "PR nicht hinter master wird nicht angefasst" "$(akt ok 0)" "1 0 0 0"
SKIP=$(grep -o 'if \[ -n "\$PR" \] && prj \$PR.*\[ -z "\$CIROT" \] && ! aktuell \$PR; }; then' $S | head -1)
[ -n "$SKIP" ] || { echo "ROT  Skip-Bedingung nicht in paket.sh gefunden"; exit 1; }
skip() { PR=9; PRS=OPEN; PRK=k; CIROT=; LOG=$T/skip.log; mkdir -p $LOG; touch $LOG/.start; prj() { :; }; pass_auf_kopf() { return 0; }; ci_lage() { echo gruen; }; aktuell() { return $1; }; AK=$1; aktuell() { return $AK; }
  eval "$SKIP echo skip; else echo bau; fi"; }
pruefe "PASS-PR hinter master: erst rebasen, nicht ueberspringen" "$(skip 0)" "bau"
pruefe "PASS-PR auf aktuellem master wird uebersprungen" "$(skip 1)" "skip"
unset -f pgrep
# PR 6605 29.11.: ein von Hand herausgenommener PR wird nicht wieder eingereiht; ein Queue-Abwurf durch roten Lauf und ein Mensch, der danach selbst einreiht, schon. Die Funktion wird aus paket.sh gelesen, gh liefert das letzte Queue-Ereignis aus einer Vorgabe.
HAND=$(grep -E '^von_hand_heraus\(\) \{' $S | head -1 | sed 's/   # letztes Queue.*//')
[ -n "$HAND" ] || { echo "ROT  von_hand_heraus nicht in paket.sh gefunden"; exit 1; }
eval "$HAND"; gh() { local q; while [ $# -gt 0 ]; do [ "$1" = --jq ] && q=$2; shift; done; print -r -- "$EREIGNIS" | jq -r "$q"; }
hand() { EREIGNIS="{\"data\":{\"repository\":{\"pullRequest\":{\"timelineItems\":{\"nodes\":[$1]}}}}}"; von_hand_heraus 1 && echo hand || echo weiter; }
pruefe "von Hand herausgenommen: nicht wieder einreihen" "$(hand '{"__typename":"RemovedFromMergeQueueEvent","reason":"manual"}')" "hand"
pruefe "durch roten Queue-Lauf herausgefallen: weiter einreihen" "$(hand '{"__typename":"RemovedFromMergeQueueEvent","reason":"merge_group_checks_failed"}')" "weiter"
pruefe "danach von einem Menschen eingereiht: weiter" "$(hand '{"__typename":"AddedToMergeQueueEvent"}')" "weiter"
pruefe "nie in der Queue: weiter" "$(hand '')" "weiter"
pruefe "Merge-Schleife und Einreihen pruefen von_hand_heraus" "$(grep -c 'von_hand_heraus' $S)" "4"
unset -f gh gitr kopf sleep
pruefe "Rücklauf-Auftrag verbietet dem Bau den CI-Neustart" "$(grep -cE 'sitzung bau-\$N-ruecklauf-\$R .*CI-Jobs startet die Kette neu, nie der Bau\.' $S)" "1"
pruefe "Bau- und Rücklauf-Auftrag tragen die PR-Text-Regel" "$(grep -cE 'sitzung bau-\$N(-ruecklauf-\$R)? "\$KEINPLAN \$PRTEXT ' $S)" "2"
# PR-Text: der Agent legt $LOG/pr-text-<PR>.json ab, die Kette setzt ihn per PATCH (Probelauf 3374, PR 6557). Die Funktion wird aus paket.sh gelesen.
PT=$(grep -E '^prtext_setzen\(\) \{' $S | sed 's/   # PR-Text ändern.*//'); [ -n "$PT" ] || { echo "ROT  prtext_setzen nicht in paket.sh gefunden"; exit 1; }
eval "$PT"; LOG=$T/ptlog; mkdir -p $LOG; kopie_von() { echo ""; }
gh() { echo "$*" >> $T/ghproto; case "$*" in *"-X PATCH"*) cp "${@: -3:1}" $T/gesendet 2>/dev/null; for a in "$@"; do [ "$v" = --input ] && cp "$a" $T/gesendet; v=$a; done; echo https://github.com/sundartha/hermes/pull/7;; *) echo paket/1-x;; esac; }
echo '{"title":"Paket 1 neu","body":"Teil von #1 neuer Text"}' > $LOG/pr-text-7.json; : > $T/ghproto
pt() ( prtext_setzen "$1" ) ; pt 7 > /dev/null 2>&1; rc=$?
pruefe "gueltiger PR-Text wird per PATCH gesetzt" "$(grep -c 'api -X PATCH repos/sundartha/hermes/pulls/7 --input' $T/ghproto)$(jq -r .body $T/gesendet)" "1Teil von #1 neuer Text"
pruefe "gesetzte Datei ist abgelegt" "$(ls $LOG | grep -c 'pr-text-7.json.gesetzt')$(ls $LOG | grep -c '^pr-text-7.json$')" "10"
echo '{"title":"Neu","body":"Teil von #1"}' > $LOG/pr-text-8.json; : > $T/ghproto; ( prtext_setzen 8 ) > /dev/null 2>&1; rc=$?
pruefe "falscher Titel: kein PATCH, die Kette haelt" "$(grep -c PATCH $T/ghproto) rc=$rc $(grep -c 'nicht gesetzt' $LOG/halt.txt)" "0 rc=1 1"
# #7125: der Job "Einreihen nach Freigabe" übergibt PRs mit Workflow-Dateien an den Menschen, statt am Workflow-Token rot zu werden; der Schritt wird aus freigabe.yml gelesen, gh ist ein Ersatz im Suchpfad.
FRY=${S:h:h}/.github/workflows/freigabe.yml
EINREIHEN_SCHRITT=$(sed -n '/Auto-Merge vormerken/,$p' $FRY | sed -n '/run: |/,$p' | sed '1d; s/^          //')
[ -n "$EINREIHEN_SCHRITT" ] || { echo "ROT  Einreihen-Schritt nicht in freigabe.yml gefunden"; exit 1; }
GHBIN=$T/ghbin; mkdir -p $GHBIN
cat > $GHBIN/gh <<'GHEOF'
#!/bin/sh
echo "$*" >> "$GHPROTO"
case "$*" in
  "api --paginate repos/sundartha/hermes/pulls/77/files "*) [ "$GHDATEIEN" = FEHLER ] && exit 1; printf '%s\n' $GHDATEIEN ;;
  "pr merge "*) : ;;
esac
GHEOF
chmod +x $GHBIN/gh
einreihen_lauf() {   # $1 Dateien des PR (Leerzeichen getrennt) oder FEHLER
  GHPROTO=$T/ghproto-einreihen; : > $GHPROTO
  AUS=$(PATH=$GHBIN:$PATH GHPROTO=$GHPROTO GHDATEIEN="$1" PR=77 REPO=sundartha/hermes bash --noprofile --norc -eo pipefail -c "$EINREIHEN_SCHRITT" 2>&1); RC=$?
  echo "rc=$RC merge=$(grep -c '^pr merge' $GHPROTO) $AUS"
}
pruefe "PR ändert Workflow-Datei: kein Merge, grün, Meldung für den Menschen" "$(einreihen_lauf 'src/a.ts .github/workflows/ci.yml')" "rc=0 merge=0 ::notice::PR 77 ändert .github/workflows/: Einreihen braucht einen Menschen (Merge when ready)"
pruefe "PR ohne Workflow-Dateien: gh pr merge ohne Strategie und ohne --auto" "$(einreihen_lauf 'src/a.ts docs/github/workflows/x.md'; grep '^pr merge' $GHPROTO)" "rc=0 merge=1 
pr merge 77 --repo sundartha/hermes"
pruefe "Dateiliste nicht lesbar: Job scheitert, kein Merge" "$(einreihen_lauf FEHLER)" "rc=1 merge=0 ::error::PR 77: Dateiliste nicht lesbar, Einreihen abgebrochen"
pruefe "freigabe.yml gibt dem Job keine neue Berechtigung" "$(sed -n '/^  einreihen:/,$p' $FRY | grep -A3 'permissions:' | tr -s ' ' | tr '\n' '|')" " permissions:| contents: write| pull-requests: write| steps:|"

pruefe "freigabe.yml übergibt keine Merge-Strategie" "$(grep -E "gh pr merge" "${S:h:h}/.github/workflows/freigabe.yml" | grep -cE -- '--(rebase|squash|merge|auto)')" "0"
exit $fehler
