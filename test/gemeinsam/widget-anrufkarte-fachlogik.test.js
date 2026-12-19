import assert from "node:assert/strict";
import { test } from "node:test";

import { ERGEBNIS_SAETZE } from "../../src/ui/widgets/gemeinsam/woerterbuch.ts";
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

tabelle("Schlüssel für den Ergebniszustand (Ergebnis, Status des Anrufs)", {
  datei: "ergebnis",
  name: "stateLabelKey",
  faelle: [
    { fall: "bestätigt", eingabe: [{ result_state: "done_confirmed" }, "completed"], erwartet: "Done, confirmed by the other side" },
    { fall: "unbestätigt nennt keinen Grund", eingabe: [{ result_state: "unconfirmed", result_reason: "mailbox" }, "completed"], erwartet: "Unconfirmed: nothing was confirmed" },
    { fall: "nicht erledigt mit Grund", eingabe: [{ result_state: "not_done", result_reason: "mailbox" }, "completed"], erwartet: "Not done: only a voicemail box was reached" },
    { fall: "nicht erledigt mit unbekanntem Grund", eingabe: [{ result_state: "not_done", result_reason: "sonst" }, "completed"], erwartet: "Not done" },
    { fall: "niemand nahm ab, Anruf beendet", eingabe: [{ result_state: "not_done", result_reason: "no-answer" }, "completed"], erwartet: "Not done: nobody answered" },
    { fall: "niemand nahm ab, die Fehlerzeile nennt es schon", eingabe: [{ result_state: "not_done", result_reason: "no-answer" }, "failed"], erwartet: "Not done" },
    { fall: "fehlgeschlagen mit anderem Grund", eingabe: [{ result_state: "not_done", result_reason: "declined" }, "failed"], erwartet: "Not done: the other side declined" },
    { fall: "unbekannter Zustand", eingabe: [{ result_state: "sonst" }, "completed"], erwartet: undefined },
  ],
});

tabelle("Platzhalter statt Ergebnis (Ergebnis, Status des Anrufs)", {
  datei: "ergebnis",
  name: "isAwaitPlaceholder",
  faelle: [
    { fall: "Ziel steht fest", eingabe: [{ objective_achieved: true, result_pending: true }, "completed"], erwartet: false },
    { fall: "unklar und noch in Auswertung", eingabe: [{ objective_achieved: "unclear", result_pending: true }, "completed"], erwartet: true },
    { fall: "unklar und fertig ausgewertet", eingabe: [{ objective_achieved: "unclear" }, "completed"], erwartet: false },
    { fall: "unklar, solange der Anruf läuft", eingabe: [{ objective_achieved: "unclear" }, "in_progress"], erwartet: true },
  ],
});

const TEXTE = { uebersetze: (schluessel) => schluessel, saetze: ERGEBNIS_SAETZE, sprache: SPRACHE };

tabelle("Satz zum Termin", {
  datei: "ergebnis",
  name: "appointmentSentence",
  faelle: [
    { fall: "kein Termin", eingabe: [null, TEXTE], erwartet: "" },
    { fall: "nicht bestätigt", eingabe: [{ confirmed: "true", at: "2026-03-05" }, TEXTE], erwartet: ERGEBNIS_SAETZE.terminOffen },
    { fall: "bestätigt mit Tag und Uhrzeit", eingabe: [{ confirmed: true, confirmed_by: "Frau Muster", at: "2026-03-05T14:30" }, TEXTE], erwartet: "Confirmed by Frau Muster. Appointment date: 05.03.2026. Time: 14:30." },
    { fall: "bestätigt nur mit Tag", eingabe: [{ confirmed: true, confirmed_by: "Frau Muster", at: "2026-03-05" }, TEXTE], erwartet: "Confirmed by Frau Muster. Appointment date: 05.03.2026. Time: not stated." },
    { fall: "bestätigt ohne Person und Zeit", eingabe: [{ confirmed: true }, TEXTE], erwartet: "Confirmed by the other side. Appointment date: not stated. Time: not stated." },
    { fall: "unlesbarer Tag bleibt wörtlich", eingabe: [{ confirmed: true, confirmed_by: "", at: "bald" }, TEXTE], erwartet: "Confirmed by the other side. Appointment date: bald. Time: not stated." },
    { fall: "Tag im Jahr 0 bleibt als Rohwert", eingabe: [{ confirmed: true, at: "0000-03-05T14:30" }, TEXTE], erwartet: "Confirmed by the other side. Appointment date: 0000-03-05. Time: 14:30." },
    { fall: "ein Name mit Platzhalter wird nicht noch einmal ersetzt", eingabe: [{ confirmed: true, confirmed_by: "{date}", at: "2026-03-05" }, TEXTE], erwartet: "Confirmed by {date}. Appointment date: 05.03.2026. Time: not stated." },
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

tabelle("Nummer in Gruppen", {
  datei: "anzeige",
  name: "groupNumber",
  faelle: [
    { fall: "Berlin", eingabe: ["+493012345678"], erwartet: "+49 30 12345678" },
    { fall: "deutsche Mobilnummer", eingabe: ["+4915112345678"], erwartet: "+49 151 12345678" },
    { fall: "andere Vorwahl bleibt unverändert", eingabe: ["+49711123456"], erwartet: "+49711123456" },
    { fall: "ausländische Nummer bleibt unverändert", eingabe: ["+34911234567"], erwartet: "+34911234567" },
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
