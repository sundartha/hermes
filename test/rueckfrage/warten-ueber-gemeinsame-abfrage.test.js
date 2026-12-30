import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FRAGEN,
  GRENZE,
  TAKT_MS,
  andereInstanzFragt,
  andereInstanzSetzt,
  anhaltbar,
  datenbank,
  datenbankRuhig,
  gemeinsameAbfrage,
  laufenderAnruf,
  speicher,
  zeitAnhalten,
} from "./warten-auf-testdatenbank.js";

const { makeConsultDelivery } = await import("../../src/consult/eingang.ts");

const HALTEZEIT_MS = 5_000;
const TAKTE_BIS_ZUR_HALTEZEIT = 20;
const ANLAUF_TAKTE = 3;
const RUECKFRAGE = { event: "consult", eventId: "c0", questions: FRAGEN };
const NICHTS_NEUES = { event: "none", eventId: null, questions: [] };
const ENDE = { event: "done", eventId: null, questions: [] };
const WARTET = "wartet noch";

function welt(t, { liesStaende = speicher.anrufStaende, rueckfrageGelesen = speicher.rueckfrageGelesen } = {}) {
  const { vergehen, takte } = zeitAnhalten(t);
  const aenderungen = gemeinsameAbfrage(liesStaende);
  const zustellung = makeConsultDelivery({ store: speicher, aenderungen, rueckfrageGelesen, holdMs: HALTEZEIT_MS, tickMs: TAKT_MS });
  return {
    zustellung,
    vergehen,
    takte,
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

test("Warten fünf Assistenten eines Kunden auf denselben Anruf, bekommen alle fünf die Rückfrage", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const anruf = await laufenderAnruf();
  const wartende = [];
  for (let nr = 0; nr < 5; nr += 1) wartende.push(await warte(anruf));
  await takte(ANLAUF_TAKTE);
  await andereInstanzFragt(anruf);
  await takte(2);
  assert.deepEqual(
    wartende.map(({ antwort }) => antwort),
    [RUECKFRAGE, RUECKFRAGE, RUECKFRAGE, RUECKFRAGE, RUECKFRAGE],
  );
});

test("Wartet ein Kunde auf fünf Anrufe gleichzeitig, bekommt jeder Abruf die Rückfrage aus seinem eigenen Anruf", GRENZE, async (t) => {
  const { warte, takte } = welt(t);
  const fragen = ["Passt Montag?", "Passt Dienstag?", "Passt Mittwoch?", "Passt Donnerstag?", "Passt Freitag?"];
  const anrufe = [await laufenderAnruf()];
  while (anrufe.length < fragen.length) anrufe.push(await laufenderAnruf(anrufe[0].tenantId));
  const wartende = [];
  for (const anruf of anrufe) wartende.push(await warte(anruf));
  await takte(ANLAUF_TAKTE);
  for (const [nr, anruf] of anrufe.entries()) await andereInstanzFragt(anruf, [fragen[nr]]);
  await takte(2);
  assert.deepEqual(
    wartende.map(({ antwort }) => antwort.questions ?? antwort),
    [["Passt Montag?"], ["Passt Dienstag?"], ["Passt Mittwoch?"], ["Passt Donnerstag?"], ["Passt Freitag?"]],
  );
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
