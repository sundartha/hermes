import assert from "node:assert/strict";
import { test } from "node:test";

import { ausKarte } from "../helpers/anrufkarte-quelle.js";

const SPRACHE = "de";
const TAKT_VERBINDUNG_MS = 3000;
const TAKT_GESPRAECH_MS = 5000;

function tabelle(titel, { datei, name, faelle }) {
  for (const { fall, eingabe, erwartet } of faelle) {
    test(`Anrufkarte ${titel}: ${fall}`, async () => {
      const funktion = await ausKarte(datei, name);
      assert.deepEqual(funktion(...eingabe), erwartet);
    });
  }
}

tabelle("Dauer als m:ss", {
  datei: "laufzeit",
  name: "formatDuration",
  faelle: [
    { fall: "0 s", eingabe: [0], erwartet: "0:00" },
    { fall: "9 s bekommen eine führende Null", eingabe: [9], erwartet: "0:09" },
    { fall: "10 s bleiben zweistellig", eingabe: [10], erwartet: "0:10" },
    { fall: "59,9 s werden abgerundet", eingabe: [59.9], erwartet: "0:59" },
    { fall: "60 s sind eine Minute", eingabe: [60], erwartet: "1:00" },
    { fall: "3661 s bleiben in Minuten", eingabe: [3661], erwartet: "61:01" },
    { fall: "negative Dauer zeigt 0:00", eingabe: [-5], erwartet: "0:00" },
  ],
});

tabelle("Schritt der Laufzeitanzeige (gezeigte Sekunde, Sekunde des Servers)", {
  datei: "laufzeit",
  name: "timerStepS",
  faelle: [
    { fall: "im Takt eine Sekunde weiter", eingabe: [10, 11], erwartet: 1 },
    { fall: "eine Sekunde voraus läuft sie weiter", eingabe: [10, 10], erwartet: 1 },
    { fall: "zwei Sekunden voraus hält sie an", eingabe: [10, 9], erwartet: 0 },
    { fall: "eine Sekunde zurück läuft sie normal weiter", eingabe: [10, 12], erwartet: 1 },
    { fall: "zwei Sekunden zurück holt sie zwei Sekunden auf", eingabe: [10, 13], erwartet: 2 },
  ],
});

tabelle("Zeitstempel in Millisekunden", {
  datei: "laufzeit",
  name: "parseTimestampMs",
  faelle: [
    { fall: "ISO-Zeit", eingabe: ["1970-01-01T00:00:02.000Z"], erwartet: 2000 },
    { fall: "kein Zeitstempel im Text", eingabe: ["gestern"], erwartet: null },
    { fall: "eine Zahl gilt nicht", eingabe: [2000], erwartet: null },
    { fall: "fehlender Wert", eingabe: [undefined], erwartet: null },
  ],
});

tabelle("Schlüssel für den Fehlergrund", {
  datei: "ergebnis",
  name: "failureReasonKey",
  faelle: [
    { fall: "kein Grund", eingabe: [null], erwartet: null },
    { fall: "Grund fehlt", eingabe: [undefined], erwartet: null },
    { fall: "bekanntes Wort", eingabe: ["no-answer"], erwartet: "No answer" },
    { fall: "Zusatz hinter dem Doppelpunkt zählt nicht", eingabe: ["not-placed:start-403"], erwartet: "Not placed" },
    { fall: "unbekanntes Wort", eingabe: ["sonderfall"], erwartet: "Failed" },
  ],
});

tabelle("Platzhalter statt Ergebnis", {
  datei: "ergebnis",
  name: "isAwaitPlaceholder",
  faelle: [
    { fall: "noch in Auswertung", eingabe: [{ result_pending: true }], erwartet: true },
    { fall: "fertig ausgewertet", eingabe: [{ result_pending: false }], erwartet: false },
    { fall: "ohne Angabe", eingabe: [{}], erwartet: false },
  ],
});

tabelle("Zeit eines nächsten Schritts", {
  datei: "ergebnis",
  name: "nextStepTime",
  faelle: [
    { fall: "nur ein Tag", eingabe: ["2026-03-05", SPRACHE], erwartet: "05.03.2026" },
    { fall: "Tag mit Uhrzeit", eingabe: ["2026-03-05T14:30", SPRACHE], erwartet: "05.03.2026, 14:30" },
    { fall: "freier Text bleibt wörtlich", eingabe: ["nächste Woche", SPRACHE], erwartet: "nächste Woche" },
  ],
});

tabelle("Abfragetakt je Status in Millisekunden", {
  datei: "abfrage",
  name: "pollPeriodFor",
  faelle: [
    { fall: "wartet auf eine Leitung", eingabe: ["queued"], erwartet: TAKT_VERBINDUNG_MS },
    { fall: "verbindet", eingabe: ["dialing"], erwartet: TAKT_VERBINDUNG_MS },
    { fall: "im Gespräch", eingabe: ["in_progress"], erwartet: TAKT_GESPRAECH_MS },
  ],
});

tabelle("Büste zur Rufnummer", {
  datei: "buesten",
  name: "buesteFuer",
  faelle: [
    { fall: "Ziffernsumme 40 ist Marcus", eingabe: ["+492115550143"], erwartet: "marcus" },
    { fall: "Ziffernsumme 33 ist Kleopatra", eingabe: ["+14155550142"], erwartet: "cleopatra" },
    { fall: "Ziffernsumme 38 ist Napoleon", eingabe: ["+492115550141"], erwartet: "napoleon" },
    { fall: "Ziffernsumme 39 ist Sokrates", eingabe: ["+492115550142"], erwartet: "socrates" },
    { fall: "mit Leerzeichen gegliedert bleibt dieselbe Nummer Sokrates", eingabe: ["+49 211 555 01 42"], erwartet: "socrates" },
    { fall: "ohne Nummer steht Marcus da", eingabe: [null], erwartet: "marcus" },
  ],
});

const ABGEHOBEN = "2026-12-24T10:00:06.000Z";

tabelle("Die Gegenstelle hat abgehoben", {
  datei: "buesten",
  name: "verbunden",
  faelle: [
    { fall: "nicht in der Warteschlange", eingabe: ["queued", null], erwartet: false },
    { fall: "nicht, solange es klingelt", eingabe: ["dialing", null], erwartet: false },
    { fall: "im Gespräch, auch ohne Zeitpunkt", eingabe: ["in_progress", undefined], erwartet: true },
    { fall: "nach einem beendeten Anruf, auch ohne Zeitpunkt", eingabe: ["completed", undefined], erwartet: true },
    { fall: "wenn das Gespräch abbricht", eingabe: ["failed", ABGEHOBEN], erwartet: true },
    { fall: "wenn das Gespräch abgebrochen wird", eingabe: ["cancelled", ABGEHOBEN], erwartet: true },
    { fall: "nicht, wenn niemand abnimmt", eingabe: ["failed", null], erwartet: false },
    { fall: "nicht, wenn der Anruf vor dem Abheben abgebrochen wird", eingabe: ["cancelled", null], erwartet: false },
  ],
});
