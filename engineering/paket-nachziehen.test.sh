#!/bin/zsh
# Verhaltenstest zu aktuell() und zur PASS-Überspringen-Stelle in paket.sh (Server-Ketten, 29.11.): liegt der PR hinter master, wird er per GraphQL updatePullRequestBranch mit REBASE nachgezogen (gh 2.45 kennt --rebase nicht), scheitert das, steht es im Log; und ein PASS-PR hinter master wird vor dem Überspringen nachgezogen und neu geprüft. Die Stellen werden aus paket.sh gelesen, nicht nachgebaut.
S=${1:-${0:A:h}/paket.sh}
T=$(mktemp -d); fehler=0
pruefe() { [[ "$2" == "$3" ]] && echo "ok   $1" || { echo "ROT  $1: '$2' != '$3'"; fehler=1; }; }
AKT=$(sed -n '/^aktuell() {/,/^pass_auf_kopf() {/p' $S | sed '$d')
[ -n "$AKT" ] || { echo "ROT  aktuell nicht in paket.sh gefunden"; exit 1; }
pruefe "altes gh pr update-branch --rebase ist raus" "$(grep -c 'update-branch' $S)" "0"

LOG=$T; APPU=/dev/null
sleep() { :; }
kopf() { cat $T/kopf; }
gh() {
  echo "$*" >> $T/aufrufe
  case "$*" in
    "api repos/sundartha/hermes/compare/master..."*) echo "$BEHIND" ;;
    "pr view 9 -R sundartha/hermes --json id --jq .id") echo PRID9 ;;
    "api graphql "*) [ "$GQL" = ok ] && { echo k2 > $T/kopf; echo '{}'; } || return 1 ;;
  esac
}
eval "$AKT"
laeuf() { rm -f $T/aufrufe $T/nachgetragen.txt $T/rebase.txt; echo k1 > $T/kopf; BEHIND=$1 GQL=$2 aktuell 9; echo "rc=$?"; }

ERG=$(laeuf 3 ok)
pruefe "hinter master: Rebase gelingt, rc 0" "$ERG" "rc=0"
pruefe "Rebase per GraphQL mit REBASE auf der PR-Kennung" "$(grep -c 'updatePullRequestBranch(input:{pullRequestId:\$id,expectedHeadOid:\$oid,updateMethod:REBASE})' $T/aufrufe)" "1"
pruefe "neuer Kopf steht im Rebase-Log" "$(tail -1 $T/rebase.txt)" "k2"

ERG=$(laeuf 3 fehler)
pruefe "Rebase scheitert: rc 1" "$ERG" "rc=1"
pruefe "Scheitern steht im Log" "$(grep -c 'master nachziehen (rebase) auf Kopf k1 gescheitert' $T/nachgetragen.txt)" "1"

ERG=$(laeuf 0 ok)
pruefe "nicht hinter master: kein Rebase" "$ERG|$(grep -c graphql $T/aufrufe)" "rc=1|0"

BLOCK=$(sed -n '/^  if \[ -n "\$PR" \] && prj/,/^  elif \[ -n "\$CIROT"/p' $S | sed '$d')
[ -n "$BLOCK" ] || { echo "ROT  PASS-Überspringen-Stelle nicht in paket.sh gefunden"; exit 1; }
BLOCK+=$'\n  fi'
N=7; PR=9; PRK=k1; PRS=OPEN
prj() { return 0; }
pass_auf_kopf() { return 0; }
ci_lage() { echo gruen; }
einstufung() { echo "sonnet -"; }
freigeben() { :; }
uebersprungen() { ( for _ in 1; do eval "$BLOCK"; echo weiter; done ) 2>/dev/null; }

echo k1 > $T/kopf; BEHIND=2; GQL=ok; : > $T/fortsetzen.txt; rm -f $T/rebase.txt
ERG=$(uebersprungen)
pruefe "PASS-PR hinter master: wird nachgezogen statt uebersprungen gezaehlt" "$ERG|$(wc -l < $T/fortsetzen.txt | tr -d ' ')|$(grep -c graphql $T/aufrufe)" "|0|1"

echo k1 > $T/kopf; BEHIND=0; GQL=ok; : > $T/fortsetzen.txt
ERG=$(uebersprungen)
pruefe "PASS-PR auf master: wird uebersprungen und gezaehlt" "$ERG|$(wc -l < $T/fortsetzen.txt | tr -d ' ')" "weiter|1"

exit $fehler
