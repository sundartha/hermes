# Gestaltungsvorlage der Kundenmails
Nur Vorlage, wird nie gemergt. Gehört zu hermes#8835.

- `mail.mjs`: Hülle, Bausteine und deutsche Texte. Erzeugen: `REPO=<hermes-Checkout> node mail.mjs fertig`
- `fertig/`: erzeugte HTML- und Textfassungen mit Beispieldaten
- `bilder/`: fertige PNG-Dateien, gehören nach `apps/web/public/mail/`
- `ansicht/`: so sieht es aus (Rechner, Handy, dunkel, ohne Bilder)

## Englische Texte des Kopfes
| Mail | Überschrift | Schild |
|---|---|---|
| Registrierung | Welcome to Hermes. | GAIUS JULIUS CAESAR: Hasn't answered his own phone since 2026. |
| Vertrag | Your Hermes contract. | SOCRATES: Knew that he knew nothing. So he read the terms. |
| Wechsel zu Pro | You're on Pro now. | ALEXANDER THE GREAT: Wasn't happy with Starter for long either. |
| Doch geblieben | Glad you're staying. | APHRODITE: Believes in second chances. |
| Kündigung | We got your cancellation. | keins |
| Zahlung | Your payment didn't go through. | keins |
| Abo beendet | Your subscription has ended. | keins |
| Widerruf | We got your withdrawal. | keins |
