import assert from "node:assert/strict";
import { test } from "node:test";

import { mitRessourcenDesNachbaus } from "../../scripts/last/nachbau-ressourcen.mjs";
import { fasseServermeldungenZusammen } from "../../scripts/last/servermeldungen.mjs";
import { istNichtGemessen, json, ruhe, stelleRechner, TAKT_MS } from "./ressourcen-welt.js";
import { servermeldung } from "./servermeldung.js";

const LAST_BEGINN = 1_800_000_000_000;
const SERVER_GRENZEN = Object.freeze({ cpu: 0.5, speicherMb: 512 });
const DATENBANK_GRENZEN = Object.freeze({ cpu: 0.1, speicherMb: 256 });
const PROZENT = 100;
const MESSUNG = /pg_stat_database/;
const nach = (sekunden) => LAST_BEGINN + sekunden * 1000;

const RUHIG = Object.freeze({ server: [{ cpu: 10, speicher: 40 }, { cpu: 10, speicher: 40 }], datenbank: { cpu: 10, speicher: 50 }, ersatz: 10, rechner: 10, werte: { verbindungenOffen: 4, abgebrocheneTransaktionen: 100, deadlocks: 0 } });
const WAEHREND_DES_KAUFENS = Object.freeze([
  { server: [{ cpu: 20, speicher: 25 }, { cpu: 10, speicher: 25 }], datenbank: { cpu: 30, speicher: 50 }, ersatz: 10, rechner: 40, werte: { verbindungenOffen: 5, abgebrocheneTransaktionen: 101, deadlocks: 0 } },
  { server: [{ cpu: 40, speicher: 50 }, { cpu: 30, speicher: 25 }], datenbank: { cpu: 60, speicher: 50 }, ersatz: 20, rechner: 50, werte: { verbindungenOffen: 9, abgebrocheneTransaktionen: 102, deadlocks: 1 } },
  { server: [{ cpu: 60, speicher: 50 }, { cpu: 80, speicher: 65 }], datenbank: { cpu: 90, speicher: 50 }, ersatz: 30, rechner: 60, werte: { verbindungenOffen: 7, abgebrocheneTransaktionen: 103, deadlocks: 1 } },
]);
const NACH_DEM_KAUFEN = Object.freeze({ server: [{ cpu: 100, speicher: 99 }, { cpu: 100, speicher: 99 }], datenbank: { cpu: 100, speicher: 99 }, ersatz: 95, rechner: 100, werte: { verbindungenOffen: 40, abgebrocheneTransaktionen: 150, deadlocks: 5 } });
const KAEUFER = Object.freeze([
  { kaeufer: 0, angekommen: true, wartezeitMs: 4000, fertigUm: nach(12), rufnummerNachMs: 50_000 },
  { kaeufer: 1, angekommen: false, schritt: "Konto", grund: "Zeitüberschreitung", fertigUm: nach(31) },
]);
const MELDUNGEN = Object.freeze([
  { um: nach(20), inhalt: servermeldung("a", { verzoegerungMs: 40 }) },
  { um: nach(25), inhalt: servermeldung("b", { verzoegerungMs: 30 }) },
  { um: nach(80), inhalt: servermeldung("a", { verzoegerungMs: 70 }) },
  { um: nach(85), inhalt: servermeldung("b", { verzoegerungMs: 20 }) },
  { um: nach(140), inhalt: servermeldung("a", { verzoegerungMs: 900 }) },
]);

const scheitert = async () => {
  throw new Error("nicht lesbar");
};

async function messeAnsturm(t, { takte = [...WAEHREND_DES_KAUFENS, NACH_DEM_KAUFEN, NACH_DEM_KAUFEN], kaeuferBelege = KAEUFER, liesDatenbankContainer, ersatzAntwortet } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: LAST_BEGINN });
  const rechner = stelleRechner();
  let jetzt = RUHIG;
  let vergangenS = 0;
  const container = (waehle, grenzen) => {
    const stand = { cpuMs: 0 };
    return {
      grenzen,
      arbeite: () => (stand.cpuMs += (TAKT_MS * grenzen.cpu * waehle(jetzt).cpu) / PROZENT),
      lies: async () => ({ cpuMs: stand.cpuMs, speicherMb: (grenzen.speicherMb * waehle(jetzt).speicher) / PROZENT }),
    };
  };
  const server = [0, 1].map((nummer) => container((stand) => stand.server[nummer], SERVER_GRENZEN));
  const datenbank = container((stand) => stand.datenbank, DATENBANK_GRENZEN);
  const zeile = () => ({ verbindungenAktiv: 1, verbindungenWartend: 0, laengsteTransaktionS: 0, toteZeilen: 0, groesseBytes: 1, zaehltSeit: "2026-12-01", ...jetzt.werte });
  const quellen = {
    server,
    datenbank: {
      ...datenbank,
      lies: liesDatenbankContainer ?? datenbank.lies,
      adresse: "postgres://nachbau.example.invalid/hermes",
      oeffneDatenbank: async () => ({ abfrage: async (sql) => ({ rows: MESSUNG.test(sql) ? [zeile()] : [] }), schliessen: async () => undefined }),
    },
    servermeldungen: { werte: async (kaufphase) => fasseServermeldungenZusammen(MELDUNGEN, { server: 2, ...kaufphase }) },
    ersatz: "http://ersatz.example.invalid",
    abfrage: async () => (ersatzAntwortet ? ersatzAntwortet(vergangenS) : json({ cpu: jetzt.ersatz, cpuAnzahl: 1, offeneAnfragen: 1, unbekanntePfade: [] })),
    kerne: rechner.lies,
  };
  return mitRessourcenDesNachbaus(quellen, async () => {
    await ruhe();
    for (const takt of takte) {
      jetzt = takt;
      rechner.arbeite(TAKT_MS, takt.rechner);
      for (const teil of [...server, datenbank]) teil.arbeite();
      vergangenS += TAKT_MS / 1000;
      t.mock.timers.tick(TAKT_MS);
      await ruhe();
    }
    return { kaeuferBelege, verpassteStarts: 0 };
  });
}

const gerundet = ({ durchschnittProzent, hoechstProzent }) => ({ durchschnittProzent: Math.round(durchschnittProzent), hoechstProzent: Math.round(hoechstProzent) });

test("Messwerte des Ansturms gelten vom Beginn der Last, bis der letzte Käufer angekommen oder gescheitert ist, auch wenn der Rechner danach voll ausgelastet ist", async (t) => {
  const { ressourcen, gueltig } = await messeAnsturm(t);
  const { server, datenbank, ersatz, lasttreiber } = ressourcen;

  await t.test("CPU und Speicher der Server sind Durchschnitt und Höchstwert über beide Server, in Prozent ihrer Grenze", () => {
    assert.deepEqual({ cpu: gerundet(server.cpu), speicher: gerundet(server.speicher) }, { cpu: { durchschnittProzent: 40, hoechstProzent: 80 }, speicher: { durchschnittProzent: 40, hoechstProzent: 65 } });
  });

  await t.test("CPU und Speicher der Datenbank stehen in Prozent ihrer eigenen Grenze da", () => {
    assert.deepEqual({ cpu: gerundet(datenbank.cpu), speicher: gerundet(datenbank.speicher) }, { cpu: { durchschnittProzent: 60, hoechstProzent: 90 }, speicher: { durchschnittProzent: 50, hoechstProzent: 50 } });
  });

  await t.test("Verbindungen, Abbrüche und Deadlocks der Datenbank zählen nur aus dieser Zeit", () => {
    const { verbindungenOffen, abgebrocheneTransaktionen, deadlocks } = datenbank;
    assert.deepEqual({ hoechstensOffen: verbindungenOffen.hoechst, abgebrocheneTransaktionen, deadlocks }, { hoechstensOffen: 9, abgebrocheneTransaktionen: { wert: 3 }, deadlocks: { wert: 1 } });
  });

  await t.test("von den Meldungen der Server zählt noch die erste nach dieser Zeit, denn sie berichtet über die Minute davor", () => {
    assert.equal(server.eventloopP99Ms.hoechst, 70);
  });

  await t.test("die CPU von Ersatz-Server und Rechner zählt nur aus dieser Zeit, und der Lauf ist gültig", () => {
    assert.deepEqual({ ersatz: ersatz.cpuProzent, rechner: lasttreiber.cpuProzent, gueltig }, { ersatz: { durchschnitt: 20, hoechst: 30, messungen: 3 }, rechner: { durchschnitt: 50, hoechst: 60, messungen: 3 }, gueltig: true });
  });
});

const mitLast = (auslastung) => [WAEHREND_DES_KAUFENS[0], { ...WAEHREND_DES_KAUFENS[1], ...auslastung }, WAEHREND_DES_KAUFENS[2], NACH_DEM_KAUFEN];

for (const [fall, auslastung, grund] of [
  ["braucht der Ersatz-Server in einem Messtakt 81 % CPU, ist er ungültig und nennt den Ersatz-Server", { ersatz: 81 }, /Ersatz-Server.*\b81\b/],
  ["braucht der Rechner in einem Messtakt 81 % CPU, ist er ungültig und nennt die 81 %", { rechner: 81 }, /\b81 % CPU/],
]) {
  test(`Gültigkeit des Ansturms: ${fall}`, async (t) => {
    const ergebnis = await messeAnsturm(t, { takte: mitLast(auslastung) });
    assert.equal(ergebnis.gueltig, false);
    assert.match(ergebnis.grund, grund);
    assert.deepEqual(ergebnis.kaeuferBelege, KAEUFER, "die Zahlen der Käufer bleiben erhalten");
  });
}

test("Gültigkeit des Ansturms: genau 80 % CPU am Ersatz-Server und am Rechner reichen noch aus", async (t) => {
  const { gueltig, grund } = await messeAnsturm(t, { takte: mitLast({ ersatz: 80, rechner: 80 }) });
  assert.deepEqual({ gueltig, grund }, { gueltig: true, grund: undefined });
});

const BEREIT = Object.freeze({ cpu: 10, cpuAnzahl: 1, offeneAnfragen: 1, unbekanntePfade: [] });
const ersatzGestoertNach = (sekunden, stoerung) => async (vergangenS) => (sekunden.includes(vergangenS) ? stoerung() : json(BEREIT));

for (const [fall, ersatzAntwortet, grund] of [
  ["ist er in einem Messtakt nicht erreichbar, steht 1 im Grund", ersatzGestoertNach([20], scheitert), /Ersatz-Server.*\b1\b/],
  ["antwortet er in zwei Messtakten mit HTTP 500, steht 2 im Grund", ersatzGestoertNach([10, 30], () => json({}, 500)), /Ersatz-Server.*\b2\b/],
  ["schickt er in einem Messtakt etwas Unlesbares, steht 1 im Grund", ersatzGestoertNach([30], () => new Response("<html>")), /Ersatz-Server.*\b1\b/],
  ["antwortet er nie, stehen alle 3 Messtakte der Kaufphase im Grund", scheitert, /Ersatz-Server.*\b3\b/],
]) {
  test(`Ohne Antwort des Ersatz-Servers, während Käufer kaufen, ist der Ansturm ungültig: ${fall}`, async (t) => {
    const { gueltig, grund: genannt, kaeuferBelege } = await messeAnsturm(t, { ersatzAntwortet });
    assert.equal(gueltig, false, "der Lauf ist ungültig");
    assert.match(genannt, grund);
    assert.deepEqual(kaeuferBelege, KAEUFER, "die Zahlen der Käufer bleiben erhalten");
  });
}

test("Antwortet der Ersatz-Server erst nach dem letzten Käufer nicht mehr, bleibt der Ansturm gültig", async (t) => {
  const { gueltig, grund } = await messeAnsturm(t, { ersatzAntwortet: ersatzGestoertNach([40, 50], scheitert) });
  assert.deepEqual({ gueltig, grund }, { gueltig: true, grund: undefined });
});

test("Sind alle Käufer vor dem ersten vollen Messtakt fertig, bleibt der Ansturm auch ohne jede Antwort des Ersatz-Servers gültig", async (t) => {
  const { gueltig, grund } = await messeAnsturm(t, { ersatzAntwortet: scheitert, kaeuferBelege: [{ kaeufer: 0, angekommen: true, wartezeitMs: 0, fertigUm: nach(5) }] });
  assert.deepEqual({ gueltig, grund }, { gueltig: true, grund: undefined });
});

test("Sind alle Käufer vor dem ersten vollen Messtakt fertig, sind CPU und Zunahmen nicht gemessen statt 0 oder aus der Zeit danach", async (t) => {
  const { ressourcen, gueltig } = await messeAnsturm(t, { takte: [NACH_DEM_KAUFEN, NACH_DEM_KAUFEN], kaeuferBelege: [{ kaeufer: 0, angekommen: true, wartezeitMs: 0, fertigUm: nach(5) }] });
  const { server, datenbank, ersatz, lasttreiber } = ressourcen;
  istNichtGemessen(server.cpu, "CPU der Server");
  istNichtGemessen(datenbank.cpu, "CPU der Datenbank");
  istNichtGemessen(datenbank.abgebrocheneTransaktionen, "abgebrochene Transaktionen");
  istNichtGemessen(ersatz.cpuProzent, "CPU des Ersatz-Servers");
  istNichtGemessen(lasttreiber.cpuProzent, "CPU des Rechners");
  assert.equal(gueltig, true);
});

for (const [fall, stoerung, ungemessen] of [
  ["CPU und Speicher der Datenbank", { liesDatenbankContainer: scheitert }, ({ datenbank }) => [datenbank.cpu, datenbank.speicher]],
  ["der Stand des Ersatz-Servers", { ersatzAntwortet: scheitert }, ({ ersatz }) => [ersatz.cpuProzent, ersatz.offeneAnfragen]],
]) {
  test(`Lassen sich im Ansturm Messwerte nicht ablesen, stehen sie als nicht gemessen mit Grund da, und Käufer und übrige Messwerte bleiben erhalten: ${fall}`, async (t) => {
    const { ressourcen, kaeuferBelege } = await messeAnsturm(t, stoerung);
    for (const wert of ungemessen(ressourcen)) istNichtGemessen(wert, fall);
    assert.deepEqual({ kaeuferBelege, serverCpu: gerundet(ressourcen.server.cpu) }, { kaeuferBelege: KAEUFER, serverCpu: { durchschnittProzent: 40, hoechstProzent: 80 } });
  });
}
