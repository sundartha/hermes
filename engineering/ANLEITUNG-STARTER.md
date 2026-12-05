# Issue fürs automatische Bauen vorbereiten

Der Starter `engineering/paket-starter.sh` greift Issues auf und startet ihre Kette über `~/bin/paket-start`. Was er prüft und wo er schreibt, steht im Skript.

1. Das Issue braucht Absicht und Warum, Abnahmekriterien und Nicht-Ziele (Standardweg in `CLAUDE.md`).
2. Reihenfolge: Hängt das Issue an einem anderen, setzt man im Issue unter "Relationships" den Eintrag "blocked by". Solange der Blocker offen ist, startet der Starter nicht.
3. Zum Schluss das Label `bereit` setzen. Der Starter legt das Label an, falls es fehlt.
4. `engineering/paket-starter.sh --zeigen` gibt aus, was der nächste Lauf starten würde, ohne zu starten. Die Entscheidungen jedes Laufs stehen in `ketten/starter.log`.

Den cron-Eintrag richtet ein Mensch ein.
