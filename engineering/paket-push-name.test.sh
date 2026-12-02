#!/bin/zsh
# Verhaltenstest zu paket-push: branch_passt entscheidet, ob ein Branch aus dem Worktree paket-<name> gepusht werden darf. Die Stelle wird aus paket-push selbst gelesen.
F=${1:-"/Users/antonio/Claude/Projects/Agentic Calling MCP/pakete-prompts/.bin/paket-push"}
fehler=0
eval "$(sed -n '/^branch_passt() {/,/^}/p' $F)"
[ "$(type branch_passt 2>/dev/null | head -1)" != "" ] || { echo "ROT  branch_passt nicht in paket-push gefunden"; exit 1; }
erg() { branch_passt "$1" "$2" && echo ja || echo nein; }
pruefe() { local e; e="$(erg "$2" "$3")"; [[ "$e" == "$4" ]] && echo "ok   $1" || { echo "ROT  $1: '$e' != '$4'"; fehler=1; }; }
pruefe "Nummer-Worktree, Branch mit Zusatz" 6810 paket/6810-fehlerpfade-sichern ja
pruefe "Nummer-Worktree, Branch nur Nummer" 6810 paket/6810 ja
pruefe "Worktree mit Zusatz, gleicher Branch" 6899-zeitbombe-widerruf paket/6899-zeitbombe-widerruf ja
pruefe "Worktree mit Zusatz, anderer Zusatz derselben Nummer" 6899-zeitbombe-widerruf paket/6899-anspruch ja
pruefe "fremde Nummer bleibt gesperrt" 6810 paket/6811-fehlerpfade-sichern nein
pruefe "Nummer als Vorsilbe einer längeren Nummer bleibt gesperrt" 681 paket/6810-x nein
pruefe "ohne Bindestrich bleibt gesperrt" 6810 paket/6810x nein
pruefe "master bleibt gesperrt" 6810 master nein
pruefe "Name ohne Nummer: nur der gleiche Branch" kette-systemweg paket/kette-systemweg ja
pruefe "Name ohne Nummer: Zusatz bleibt gesperrt" kette-systemweg paket/kette-systemweg-2 nein
exit $fehler
