#!/bin/bash
S=${1:-$(cd "$(dirname "$0")" && pwd)/bausystem-aktualisieren.sh}
T=$(mktemp -d); fehler=0
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
pruefe() { [[ "$2" == "$3" ]] && echo "ok   $1" || { echo "ROT  $1: '$2' != '$3'"; fehler=1; }; }
[ -f "$S" ] || { echo "ROT  bausystem-aktualisieren.sh fehlt"; exit 1; }
git init -q --bare -b master $T/ursprung.git
git clone -q $T/ursprung.git $T/w 2>/dev/null
echo eins > $T/w/datei; git -C $T/w add datei; git -C $T/w commit -q -m eins; git -C $T/w push -q origin HEAD:master
git clone -q $T/ursprung.git $T/ordner 2>/dev/null; git -C $T/ordner remote rename origin hermes
echo zwei > $T/w/datei; git -C $T/w commit -q -am zwei; git -C $T/w push -q origin HEAD:master
NEU=$(git -C $T/w rev-parse HEAD); mkdir -p $T/ketten; export KETTEN=$T/ketten

( exec 8> $KETTEN/wt-steuerung.lock; flock -n 8 && exec sleep 30 ) & HALTER=$!
for i in $(seq 50); do flock -n $KETTEN/wt-steuerung.lock true 2>/dev/null || break; sleep 0.1; done
AUS=$(bash "$S" $T/ordner 2>&1); rc=$?
pruefe "K2 Kette schreibt: Rückgabewert" "$rc" "75"
pruefe "K2 Kette schreibt: Meldung" "$([[ "$AUS" == *"Kette schreibt"* ]] && echo ja)" "ja"
pruefe "K2 Kette schreibt: Ordner unverändert" "$(cat $T/ordner/datei)" "eins"
kill $HALTER 2>/dev/null; wait $HALTER 2>/dev/null

AUS=$(bash "$S" $T/ordner 2>&1); rc=$?
pruefe "K1 ohne Kette: Rückgabewert" "$rc" "0"
pruefe "K1 ohne Kette: Ordner steht auf master" "$(git -C $T/ordner rev-parse HEAD)" "$NEU"
pruefe "K1 ohne Kette: Datei aktuell" "$(cat $T/ordner/datei)" "zwei"
pruefe "K1 Ausgabe nennt den Commit" "$(grep -cx "$NEU" <<< "$AUS")" "1"
exit $fehler
