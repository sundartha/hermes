import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const GRENZE = { timeout: 240_000 };
const TAKT_MS = 250;
const HALTEZEIT_MS = 5_000;
const TAKTE_BIS_ZUR_HALTEZEIT = 20;
const ANLAUF_TAKTE = 3;
const RUHIGE_RUNDEN = 5;
const FRAGEN = ["Passt Donnerstag um zehn?"];
const RUECKFRAGE = { event: "consult", eventId: "c0", questions: FRAGEN };
const NICHTS_NEUES = { event: "none", eventId: null, questions: [] };
const ENDE = { event: "done", eventId: null, questions: [] };
const WARTET = "wartet noch";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufPglite, sqlWieHermes } = await import("../abrechnung/server-mit-testdatenbank.js");
poolAufPglite(await pgliteAlsRolleOhneSuperuser());

const datenbank = { ausgeliehen: 0, offen: 0 };
const PglitePool = pg.Pool;
pg.Pool = class GezaehlterPool extends PglitePool {
  async connect() {
    datenbank.ausgeliehen += 1;
    datenbank.offen += 1;
    const verbindung = await super.connect();
    const loslassen = verbindung.release;
    verbindung.release = (...werte) => {
      verbindung.release = loslassen;
      datenbank.offen -= 1;
      loslassen(...werte);
    };
    return verbindung;
  }
};

const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
const { makeAnrufAenderungen, makeConsultDelivery } = await import("../../src/consult/eingang.ts");

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

async function datenbankRuhig() {
  for (let ruhig = 0; ruhig < RUHIGE_RUNDEN; ruhig += 1) {
    await naechsteRunde();
    if (datenbank.offen > 0) ruhig = -1;
  }
}

const echtenWeckerLoeschen = clearTimeout;

function uhrDieBeimLoeschenKeinenAnderenWeckerTrifft(t) {
  let vergangen = 0;
  const wecker = new Set();
  steuereTestUhr({ art: "anhalten" });
  t.mock.method(globalThis, "setTimeout", (aufwachen, ms) => {
    const gestellt = { faellig: vergangen + ms, aufwachen };
    wecker.add(gestellt);
    return gestellt;
  });
  t.mock.method(globalThis, "clearTimeout", (gestellt) => {
    if (!wecker.delete(gestellt)) echtenWeckerLoeschen(gestellt);
  });
  return {
    vorstellen(ms) {
      vergangen += ms;
      steuereTestUhr({ art: "vorstellen", ms });
      for (const gestellt of [...wecker].filter(({ faellig }) => faellig <= vergangen)) {
        wecker.delete(gestellt);
        gestellt.aufwachen();
      }
    },
  };
}

function welt(t, { liesStaende = speicher.anrufStaende, rueckfrageGelesen = speicher.rueckfrageGelesen } = {}) {
  const uhr = uhrDieBeimLoeschenKeinenAnderenWeckerTrifft(t);
  const aenderungen = makeAnrufAenderungen({ liesStaende, tickMs: TAKT_MS });
  const zustellung = makeConsultDelivery({ store: speicher, aenderungen, rueckfrageGelesen, holdMs: HALTEZEIT_MS, tickMs: TAKT_MS });
  const vergehen = async (ms) => {
    uhr.vorstellen(ms);
    await datenbankRuhig();
  };
  return {
    zustellung,
    vergehen,
    async takte(anzahl) {
      for (let takt = 0; takt < anzahl; takt += 1) await vergehen(TAKT_MS);
    },
    async warte({ callId, tenantId }, signal) {
      const wartender = { antwort: WARTET };
      zustellung.waitForEvent({ callId, tenantId, afterEventId: null, signal }).then(
        (ereignis) => (wartender.antwort = ereignis),
        (fehler) => (wartender.antwort = `Fehler: ${fehler.message}`),
      );
      await datenbankRuhig();
      return wartender;
    },
  };
}

let laufendeNummer = 0;
async function laufenderAnruf() {
  laufendeNummer += 1;
  const tenantId = `kunde_${laufendeNummer}`;
  await alsKunde(tenantId, "INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [tenantId]);
  const { id: callId } = speicher.createCall({ direction: "outbound", from: "+4930555000700", to: "+4915112340000", goal: "Termin", tenantId });
  await speicher.persistCall(callId);
  return { callId, tenantId };
}

async function alsKunde(tenantId, text, werte) {
  await sqlWieHermes("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  const { rows } = await sqlWieHermes(text, werte);
  await sqlWieHermes("SELECT set_config('app.current_tenant', '', false)");
  return rows;
}

const andereInstanzFragt = ({ callId, tenantId }) =>
  alsKunde(tenantId, "UPDATE call SET consults = $2::jsonb WHERE id = $1", [callId, JSON.stringify([{ id: "c0", seq: 0, questions: FRAGEN, status: "open" }])]);

const andereInstanzSetzt = ({ callId, tenantId }, { status, auswertung }) =>
  alsKunde(tenantId, "UPDATE call SET status = $2, auswertung = $3 WHERE id = $1", [callId, status, auswertung]);

function anhaltbar(liesStaende) {
  const lage = { gestartet: 0, tor: null, oeffnen: () => {} };
  return {
    lage,
    anhalten() {
      lage.tor = new Promise((oeffnen) => {
        lage.oeffnen = oeffnen;
      });
    },
    async liesStaende(callIds) {
      lage.gestartet += 1;
      await lage.tor;
      return liesStaende(callIds);
    },
  };
}

test("Wer auf einen Anruf wartet, bekommt eine auf einer anderen Instanz gestellte Rückfrage spätestens nach zwei Takten", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const anruf = await laufenderAnruf();
  const wartender = await warte(anruf);
  await takte(ANLAUF_TAKTE);
  assert.equal(wartender.antwort, WARTET);
  await andereInstanzFragt(anruf);
  await takte(2);
  assert.deepEqual(wartender.antwort, RUECKFRAGE);
});

test("Endet der Anruf auf einer anderen Instanz, kommt das Ende erst, wenn sein Ergebnis ausgewertet ist, dann spätestens nach zwei Takten", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const anruf = await laufenderAnruf();
  const wartender = await warte(anruf);
  await takte(ANLAUF_TAKTE);
  await andereInstanzSetzt(anruf, { status: "completed", auswertung: "offen" });
  await takte(ANLAUF_TAKTE);
  assert.equal(wartender.antwort, WARTET, "die Auswertung läuft noch");
  await andereInstanzSetzt(anruf, { status: "completed", auswertung: "fertig" });
  await takte(2);
  assert.deepEqual(wartender.antwort, ENDE);
});

for (const anzahl of [1, 100])
  test(`Warten ${anzahl} Assistenten auf je einen ruhigen Anruf, fragt die Instanz die Datenbank je Takt genau einmal`, GRENZE, async (t) => {
    const { warte, takte, zustellung } = welt(t);
    const wartende = [];
    for (let nr = 0; nr < anzahl; nr += 1) wartende.push(await warte(await laufenderAnruf()));
    await takte(ANLAUF_TAKTE);
    const jeTakt = [];
    for (let takt = 0; takt < 4; takt += 1) {
      const vorher = datenbank.ausgeliehen;
      await takte(1);
      jeTakt.push(datenbank.ausgeliehen - vorher);
    }
    assert.deepEqual(jeTakt, [1, 1, 1, 1], "Transaktionen in vier aufeinanderfolgenden Takten");
    assert.equal(wartende.filter(({ antwort }) => antwort === WARTET).length, anzahl, "alle warten noch");
    zustellung.releaseOpenPolls();
    await takte(2);
  });

test("Wartet niemand mehr, fragt die Instanz die Datenbank nicht, und wer danach wartet, bekommt seine Rückfrage", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const erster = await laufenderAnruf();
  const fertig = await warte(erster);
  await andereInstanzFragt(erster);
  await takte(2);
  assert.deepEqual(fertig.antwort, RUECKFRAGE);
  await takte(1);
  const vorher = datenbank.ausgeliehen;
  await takte(4);
  assert.equal(datenbank.ausgeliehen - vorher, 0, "Transaktionen in vier Takten ohne Wartende");

  const zweiter = await laufenderAnruf();
  const wartender = await warte(zweiter);
  await takte(ANLAUF_TAKTE);
  await andereInstanzFragt(zweiter);
  await takte(2);
  assert.deepEqual(wartender.antwort, RUECKFRAGE);
});

test("Warten zwei Kunden auf derselben Instanz, bekommt nur der Kunde die Rückfrage, in dessen Anruf sie gestellt wurde", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const anrufA = await laufenderAnruf();
  const anrufB = await laufenderAnruf();
  const kundeA = await warte(anrufA);
  const kundeB = await warte(anrufB);
  await takte(ANLAUF_TAKTE);
  await andereInstanzFragt(anrufA);
  await takte(2);
  assert.deepEqual(kundeA.antwort, RUECKFRAGE);
  assert.equal(kundeB.antwort, WARTET);
  await takte(TAKTE_BIS_ZUR_HALTEZEIT);
  assert.deepEqual(kundeB.antwort, NICHTS_NEUES);
});

test("Bricht einer von zwei Assistenten am selben Anruf sein Warten ab, bekommt der andere die Rückfrage trotzdem", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const anruf = await laufenderAnruf();
  const abbruch = new AbortController();
  const abgebrochen = await warte(anruf, abbruch.signal);
  const wartender = await warte(anruf);
  await takte(ANLAUF_TAKTE);
  abbruch.abort();
  await takte(1);
  assert.deepEqual(abgebrochen.antwort, NICHTS_NEUES);
  await andereInstanzFragt(anruf);
  await takte(2);
  assert.deepEqual(wartender.antwort, RUECKFRAGE);
});

test("Kommt die Rückfrage, nachdem der Wartende gelesen hat, aber vor der ersten gemeinsamen Abfrage, geht sie nicht verloren", GRENZE, async (t) => {
  const abfrage = anhaltbar(speicher.anrufStaende);
  abfrage.anhalten();
  const { warte, takte } = welt(t, abfrage);
  const anruf = await laufenderAnruf();
  const wartender = await warte(anruf);
  await takte(1);
  assert.equal(abfrage.lage.gestartet, 1, "die erste gemeinsame Abfrage läuft");
  await andereInstanzFragt(anruf);
  abfrage.lage.oeffnen();
  await takte(2);
  assert.deepEqual(wartender.antwort, RUECKFRAGE);
});

test("Scheitert die gemeinsame Abfrage, bekommt der Wartende keinen Fehler und danach seine Rückfrage", GRENZE, async (t) => {
  const lage = { gestoert: false };
  const liesStaende = async (callIds) => {
    if (lage.gestoert) throw new Error("Datenbank antwortet nicht");
    return speicher.anrufStaende(callIds);
  };
  const { warte, takte } = welt(t, { liesStaende });
  const anruf = await laufenderAnruf();
  const wartender = await warte(anruf);
  await takte(ANLAUF_TAKTE);
  lage.gestoert = true;
  await takte(2);
  assert.equal(wartender.antwort, WARTET);
  await andereInstanzFragt(anruf);
  lage.gestoert = false;
  await takte(2);
  assert.deepEqual(wartender.antwort, RUECKFRAGE);
});

function mitLesestoerung() {
  const lage = { gestoert: false, gescheitert: 0 };
  const rueckfrageGelesen = async (...anfrage) => {
    if (!lage.gestoert) return speicher.rueckfrageGelesen(...anfrage);
    lage.gescheitert += 1;
    throw new Error("Datenbank antwortet nicht");
  };
  return { lage, rueckfrageGelesen };
}

test("Scheitert das Lesen einer neuen Rückfrage, bekommt der Wartende sie, sobald das Lesen wieder gelingt", GRENZE, async (t) => {
  const { lage, rueckfrageGelesen } = mitLesestoerung();
  const { warte, takte } = welt(t, { rueckfrageGelesen });
  const anruf = await laufenderAnruf();
  const wartender = await warte(anruf);
  await takte(ANLAUF_TAKTE);
  lage.gestoert = true;
  await andereInstanzFragt(anruf);
  await takte(2);
  assert.ok(lage.gescheitert > 0, "der Wartende hat zu lesen versucht");
  assert.equal(wartender.antwort, WARTET);
  lage.gestoert = false;
  await takte(1);
  assert.deepEqual(wartender.antwort, RUECKFRAGE);
});

for (const { fall, takteBisZurStoerung } of [
  { fall: "ab der ersten Lesung", takteBisZurStoerung: 0 },
  { fall: "nach einer gelungenen Lesung", takteBisZurStoerung: ANLAUF_TAKTE },
])
  test(`Scheitert das Lesen ${fall} bis zum Ende der Haltezeit, bekommt der Wartende „nichts Neues“ statt eines Fehlers`, GRENZE, async (t) => {
    const { lage, rueckfrageGelesen } = mitLesestoerung();
    lage.gestoert = takteBisZurStoerung === 0;
    const { warte, takte } = welt(t, { rueckfrageGelesen });
    const anruf = await laufenderAnruf();
    const wartender = await warte(anruf);
    await takte(takteBisZurStoerung);
    lage.gestoert = true;
    await andereInstanzFragt(anruf);
    await takte(TAKTE_BIS_ZUR_HALTEZEIT - takteBisZurStoerung);
    assert.deepEqual(wartender.antwort, NICHTS_NEUES);
  });

test("Hängt die gemeinsame Abfrage, startet keine zweite daneben, und das Warten endet trotzdem genau an der Haltezeit", GRENZE, async (t) => {
  const abfrage = anhaltbar(speicher.anrufStaende);
  abfrage.anhalten();
  const { warte, takte, vergehen } = welt(t, abfrage);
  const wartender = await warte(await laufenderAnruf());
  await takte(TAKTE_BIS_ZUR_HALTEZEIT - 1);
  await vergehen(TAKT_MS - 1);
  assert.equal(wartender.antwort, WARTET, "eine Millisekunde vor Ende der Haltezeit");
  await vergehen(1);
  assert.deepEqual(wartender.antwort, NICHTS_NEUES);
  assert.equal(abfrage.lage.gestartet, 1, "gestartete gemeinsame Abfragen");
  abfrage.lage.oeffnen();
  await datenbankRuhig();
});

test("Hängt die gemeinsame Abfrage beim Herunterfahren, endet das Warten trotzdem binnen eines Takts", GRENZE, async (t) => {
  const abfrage = anhaltbar(speicher.anrufStaende);
  abfrage.anhalten();
  const { warte, takte, zustellung } = welt(t, abfrage);
  const wartender = await warte(await laufenderAnruf());
  await takte(2);
  assert.equal(wartender.antwort, WARTET);
  zustellung.releaseOpenPolls();
  await takte(1);
  assert.deepEqual(wartender.antwort, NICHTS_NEUES);
  abfrage.lage.oeffnen();
  await datenbankRuhig();
});
