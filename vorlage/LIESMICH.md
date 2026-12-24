# Vorlage der neuen Website (nur lesen, nie mergen)

Diese Dateien zeigen Aussehen, Texte und Bewegung der neuen Website. Die Logik (Anmeldung, Daten, Bezahlen) kommt aus dem Repo, die Rechtstexte aus `apps/web/src/data/legal`. Oberissue: #8942.

| Ordner | Gilt für |
|---|---|
| `handy/index.html` | Startseite unter 560 Pixel Breite |
| `desktop/index.html` | Startseite ab 560 Pixel Breite |
| `handy/bezahlen.html`, `handy/nummer.html`, `handy/dashboard.html` | Buchen, Nummer und Kundenbereich auf jedem Gerät. Umbruch bei 1000 Pixel |
| `desktop/kuendigen.html`, `desktop/recht.css`, `handy/recht.css` | Unterseiten |
| `GESPRAECH.md` | Gespräch mit Hermes: Datenschutz-Absatz und erlaubte Adressen |

## Was die Vorlage noch falsch zeigt
- Sterne, die Note 4,97 und „verifizierte Königin“ kommen nicht auf die echte Seite.
- Alle Kundendaten, Beträge und Rechnungen sind Beispielwerte.
- `desktop/` lädt Schriften von Google und `hermes-gespraech.js` lädt sein Paket von jsDelivr. Auf der echten Seite kommt alles aus dem eigenen Ordner. Die Schriftdateien liegen in `handy/fonts`.
- Skripte in der Seite und `style`-Attribute verbietet die Inhaltsrichtlinie von sundartha.com.
- `handy/bezahlen.html`: Das Zahlungsfeld (`#kartenblock`) ist nur nachgestellt, dort sitzt im Betrieb das Element von Stripe. `kontoVorhanden()` in `bezahlen.js` hängt an der Antwort des Servers (#8687). Den Zustand „Konto gibt es schon“ zeigt die Vorlage unter `bezahlen.html?tarif=pro#konto` beim Absenden.
- `handy/nummer.html`: Die E-Mail kommt in der Vorlage aus dem `sessionStorage`, im Betrieb nennt sie der Server.
- Die Rahmen-Ansicht der Handy-Startseite für breite Fenster dient nur der Vorschau.
