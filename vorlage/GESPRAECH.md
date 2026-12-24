# Gespräch mit Hermes auf der Startseite

Gesprächslogik: `handy/hermes-gespraech.js` (gleich in `desktop/`). Die Seite schickt dem Agenten nur ihre Sprache mit.

## Pakete und Adressen
`@elevenlabs/client` 1.44.1 und `livekit-client` 2.26.3 werden mitgebaut. Die Adressen sind aus dem Quelltext der Pakete gelesen und noch nicht an einem echten Gespräch bestätigt.
- `connect-src`: `https://api.elevenlabs.io`, `https://livekit.rtc.elevenlabs.io`, `wss://livekit.rtc.elevenlabs.io`
- `blob:` für zwei Ton-Bausteine (AudioWorklet), in `script-src` oder `worker-src`
- Setzt die Seite eine `Permissions-Policy`, muss sie `microphone=(self)` erlauben.

## Absatz für die Datenschutzerklärung
Nach dem Abschnitt „Wenn du mit Hermes telefonierst“.

### Deutsch
**Wenn du auf der Website mit Hermes sprichst**

Auf der Startseite kannst du einen Anruf annehmen und mit Hermes sprechen. Erst wenn du annimmst, fragt dein Browser nach dem Mikrofon, und erst dann wird eine Verbindung zu ElevenLabs (USA) aufgebaut, dem Dienst, der das Gespräch technisch führt. Dabei werden deine Stimme während des Gesprächs, das Wortprotokoll und deine IP-Adresse verarbeitet. Wir zeichnen den Ton nicht auf. Das Wortprotokoll wird nach 30 Tagen gelöscht. In deinem Browser merken wir uns nur, wie viele Gespräche du heute geführt hast (Eintrag „hermes-gespraeche“ im lokalen Speicher, ohne Bezug zu deiner Person). Grundlage ist deine Einwilligung (Art. 6 Abs. 1 Buchst. a DSGVO), die du mit dem Annehmen und der Freigabe des Mikrofons gibst; du kannst jederzeit auflegen. Bitte nenne im Gespräch keine persönlichen Daten.

### English
**When you talk to Hermes on the website**

On the home page you can pick up a call and talk to Hermes. Only when you pick up does your browser ask for the microphone, and only then is a connection made to ElevenLabs (USA), the service that technically runs the conversation. Your voice during the conversation, the transcript and your IP address are processed. We do not record the audio. The transcript is deleted after 30 days. In your browser we only remember how many conversations you have had today (entry “hermes-gespraeche” in local storage, not linked to you). The legal basis is your consent (Art. 6(1)(a) GDPR), which you give by picking up and allowing the microphone; you can hang up at any time. Please do not share personal data in the conversation.
