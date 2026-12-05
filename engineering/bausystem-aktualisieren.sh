#!/bin/bash
ORDNER=${1:-$(cd "$(dirname "$0")/.." && pwd)}
KETTEN=${KETTEN:-$HOME/Bereiche/sundartha/engineering/ketten}
REMOTE=${BAUSYSTEM_REMOTE:-hermes}
mkdir -p "$KETTEN"
exec 9> "$KETTEN/wt-steuerung.lock"
flock -n 9 || { echo "Kette schreibt: $ORDNER bleibt unverändert" >&2; exit 75; }
git -C "$ORDNER" fetch -q "$REMOTE" master || exit 1
git -C "$ORDNER" reset -q --hard "$REMOTE/master" || exit 1
git -C "$ORDNER" rev-parse HEAD
