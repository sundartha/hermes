import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { starteLebenszeichen } from "../../src/betrieb/eingang.ts";
import { warteBis } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { starteWeiche } from "./einfrierbare-leitung.js";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { ohneZuWarten } from "./speicher-mit-haltestellen.js";

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 20;
const GRENZE_MS = 20;
const MESSTAKT_MS = 10;
const SPRUNG_MS = GRENZE_MS + 1;
const LANGER_TAKT_MS = 200;
const HOEHERE_GRENZE_MS = 30;
const ANHALTEN_MS = 50;
const ADRESSE = "http://127.0.0.1:9/herzschlag";
const DATENBANKFRIST_MS = 1000;
const KURZE_MELDEFRIST_MS = 50;
const GESUNDE_TAKTE = 5;
const TAKTE_WAEHREND_DIE_DATENBANK_HAENGT = 4;
const LANGE_MELDEFRIST_MS = 60_000;
const ERFUNDENER_TOKEN = "erfundenes-lebenszeichen-token";
const HTTP_OK = 200;
const HTTP_FEHLER = 500;

const antwortetMit = (status) => async () => new Response(null, { status });
const antwortetNie = (_adresse, { signal }) =>
  new Promise((_fertig, scheitern) => {
    signal.addEventListener("abort", () => scheitern(signal.reason), { once: true });
  });

function gestellteUhr() {
  const uhr = { jetztMs: 1000, geplant: [] };
  uhr.zeit = {
    jetzt: () => uhr.jetztMs,
    planeTakt: (aufgabe, abstandMs) => uhr.geplant.push({ aufgabe, abstandMs }),
  };
  uhr.stelle = (ms) => {
    uhr.jetztMs += ms;
  };
  uhr.takt = (abstandMs) => uhr.geplant.find((eintrag) => eintrag.abstandMs === abstandMs).aufgabe;
  return uhr;
}

async function pgSpeicher() {
  const db = await neueTestdatenbank();
  return pgSpeicherKonfiguration(await db.adresse());
}

function meldungenAufzeichnen(t, antworte) {
  const meldungen = [];
  t.mock.method(globalThis, "fetch", (adresse, optionen) => {
    meldungen.push(String(adresse));
    return antworte(adresse, optionen);
  });
  return meldungen;
}

function warnungenAufzeichnen(t) {
  const warnungen = Object.assign(new EventEmitter(), { zeilen: [] });
  t.mock.method(console, "warn", (...teile) => {
    warnungen.zeilen.push(teile.join(" "));
    warnungen.emit("aenderung");
  });
  warnungen.bis = (anzahl) => warteBis(t, { quellen: [warnungen] }, () => warnungen.zeilen.length >= anzahl);
  return warnungen;
}

function datenbankfristAnhalten(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
}

async function starteMitUhr(
  t,
  uhr,
  { adresse = ADRESSE, taktMs = TAKT_MS, grenzeMs = GRENZE_MS, fristMs = DATENBANKFRIST_MS, antworte = antwortetMit(HTTP_OK), speicher } = {},
) {
  const datenbank = speicher ?? (await pgSpeicher());
  const meldungen = meldungenAufzeichnen(t, antworte);
  datenbankfristAnhalten(t);
  starteLebenszeichen(
    {
      herzschlagUrl: adresse,
      herzschlagTaktMs: taktMs,
      herzschlagVerzugGrenzeMs: grenzeMs,
      herzschlagFristMs: fristMs,
    },
    datenbank,
    uhr.zeit,
  );
  return meldungen;
}

function assertOhneAdresse(zeilen) {
  const { host, pathname } = new URL(ADRESSE);
  for (const teil of [host, pathname]) {
    assert.equal(zeilen.join("\n").includes(teil), false, "Lebenszeichen: ein Teil der Herzschlag-Adresse steht im Log");
  }
}

test("Lebenszeichen: vor dem ersten Takt geht keine Meldung hinaus, danach je gesundem Takt genau eine und keine Warnung", async (t) => {
  const warnungen = warnungenAufzeichnen(t);
  const uhr = gestellteUhr();
  const meldungen = await starteMitUhr(t, uhr);
  const herzschlag = uhr.takt(TAKT_MS);
  assert.deepEqual(meldungen, [], "Lebenszeichen: Meldung schon vor dem ersten Takt");
  for (let takt = 1; takt <= GESUNDE_TAKTE; takt += 1) {
    uhr.stelle(TAKT_MS);
    await herzschlag();
    assert.deepEqual(meldungen, Array(takt).fill(ADRESSE), `Lebenszeichen: nach Takt ${takt} nicht genau ${takt} Meldungen`);
  }
  assert.deepEqual(warnungen.zeilen, [], "Lebenszeichen: Warnung, obwohl das Ziel jede Meldung mit 200 annimmt");
});

for (const { beschreibung, adresse } of [
  { beschreibung: "ohne Adresse", adresse: "" },
  { beschreibung: "mit einer Adresse aus lauter Leerzeichen", adresse: "   " },
]) {
  test(`Lebenszeichen: ${beschreibung} versucht Hermes keine Meldung`, async (t) => {
    const warnungen = warnungenAufzeichnen(t);
    const uhr = gestellteUhr();
    const meldungen = await starteMitUhr(t, uhr, { adresse });
    uhr.stelle(TAKT_MS);
    for (const { aufgabe } of uhr.geplant) await aufgabe();
    assert.deepEqual(meldungen, [], "Lebenszeichen: Meldung ohne Adresse");
    assert.deepEqual(warnungen.zeilen, [], "Lebenszeichen: gescheiterter Meldeversuch ohne Adresse");
  });
}

test("Lebenszeichen: solange die Datenbank hängt, bleibt es bei einer Prüfverbindung und keine Meldung geht hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { databaseUrl } = await pgSpeicher();
  const weiche = await starteWeiche(new URL(databaseUrl));
  try {
    const adresse = new URL(databaseUrl);
    adresse.hostname = "127.0.0.1";
    adresse.port = String(weiche.port);
    const uhr = gestellteUhr();
    const meldungen = await starteMitUhr(t, uhr, { speicher: pgSpeicherKonfiguration(adresse.href) });
    const herzschlag = uhr.takt(TAKT_MS);
    uhr.stelle(TAKT_MS);
    await herzschlag();
    assert.equal(meldungen.length, 1, "Lebenszeichen: gesunder Takt meldet nicht");

    weiche.einfrieren();
    const vorher = weiche.angenommen();
    uhr.stelle(TAKT_MS);
    const haengendePruefung = herzschlag();
    await warteBis(t, { quellen: [weiche.ereignisse] }, () => weiche.angenommen() > vorher);
    for (let takt = 1; takt <= TAKTE_WAEHREND_DIE_DATENBANK_HAENGT; takt += 1) {
      uhr.stelle(TAKT_MS);
      await Promise.race([herzschlag(), once(weiche.ereignisse, "aenderung")]);
      assert.equal(weiche.angenommen() - vorher, 1, `Lebenszeichen: Prüfverbindungen nach ${takt} weiteren Takten bei hängender Datenbank`);
    }

    weiche.abreissen();
    await haengendePruefung;
    assert.equal(meldungen.length, 1, "Lebenszeichen: Meldung trotz hängender Datenbank");
  } finally {
    weiche.schliessen();
  }
});

test("Lebenszeichen: antwortet das Ziel mit 500, kommt je Takt genau eine Meldung und eine Warnung ohne Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const warnungen = warnungenAufzeichnen(t);
  const uhr = gestellteUhr();
  const meldungen = await starteMitUhr(t, uhr, { antworte: antwortetMit(HTTP_FEHLER) });
  const herzschlag = uhr.takt(TAKT_MS);
  for (const takt of [1, 2]) {
    uhr.stelle(TAKT_MS);
    await herzschlag();
    await warnungen.bis(takt);
    t.mock.timers.tick(TAKT_MS - 1);
    assert.equal(meldungen.length, takt, "Lebenszeichen: gescheiterte Meldung wurde vor dem nächsten Takt wiederholt");
    assert.equal(warnungen.zeilen.length, takt, "Lebenszeichen: nicht genau eine Warnung je gescheiterter Meldung");
    assert.match(warnungen.zeilen.at(-1), /500/);
  }
  assertOhneAdresse(warnungen.zeilen);
});

test("Lebenszeichen: antwortet das Ziel nie, bricht die Meldung nach ihrer Frist ohne weiteren Takt ab und nennt TimeoutError", { timeout: ZEITGRENZE_MS }, async (t) => {
  const warnungen = warnungenAufzeichnen(t);
  const uhr = gestellteUhr();
  const meldungen = await starteMitUhr(t, uhr, { fristMs: KURZE_MELDEFRIST_MS, antworte: antwortetNie });
  uhr.stelle(TAKT_MS);
  await uhr.takt(TAKT_MS)();
  await warnungen.bis(1);
  assert.equal(meldungen.length, 1);
  assert.equal(warnungen.zeilen.length, 1);
  assert.match(warnungen.zeilen[0], /TimeoutError/);
  assertOhneAdresse(warnungen.zeilen);
});

test("Lebenszeichen: lehnt das Ziel die Verbindung ab, kommt im nächsten Takt wieder eine Meldung, und keine Warnung nennt die Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const warnungen = warnungenAufzeichnen(t);
  const uhr = gestellteUhr();
  const abgelehnt = async () => {
    throw new TypeError(`fetch failed: ${ADRESSE}`, { cause: Object.assign(new Error(`connect ${ADRESSE}`), { code: "ECONNREFUSED" }) });
  };
  const meldungen = await starteMitUhr(t, uhr, { antworte: abgelehnt });
  for (const takt of [1, 2]) {
    uhr.stelle(TAKT_MS);
    await uhr.takt(TAKT_MS)();
    await warnungen.bis(takt);
  }
  assert.deepEqual(meldungen, [ADRESSE, ADRESSE]);
  assertOhneAdresse(warnungen.zeilen);
});

test("Lebenszeichen: antwortet das Ziel nie, hält die offene Meldung die nächsten Takte nicht auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const uhr = gestellteUhr();
  const signale = [];
  const merktSignal = (adresse, optionen) => {
    signale.push(optionen.signal);
    return antwortetNie(adresse, optionen);
  };
  const meldungen = await starteMitUhr(t, uhr, { fristMs: LANGE_MELDEFRIST_MS, antworte: merktSignal });
  for (const takt of [1, 2, 3]) {
    uhr.stelle(TAKT_MS);
    await ohneZuWarten(uhr.takt(TAKT_MS)(), `Takt ${takt} wartet auf eine offene Meldung`);
  }
  assert.equal(meldungen.length, 3);
  assert.deepEqual(signale.map((signal) => signal.aborted), [false, false, false], "alle drei Meldungen sind noch offen");
});

for (const { beschreibung, adresse } of [
  { beschreibung: "in Anführungszeichen", adresse: `"https://herzschlag.example.test/${ERFUNDENER_TOKEN}"` },
  { beschreibung: "ohne Schema und mit Leerzeichen", adresse: ` herzschlag.example.test/${ERFUNDENER_TOKEN} ` },
]) {
  test(`Lebenszeichen: eine Adresse ${beschreibung} wirft Hermes nicht um, und weder Host noch Token stehen in der Warnung`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const echterAbruf = globalThis.fetch;
    const warnungen = warnungenAufzeichnen(t);
    const uhr = gestellteUhr();
    await starteMitUhr(t, uhr, { adresse, antworte: echterAbruf });
    uhr.stelle(TAKT_MS);
    await uhr.takt(TAKT_MS)();
    await warnungen.bis(1);
    for (const teil of ["herzschlag.example.test", ERFUNDENER_TOKEN]) {
      assert.equal(warnungen.zeilen.join("\n").includes(teil), false, `die Warnung nennt ${teil}`);
    }
  });
}

test("Lebenszeichen: ein Sprung der Uhr über der Grenze verhindert die Meldung, im nächsten Takt kommt sie wieder", async (t) => {
  const uhr = gestellteUhr();
  const meldungen = await starteMitUhr(t, uhr);
  const herzschlag = uhr.takt(TAKT_MS);
  uhr.stelle(TAKT_MS);
  await herzschlag();
  assert.equal(meldungen.length, 1, "Lebenszeichen: gesunder Takt meldet nicht");
  uhr.stelle(TAKT_MS + SPRUNG_MS);
  await herzschlag();
  assert.equal(meldungen.length, 1, "Lebenszeichen: Takt nach dem Sprung meldet trotz Verzug");
  uhr.stelle(TAKT_MS);
  await herzschlag();
  assert.equal(meldungen.length, 2, "Lebenszeichen: nach dem Verzug kommt keine Meldung mehr");
  assert.equal(meldungen[0], ADRESSE);
});

test("Lebenszeichen: ein Verzug nur im Messtakt verhindert die nächste Meldung", async (t) => {
  const uhr = gestellteUhr();
  const meldungen = await starteMitUhr(t, uhr, { taktMs: LANGER_TAKT_MS, grenzeMs: HOEHERE_GRENZE_MS });
  const herzschlag = uhr.takt(LANGER_TAKT_MS);
  const messung = uhr.takt(MESSTAKT_MS);
  uhr.stelle(ANHALTEN_MS);
  messung();
  uhr.stelle(LANGER_TAKT_MS - ANHALTEN_MS);
  await herzschlag();
  assert.equal(meldungen.length, 0, "Lebenszeichen: Messverzug verhindert die Meldung nicht");
  uhr.stelle(LANGER_TAKT_MS);
  await herzschlag();
  assert.equal(meldungen.length, 1, "Lebenszeichen: nach dem Messverzug kommt keine Meldung mehr");
});

test("Lebenszeichen: ohne eingespeiste Uhr läuft die echte Uhr und der Takt meldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const speicher = await pgSpeicher();
  const gemeldet = Promise.withResolvers();
  const meldungen = meldungenAufzeichnen(t, (adresse) => {
    gemeldet.resolve();
    return antwortetMit(HTTP_OK)(adresse);
  });
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  starteLebenszeichen(
    {
      herzschlagUrl: ADRESSE,
      herzschlagTaktMs: TAKT_MS,
      herzschlagVerzugGrenzeMs: 60000,
      herzschlagFristMs: DATENBANKFRIST_MS,
    },
    speicher,
  );
  t.mock.timers.tick(TAKT_MS);
  await gemeldet.promise;
  assert.deepEqual(meldungen, [ADRESSE]);
});
