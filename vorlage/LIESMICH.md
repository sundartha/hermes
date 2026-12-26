# Vorlage der neuen Website (nur lesen, nie mergen)

Diese Dateien zeigen Aussehen, Texte und Bewegung der neuen Website. Die Logik (Anmeldung, Daten, Bezahlen) kommt aus dem Repo, die Rechtstexte aus `apps/web/src/data/legal`. Oberissue: #8942.

| Ordner | Gilt für |
|---|---|
| `handy/index.html` | Startseite unter 560 Pixel Breite |
| `desktop/index.html` | Startseite ab 560 Pixel Breite |
| `handy/bezahlen.html`, `handy/nummer.html`, `handy/dashboard.html` | Buchen, Nummer und Kundenbereich auf jedem Gerät. Umbruch bei 1000 Pixel |
| `desktop/kuendigen.html` (Deutsch), `desktop/legal-cancel.html` (Englisch), `handy/recht.css` | Unterseiten. `handy/werkzeug/unterseiten.py` baut sie in der Vorlage und zeigt Kopf, Fuß und Aufbau |
| `GESPRAECH.md` | Gespräch mit Hermes: Datenschutz-Absatz und erlaubte Adressen |

## Sprache
Alle Seiten gibt es auf Deutsch und Englisch. Die Texte stehen in `handy/texte-de.js` und `handy/texte-en.js` mit denselben Schlüsseln, `handy/sprache.js` setzt sie ein. In `desktop/` liegen Kopien derselben Dateien. Übernommen werden nur die Texte und Schlüssel, nicht `sprache.js`: Den Sprachwechsel kann das Repo schon (`apps/web/src/lib/i18n.js`, `apps/web/src/scripts/sprachwahl.js`), und einen zweiten Weg soll es nicht geben. Unterschied: In der Vorlage steht Deutsch im HTML und die Marke heißt `data-href-en`, im Repo steht Englisch im HTML und sie heißt `data-href-de`.

Den Umschalter gibt es im Fuß von Startseite und Kundenbereich, beim Buchen und auf der Seite mit der Nummer bewusst nicht. Schlüssel mit `demo.` gehören zu den Beispielanrufen und kommen nicht auf die echte Seite.

## Was die Vorlage noch falsch zeigt
- Alle Kundendaten, Beträge und Rechnungen sind Beispielwerte.
- `hermes-gespraech.js` lädt sein Paket von jsDelivr. Auf der echten Seite kommt alles aus dem eigenen Ordner.
- Skripte in der Seite und `style`-Attribute verbietet die Inhaltsrichtlinie von sundartha.com.
- `handy/bezahlen.html`: Das Zahlungsfeld (`#kartenblock`) ist nur nachgestellt, dort sitzt im Betrieb das Element von Stripe. `kontoVorhanden()` in `bezahlen.js` hängt an der Antwort des Servers (#8687). Den Zustand „Konto gibt es schon“ zeigt die Vorlage unter `bezahlen.html?tarif=pro#konto` beim Absenden.
- `handy/nummer.html`: Die E-Mail kommt in der Vorlage aus dem `sessionStorage`, im Betrieb nennt sie der Server.
- Die Rahmen-Ansicht der Handy-Startseite für breite Fenster dient nur der Vorschau.

## Kundenbereich

`kundenbereich/index.html` zeigt den Kundenbereich unter /app: `#alltag`, `#neu` (direkt nach dem Kauf) und `#anmeldung`. Die weiße Leiste ganz oben schaltet nur zwischen den Ansichten um und gehört nicht zur Seite. Alle Daten sind erfunden.
