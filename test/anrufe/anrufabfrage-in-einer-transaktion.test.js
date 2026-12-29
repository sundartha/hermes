import assert from "node:assert/strict";
import { test } from "node:test";

import { EINSTELLUNGEN_NACHLADEN_FRIST_MS } from "../../src/begriffe/speicher.ts";
import { config } from "../../src/config.ts";
import { gegenproben } from "../helpers/anruf-lesen-speicher.js";
import { warteBis } from "../pg-helpers.js";
import {
  gemessen,
  kundeMit,
  laufend,
  offeneTransaktionen,
  pruefeAufwand,
  starteAnrufansicht,
  uebersetzungLiegtVor,
  ZUSAMMENFASSUNG_DEUTSCH,
} from "./anrufansicht-auf-postgres.js";
import { eingehenderAnruf } from "./uebersetzer-attrappe.js";

const START = { timeout: 240_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_SERVER_FEHLER = 500;
const HTTP_NICHT_VERFUEGBAR = 503;
const HOECHSTENS_BEENDET = 6;
const HOECHSTENS = 10;
const VERBINDUNGEN_DES_SPEICHERS = 6;
const GEGENPROBEN = 40;
const ZUGRIFFSFRIST_MS = 5000;

const einzeln = (id) => `/api/calls/${id}`;
const aufDeutsch = (id) => `/api/calls/${id}?language=de`;

const EINSTELLUNGEN_LESEN = /\bJOIN settings\b/;

const NICHT_LESBAR = [
  { lage: "Ist der Kunde des Anrufs nicht lesbar", anweisung: /\bFROM anruf_schluessel\b/, kunde: "t_ohne_schluessel", nummer: "+4930555000709" },
  { lage: "Ist der Anruf nicht lesbar", anweisung: /\bFROM call\b/, kunde: "t_ohne_anruf", nummer: "+4930555000710" },
  { lage: "Sind die Leitungsplätze nicht lesbar", anweisung: /\bFROM leitungsplatz\b/, kunde: "t_ohne_plaetze", nummer: "+4930555000711", felder: laufend({}) },
  { lage: "Sind die Einstellungen des Kunden nicht lesbar", anweisung: EINSTELLUNGEN_LESEN, kunde: "t_ohne_einstellungen", nummer: "+4930555000712" },
  { lage: "Sind die gespeicherten Übersetzungen nicht lesbar", anweisung: /\bFROM zusammenfassung_uebersetzt\b/, kunde: "t_ohne_uebersetzung", nummer: "+4930555000713" },
  { lage: "Lässt sich die Transaktion nicht abschließen", anweisung: /^COMMIT$/, kunde: "t_ohne_abschluss", nummer: "+4930555000714" },
];

function mitZugriffsfrist(t, ms) {
  const { webhookZustellungZugriffFristMs: frueher } = config.store;
  config.store.webhookZustellungZugriffFristMs = ms;
  t.after(() => {
    config.store.webhookZustellungZugriffFristMs = frueher;
  });
}

async function langsameEinstellungenHeissenLesefrist(t, hermes) {
  const { datenbank, verwaltung } = hermes;
  await t.test("Dauert nur das Lesen der Kundeneinstellungen zu lange, meldet Hermes eine abgelaufene Lesefrist statt eines Serverfehlers", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_langsam", nummer: "+4930555000715", anrufe: [eingehenderAnruf("anruf_langsam")] });
    mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
    t.mock.method(console, "error", () => {});
    await verwaltung.query("BEGIN");
    t.after(() => verwaltung.query("ROLLBACK"));
    await verwaltung.query("LOCK TABLE settings IN ACCESS EXCLUSIVE MODE");
    datenbank.anweisungen = [];
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const abruf = abrufen(aufDeutsch("anruf_langsam"));
    await warteBis(t, { quellen: [datenbank] }, () => datenbank.anweisungen.some((sql) => EINSTELLUNGEN_LESEN.test(sql)));
    t.mock.timers.tick(EINSTELLUNGEN_NACHLADEN_FRIST_MS);
    await verwaltung.query("ROLLBACK");

    const { status, text } = await abruf;
    assert.deepEqual({ status, text }, { status: HTTP_NICHT_VERFUEGBAR, text: '{"error":"read_timeout"}' });
  });
}

async function lesefehlerWerdenGemeldet(t, hermes) {
  const { datenbank } = hermes;
  for (const { lage, anweisung, kunde, nummer, felder } of NICHT_LESBAR) {
    await t.test(`${lage}, meldet Hermes einen Fehler statt eines erfundenen Stands`, GRENZE, async (t) => {
      const callId = `anruf_${kunde}`;
      const abrufen = await kundeMit(hermes, { kunde, nummer, anrufe: [felder ? { id: callId, ...felder } : eingehenderAnruf(callId)] });
      await uebersetzungLiegtVor(hermes, { kunde, callId });
      const vorher = await abrufen(aufDeutsch(callId));
      assert.equal(vorher.status, HTTP_OK, `Ausgangslage: ohne Störung antwortet Hermes, ${vorher.text}`);

      t.mock.method(console, "error", () => {});
      t.mock.method(console, "warn", () => {});
      datenbank.stoerung = anweisung;
      t.after(() => {
        datenbank.stoerung = null;
      });
      const { antwort, anweisungen } = await gemessen(datenbank, () => abrufen(aufDeutsch(callId)));
      assert.ok(anweisungen.some((sql) => anweisung.test(sql)), "Ausgangslage: die Störung hat eine Anweisung getroffen");
      assert.equal(antwort.status, HTTP_SERVER_FEHLER, antwort.text);
    });
  }
}

test("Status und Ergebnis eines Anrufs lesen in einer kurzen Transaktion", START, async (t) => {
  const hermes = await starteAnrufansicht(t);
  if (!hermes) return;
  const { anfragen, datenbank, modell, speicher, verwaltung } = hermes;

  await t.test(`Ein beendeter Anruf braucht höchstens ${HOECHSTENS_BEENDET} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const abrufen = await kundeMit(hermes, { kunde: "t_beendet", nummer: "+4930555000701", anrufe: [eingehenderAnruf("anruf_beendet")] });
    const messung = await gemessen(datenbank, () => abrufen(einzeln("anruf_beendet")));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    const { id, status, summary } = messung.antwort.body;
    assert.deepEqual({ id, status, summary }, { id: "anruf_beendet", status: "completed", summary: "The dental office moved the appointment to Thursday." });
    pruefeAufwand(messung, HOECHSTENS_BEENDET);
  });

  await t.test(`Ein Anruf, der auf eine freie Leitung wartet, braucht höchstens ${HOECHSTENS} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const abrufen = await kundeMit(hermes, { kunde: "t_wartend", nummer: "+4930555000702", anrufe: [laufend({ id: "anruf_wartet" })] });
    const messung = await gemessen(datenbank, () => abrufen(einzeln("anruf_wartet")));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    const { id, status, queued } = messung.antwort.body;
    assert.deepEqual({ id, status, queued }, { id: "anruf_wartet", status: "active", queued: true });
    pruefeAufwand(messung, HOECHSTENS);
  });

  await t.test(`Ein Ergebnis mit schon gespeicherter Übersetzung braucht höchstens ${HOECHSTENS} Anweisungen über eine Verbindung`, GRENZE, async () => {
    const kunde = "t_uebersetzt";
    const abrufen = await kundeMit(hermes, { kunde, nummer: "+4930555000703", anrufe: [eingehenderAnruf("anruf_uebersetzt")] });
    await uebersetzungLiegtVor(hermes, { kunde, callId: "anruf_uebersetzt" });
    const messung = await gemessen(datenbank, () => abrufen(aufDeutsch("anruf_uebersetzt")));
    assert.equal(messung.antwort.status, HTTP_OK, messung.antwort.text);
    assert.equal(messung.antwort.body.summary, ZUSAMMENFASSUNG_DEUTSCH);
    pruefeAufwand(messung, HOECHSTENS);
  });

  await t.test("Während das Sprachmodell das Ergebnis übersetzt, ist keine Transaktion offen", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_neu_uebersetzt", nummer: "+4930555000704", anrufe: [eingehenderAnruf("anruf_neu")] });
    modell.lage.gehalten = [];
    t.after(() => modell.freigeben());
    const abruf = abrufen(aufDeutsch("anruf_neu"));
    await Promise.race([abruf, warteBis(t, { quellen: [modell.ereignisse] }, () => modell.lage.gehalten.length > 0)]);
    assert.equal(modell.lage.gehalten.length, 1, "Übersetzungen, auf die der Abruf gerade wartet");
    assert.deepEqual(await offeneTransaktionen(hermes), [], "offene Transaktionen und ihre letzte Anweisung");

    modell.freigeben();
    const { status, text, body } = await abruf;
    assert.equal(status, HTTP_OK, text);
    assert.equal(body.summary, ZUSAMMENFASSUNG_DEUTSCH);
  });

  await t.test("Der Anruf eines anderen Kunden sieht aus wie ein unbekannter, und seine Texte gehen nicht an das Sprachmodell", GRENZE, async () => {
    await kundeMit(hermes, { kunde: "t_eigentuemer", nummer: "+4930555000705", anrufe: [eingehenderAnruf("anruf_fremd"), laufend({ id: "anruf_fremd_wartet" })] });
    const abrufen = await kundeMit(hermes, { kunde: "t_neugierig", nummer: "+4930555000706", anrufe: [] });
    const vorher = modell.ergebnisAnfragen().length;
    const antworten = [];
    for (const pfad of [einzeln("anruf_unbekannt"), aufDeutsch("anruf_unbekannt"), einzeln("anruf_fremd"), aufDeutsch("anruf_fremd"), einzeln("anruf_fremd_wartet")]) {
      const { status, text } = await abrufen(pfad);
      antworten.push({ pfad, status, text });
    }
    const nichtGefunden = { status: HTTP_NICHT_GEFUNDEN, text: '{"error":"not_found"}' };
    assert.deepEqual(antworten, [
      { pfad: "/api/calls/anruf_unbekannt", ...nichtGefunden },
      { pfad: "/api/calls/anruf_unbekannt?language=de", ...nichtGefunden },
      { pfad: "/api/calls/anruf_fremd", ...nichtGefunden },
      { pfad: "/api/calls/anruf_fremd?language=de", ...nichtGefunden },
      { pfad: "/api/calls/anruf_fremd_wartet", ...nichtGefunden },
    ]);
    assert.equal(modell.ergebnisAnfragen().length - vorher, 0, "Übersetzungen, die der fremde Abruf ausgelöst hat");
  });

  await t.test("Fragen so viele Abrufe, wie es Verbindungen gibt, nach einem Anruf, der noch angelegt wird, warten sie ohne offene Transaktion und zeigen ihn dann", GRENZE, async (t) => {
    const kunde = "t_anlegen";
    const abrufen = await kundeMit(hermes, { kunde, nummer: "+4930555000707", anrufe: [] });
    const anlegen = datenbank.halteNaechsteVerbindungAn();
    t.after(() => anlegen.weiter());
    const { id } = speicher.createCall({ direction: "outbound", from: "+4930555000707", to: "+4915112340707", goal: "Tisch bestellen", tenantId: kunde, provider: "telnyx" });
    const angelegt = speicher.persistCall(id);
    await anlegen.angekommen;

    const vorher = anfragen.anzahl;
    const abrufe = Array.from({ length: VERBINDUNGEN_DES_SPEICHERS }, () => abrufen(einzeln(id)));
    await warteBis(t, { quellen: [anfragen] }, () => anfragen.anzahl - vorher === VERBINDUNGEN_DES_SPEICHERS);
    await gegenproben(verwaltung, GEGENPROBEN);
    const offenBeimWarten = await offeneTransaktionen(hermes);
    anlegen.weiter();
    await angelegt;

    const gezeigt = (await Promise.all(abrufe)).map(({ status, body }) => ({ status, ziel: body?.goal }));
    assert.deepEqual(gezeigt, Array.from({ length: VERBINDUNGEN_DES_SPEICHERS }, () => ({ status: HTTP_OK, ziel: "Tisch bestellen" })));
    assert.deepEqual(offenBeimWarten, [], "offene Transaktionen beim Warten und ihre letzte Anweisung");
  });

  await t.test("Schon die Suche nach dem Kunden eines Anrufs bricht die Datenbank nach 4 Sekunden ab, wie das Lesen des Anrufs", GRENZE, async (t) => {
    const abrufen = await kundeMit(hermes, { kunde: "t_frist", nummer: "+4930555000708", anrufe: [eingehenderAnruf("anruf_frist")] });
    mitZugriffsfrist(t, ZUGRIFFSFRIST_MS);
    Object.assign(datenbank, { fristenBei: /\bFROM (anruf_schluessel|call)\b/, fristen: [] });
    t.after(() => {
      datenbank.fristenBei = null;
    });
    const { status, text } = await abrufen(einzeln("anruf_frist"));
    assert.equal(status, HTTP_OK, text);
    const fristen = await Promise.all(datenbank.fristen);
    assert.ok(fristen.length > 0, "Ausgangslage: der Abruf hat Kunde und Anruf gesucht");
    assert.deepEqual(fristen, fristen.map(() => ({ anweisung: "4s", sperre: "4s" })));
  });

  await langsameEinstellungenHeissenLesefrist(t, hermes);
  await lesefehlerWerdenGemeldet(t, hermes);
});
