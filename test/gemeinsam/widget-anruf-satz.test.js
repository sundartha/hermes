import assert from "node:assert/strict";
import { test } from "node:test";

import { ausKarte } from "../helpers/anrufkarte-quelle.js";

const hermes = (text) => ({ role: "agent", text });
const gegenstelle = (text) => ({ role: "counterparty", text });
const [A, B, C, D, E, F, G] = ["Guten Tag.", "Hallo?", "Ist Freitag frei?", "Ja, um zehn.", "Das passt.", "Bis Freitag!", "Danke."].map((text, i) => (i % 2 ? gegenstelle(text) : hermes(text)));

for (const { fall, gesehen, zeilen, neu } of [
  { fall: "Dieselben Zeilen noch einmal bringen nichts Neues", gesehen: [A, B], zeilen: [A, B], neu: [] },
  { fall: "Eine angehängte Zeile ist neu", gesehen: [A, B], zeilen: [A, B, C], neu: [C] },
  { fall: "Rücken die Zeilen weiter, sind nur die angehängten neu", gesehen: [A, B, C], zeilen: [B, C, D, E], neu: [D, E] },
  { fall: "Rücken alle sechs Zeilen um eine weiter, ist nur die letzte neu", gesehen: [A, B, C, D, E, F], zeilen: [B, C, D, E, F, G], neu: [G] },
  { fall: "Sagt jemand dasselbe zweimal, ist das zweite Mal neu", gesehen: [gegenstelle("Ja.")], zeilen: [gegenstelle("Ja."), gegenstelle("Ja.")], neu: [gegenstelle("Ja.")] },
  { fall: "Sagt die andere Seite dasselbe, ist es neu", gesehen: [hermes("Hallo?")], zeilen: [gegenstelle("Hallo?")], neu: [gegenstelle("Hallo?")] },
  { fall: "Schließt nichts an das Gesehene an, gilt nur die letzte Zeile als neu", gesehen: [A, B], zeilen: [D, E, F], neu: [F] },
  { fall: "Fallen beim Zurückscrollen Zeilen weg, gilt die letzte übrige", gesehen: [A, B, C], zeilen: [A], neu: [A] },
  { fall: "Hat die Karte noch gar keinen Stand gesehen, gilt nur die letzte Zeile", gesehen: null, zeilen: [A, B, C], neu: [C] },
  { fall: "Hat die Karte den Anruf schon vor dem ersten Satz gesehen, sind alle Zeilen neu", gesehen: [], zeilen: [A, B], neu: [A, B] },
  { fall: "Ohne Zeilen gibt es nichts Neues", gesehen: [A], zeilen: [], neu: [] },
]) {
  test(`Neue Gesprächszeilen auf der Anrufkarte: ${fall}`, async () => {
    const neueZeilen = await ausKarte("satz", "neueZeilen");
    assert.deepEqual(neueZeilen(gesehen, zeilen), neu);
  });
}

for (const { fall, satz, takt } of [
  { fall: "Nach einem Komma folgt eine Pause", satz: "Ja, gern", takt: ["0.320 s Ja,", "0.744 s gern"] },
  { fall: "Nach Punkt, Fragezeichen und Ausrufezeichen folgt eine Pause", satz: "Ja. Wann? Jetzt! Gut", takt: ["0.320 s Ja.", "0.744 s Wann?", "1.244 s Jetzt!", "1.782 s Gut"] },
  { fall: "Ohne Satzzeichen bestimmt die Länge des Wortes, wann das nächste kommt", satz: "Am Freitag um acht", takt: ["0.320 s Am", "0.466 s Freitag", "0.802 s um", "0.948 s acht"] },
  { fall: "Mehrere Leerzeichen und Zeilenumbrüche ergeben kein leeres Wort", satz: " Ja  gern\n", takt: ["0.320 s Ja", "0.466 s gern"] },
]) {
  test(`Sprechtakt der Anrufkarte: ${fall}`, async () => {
    const sprechtakt = await ausKarte("satz", "sprechtakt");
    assert.deepEqual(sprechtakt(satz).map(({ wort, abS }) => `${abS.toFixed(3)} s ${wort}`), takt);
  });
}
