#!/bin/zsh
# Verhaltenstest zu paket-push: pruefregel_nur entscheidet, ob ein Kettenhäppchen auf system/<name> geht. Nur Prüfregel-Dateien (PRUEFREGELN aus tools/freigabe.mjs des Worktrees) sind Systemweg; Mischung und Produktdateien bleiben auf paket/<name>. Die Stelle wird aus paket-push selbst gelesen.
F=${1:-"/Users/antonio/Claude/Projects/Agentic Calling MCP/pakete-prompts/.bin/paket-push"}
D=${0:A:h}; T=$(mktemp -d); fehler=0
eval "$(sed -n '/^pruefregel_nur() {/,/^}/p' $F)"
[ "$(type pruefregel_nur 2>/dev/null | head -1)" != "" ] || { echo "ROT  pruefregel_nur nicht in paket-push gefunden"; exit 1; }
R=$T/repo; mkdir -p $R/tools && git -C $R init -q -b master && cp $D/../tools/freigabe.mjs $R/tools/
echo a > $R/a.txt && git -C $R add -A && git -C $R commit -q -m basis && git -C $R update-ref refs/remotes/hermes/master master
cd $R
pruefe() { [[ "$2" == "$3" ]] && echo "ok   $1" || { echo "ROT  $1: '$2' != '$3'"; fehler=1; }; }
haeppchen() { git checkout -q -B paket/$1 master && mkdir -p $(dirname "$2") && echo x >> "$2" && git add -A && git commit -q -m h; }
ergebnis() { pruefregel_nur $R "$1" && echo systemweg || echo paket; }
haeppchen nur-pruefregel tools/github.mjs
pruefe "nur tools/github.mjs ist Systemweg" "$(ergebnis paket/nur-pruefregel)" "systemweg"
haeppchen eslint eslint.config.js
pruefe "nur eslint.config.js ist Systemweg" "$(ergebnis paket/eslint)" "systemweg"
haeppchen produkt src/a.js
pruefe "Produktdatei bleibt auf paket/" "$(ergebnis paket/produkt)" "paket"
haeppchen gemischt src/b.js
git checkout -q paket/gemischt && echo y >> tools/github.mjs && git add -A && git commit -qm mix
pruefe "Mischung aus Prüfregel und Produkt bleibt auf paket/" "$(ergebnis paket/gemischt)" "paket"
exit $fehler
