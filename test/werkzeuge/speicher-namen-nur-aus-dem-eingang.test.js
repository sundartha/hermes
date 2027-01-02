import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const DATEI = "src/billing/beispiel.js";
const SPEICHER_SELBST_IMPORTIERT = 'import * as store from "../store/eingang.js";\n';
const meldungenIn = regelMeldungen("hermes/speicher-fassade");

const meldungen = async (quelltext) => (await meldungenIn(DATEI, quelltext)).map(({ message }) => message);

for (const [fall, quelltext] of [
  ["eine Funktion der Kundendaten am übergebenen store", "export const oeffne = (store, kunde) => store.handyFensterOeffnen(kunde);\n"],
  ["das Lesen des Kunden am übergebenen store", "export const lies = (store, kunde) => store.tenantContext(kunde);\n"],
  ["das Lesen der Rückfrage am übergebenen store", 'export const lies = (store) => store.rueckfrageGelesen("call_1", "kunde_1", null);\n'],
  ["das Lesen der Anrufstände, auf die Rückfragen warten, am übergebenen store", 'export const lies = (store) => store.anrufStaende(["call_1"]);\n'],
  ["das Lesen des Anrufs am übergebenen store", 'export const lies = (store) => store.leseCall("call_1");\n'],
  ["das Anlegen einer Aufgabe am übergebenen store", 'export const lege = (store) => store.addActionItem("call_1", "Rückruf");\n'],
  ["das Anlegen einer Meldung am übergebenen store", 'export const melde = (store) => store.addNotification("Anruf beendet", "Text", "call_1");\n'],
  ["das Anlegen eines ausgehenden Anrufs am übergebenen store", "export const lege = (store, anfrage) => store.beanspruecheAnruf(anfrage);\n"],
  ["das Annehmen eines eingehenden Anrufs am übergebenen store", "export const nimmAn = (store, anfrage) => store.beanspruecheEingehend(anfrage);\n"],
  ["das Prüfen der Leitungsplätze am übergebenen store", "export const pruefe = (store, anfrage) => store.leitungsplaetze.pruefenAusgehend(anfrage);\n"],
  ["das Setzen der Höchstdauer-Frist am übergebenen store", "export const setze = (store, frist) => store.setzeHoechstdauerFrist(frist);\n"],
  ["das Laden des Vorspanns am übergebenen store", "export const lade = (store, anruf) => store.vorspannZustand.lade(anruf);\n"],
  ["das Vermerken eines Auflegens am übergebenen store", "export const vermerke = (store, auflegen) => store.vermerkeAuflegen(auflegen);\n"],
  ["das Zuordnen einer gemeldeten Leitung am übergebenen store", "export const ordne = (store, meldung) => store.anrufstartMarker.ordneLeitungZu(meldung);\n"],
  ["das Vermerken eines Ausfalls am übergebenen store", "export const vermerke = (store, notiz) => store.ausfall.notizClaimen(notiz);\n"],
  ["eine Funktion der Nummern am übergebenen store", "export const lies = (store) => store.plattformBindungenLesen();\n"],
  ["die Nummernansicht des Kunden am übergebenen store", "export const lies = (store, kunde) => store.nummernsicht(kunde);\n"],
  ["das Eintragen einer Ersatznummer am übergebenen store", "export const ersetze = (store, ersatz) => store.ersatzSpurEintragen(ersatz);\n"],
  ["die Tageszahlen des Betriebs am übergebenen store", "export const lies = (store) => store.tagessummen();\n"],
  ["das Setzen der Anrufpause am übergebenen store", "export const pausiere = (store) => store.setzeAnrufpause(true);\n"],
  ["die Annahme einer Webhook-Meldung am übergebenen store", "export const nimmAn = (store, meldung) => store.webhookZustellung.annehmen(meldung);\n"],
  ["eine Verbindung am selbst importierten Speicher", `${SPEICHER_SELBST_IMPORTIERT}export const verbindung = store.leseVerbindung;\n`],
])
  test(`Lint erlaubt ${fall}, denn im Betrieb ist sie dort vorhanden`, async () => {
    assert.deepEqual(await meldungen(quelltext), []);
  });

for (const [fall, name, quelltext] of [
  ["eine erfundene Funktion am übergebenen store", "erfunden", "export const rufe = (store, kunde) => store.erfunden(kunde);\n"],
  [
    "eine Funktion der Kundendaten am selbst importierten Speicher",
    "handyFensterOeffnen",
    `${SPEICHER_SELBST_IMPORTIERT}export const oeffne = (kunde) => store.handyFensterOeffnen(kunde);\n`,
  ],
  [
    "das Lesen des Kunden am selbst importierten Speicher",
    "tenantContext",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = (kunde) => store.tenantContext(kunde);\n`,
  ],
  [
    "die Sperre des Kunden am selbst importierten Speicher",
    "mandantSperreGelesen",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = (kunde) => store.mandantSperreGelesen(kunde);\n`,
  ],
  [
    "das Lesen der Rückfrage am selbst importierten Speicher",
    "rueckfrageGelesen",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.rueckfrageGelesen("call_1", "kunde_1", null);\n`,
  ],
  [
    "das Lesen der Anrufstände, auf die Rückfragen warten, am selbst importierten Speicher",
    "anrufStaende",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.anrufStaende(["call_1"]);\n`,
  ],
  [
    "das Lesen des Anrufs am selbst importierten Speicher",
    "leseCall",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.leseCall("call_1");\n`,
  ],
  [
    "das Abschließen der Zusammenfassung am selbst importierten Speicher",
    "zusammenfassungAbschliessen",
    `${SPEICHER_SELBST_IMPORTIERT}export const schliesse = (ergebnis) => store.zusammenfassungAbschliessen("call_1", ergebnis);\n`,
  ],
  [
    "das Anlegen einer Aufgabe am selbst importierten Speicher",
    "addActionItem",
    `${SPEICHER_SELBST_IMPORTIERT}export const lege = () => store.addActionItem("call_1", "Rückruf");\n`,
  ],
  [
    "das Abhaken einer Aufgabe am selbst importierten Speicher",
    "toggleActionItem",
    `${SPEICHER_SELBST_IMPORTIERT}export const hake = () => store.toggleActionItem("kunde_1", "ai_1");\n`,
  ],
  [
    "das Anlegen einer Meldung am selbst importierten Speicher",
    "addNotification",
    `${SPEICHER_SELBST_IMPORTIERT}export const melde = () => store.addNotification("Anruf beendet", "Text", "call_1");\n`,
  ],
  [
    "das Holen fälliger Fristen am selbst importierten Speicher",
    "faelligeFristen",
    `${SPEICHER_SELBST_IMPORTIERT}export const hole = (anfrage) => store.faelligeFristen(anfrage);\n`,
  ],
  [
    "das Prüfen der Leitungsplätze am selbst importierten Speicher",
    "leitungsplaetze",
    `${SPEICHER_SELBST_IMPORTIERT}export const pruefe = (anfrage) => store.leitungsplaetze.pruefenAusgehend(anfrage);\n`,
  ],
  [
    "das Setzen der Höchstdauer-Frist am selbst importierten Speicher",
    "setzeHoechstdauerFrist",
    `${SPEICHER_SELBST_IMPORTIERT}export const setze = (frist) => store.setzeHoechstdauerFrist(frist);\n`,
  ],
  [
    "das Laden des Vorspanns am selbst importierten Speicher",
    "vorspannZustand",
    `${SPEICHER_SELBST_IMPORTIERT}export const lade = (anruf) => store.vorspannZustand.lade(anruf);\n`,
  ],
  [
    "das Vermerken eines Auflegens am selbst importierten Speicher",
    "vermerkeAuflegen",
    `${SPEICHER_SELBST_IMPORTIERT}export const vermerke = (auflegen) => store.vermerkeAuflegen(auflegen);\n`,
  ],
  [
    "das Holen fälliger Nachfragen am selbst importierten Speicher",
    "faelligeNachfragen",
    `${SPEICHER_SELBST_IMPORTIERT}export const hole = (anfrage) => store.faelligeNachfragen(anfrage);\n`,
  ],
  [
    "das Zuordnen einer gemeldeten Leitung am selbst importierten Speicher",
    "anrufstartMarker",
    `${SPEICHER_SELBST_IMPORTIERT}export const ordne = (meldung) => store.anrufstartMarker.ordneLeitungZu(meldung);\n`,
  ],
  [
    "das Lesen eines gemeldeten Startfehlers am selbst importierten Speicher",
    "anrufstartFehler",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = (gespraech) => store.anrufstartFehler.grundZu(gespraech);\n`,
  ],
  [
    "das Vermerken eines Ausfalls am selbst importierten Speicher",
    "ausfall",
    `${SPEICHER_SELBST_IMPORTIERT}export const vermerke = (notiz) => store.ausfall.notizClaimen(notiz);\n`,
  ],
  [
    "das Lesen erzeugter Texte am selbst importierten Speicher",
    "texteErzeugt",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = (ort) => store.texteErzeugt.lesen(ort);\n`,
  ],
  [
    "eine Funktion der Nummern am selbst importierten Speicher",
    "plattformBindungenLesen",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.plattformBindungenLesen();\n`,
  ],
  [
    "die Suche nach der angerufenen Nummer am selbst importierten Speicher",
    "numberRecordByE164",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = (nummer) => store.numberRecordByE164(nummer);\n`,
  ],
  [
    "das Lesen der Nummern eines Kunden am selbst importierten Speicher",
    "nummernbildVon",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = (kunde) => store.nummernbildVon(kunde);\n`,
  ],
  [
    "die Startfrage, ob es schon eine Nummer gibt, am selbst importierten Speicher",
    "nummernVorhanden",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.nummernVorhanden();\n`,
  ],
  [
    "die Startfrage nach dem Bestand des Betreibers am selbst importierten Speicher",
    "startBestand",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.startBestand();\n`,
  ],
  [
    "die Tageszahlen des Betriebs am selbst importierten Speicher",
    "tagessummen",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.tagessummen();\n`,
  ],
  [
    "das Lesen der Anrufpause am selbst importierten Speicher",
    "anrufpauseGelesen",
    `${SPEICHER_SELBST_IMPORTIERT}export const lies = () => store.anrufpauseGelesen();\n`,
  ],
  [
    "das Setzen der Anrufpause am selbst importierten Speicher",
    "setzeAnrufpause",
    `${SPEICHER_SELBST_IMPORTIERT}export const pausiere = () => store.setzeAnrufpause(true);\n`,
  ],
  [
    "die Annahme einer Webhook-Meldung am selbst importierten Speicher",
    "webhookZustellung",
    `${SPEICHER_SELBST_IMPORTIERT}export const nimmAn = (meldung) => store.webhookZustellung.annehmen(meldung);\n`,
  ],
])
  test(`Lint lehnt ${fall} ab, denn im Betrieb fehlt sie dort`, async () => {
    const gefunden = await meldungen(quelltext);
    assert.equal(gefunden.length, 1, `genau eine Meldung zu ${name}, bekam: ${JSON.stringify(gefunden)}`);
    assert.match(gefunden[0], new RegExp(`^${name} `));
  });
