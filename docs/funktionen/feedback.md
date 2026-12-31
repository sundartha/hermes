# Feedback aus dem Chat

## Unterfunktionen

- Feedback über den Assistenten schicken (`send_feedback`): Der Assistent zeigt dem Kunden den Text und schickt ihn erst, wenn der Kunde zustimmt.
- Feedback in der Karte schreiben: „Send feedback“ oben rechts in jeder Karte von Hermes öffnet ein Feld in der Karte. Die Karte ruft dasselbe Werkzeug auf. In der Anrufkarte steht der Knopf erst nach dem Ende des Anrufs.
- Feedback lesen und löschen: Betreiber sehen es unter `/app/wuensche`, zusammen mit den Wünschen von der Startseite, mit der Angabe „aus dem Chat“.

## Was gespeichert wird

Text, Zeitpunkt und Sprache in der Tabelle `kundenwunsch` mit `herkunft = 'chat'`, ohne Mandant und ohne Konto. Nur wenn der Kunde eine Antwort erlaubt (`reply_by_email`), kommt die E-Mail-Adresse seines Kontos dazu. Gelöscht wird nach 12 Monaten (`docs/AUFBEWAHRUNG.md`).

## Stolperfallen

- Ein Kunde kann 10-mal am Tag Feedback schicken, alle zusammen 60-mal. Die Grenze der Startseite zählt getrennt.
- Der Hinweis im Postfach enthält weder Text noch Adresse, nur den Link zur Ansicht.
- Ohne Web-Login (kein WorkOS eingerichtet) gibt es den Endpunkt `/api/feedback` nicht. Das Werkzeug meldet dann, dass Hermes nicht erreichbar ist.
- Eine Kartennummer oder ein Passwort im Text lehnt das Werkzeug ab, bevor etwas gespeichert wird.
- Wer Hermes schon mit ChatGPT verbunden hatte, bevor es `send_feedback` gab, sieht den Knopf, aber das Senden scheitert: ChatGPT merkt sich die Werkzeuge der Verbindung und fragt Hermes gar nicht erst. Abhilfe in ChatGPT: „Plugins“, Hermes, „Einstellungen“, „Tools aktualisieren“. Deshalb nennt die Meldung in der Karte diesen Weg. Das gilt für jedes neue Werkzeug, das eine Karte aufruft.
