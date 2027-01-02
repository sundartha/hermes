import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { config } from "../../src/config.ts";
import { anrufedaten } from "../../src/anrufe/eingang.ts";
import { oeffneSpeicher } from "../../src/store/eingang.js";
import { mitVerbindung } from ".././gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle, verwaltungArbeitetFuer } from ".././gemeinsam/test-rolle.js";
import { beendeAnrufOhneLeitung, legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { startEmpfaenger, warteAufExport } from ".././gemeinsam/otlp-empfaenger.js";
import { pgSpeicherKonfiguration } from ".././gemeinsam/pg-start-umgebung.js";

const TOKEN = "t".repeat(20);
const BELEGT = "hermes.lines.occupied";
const KAPAZITAET = "hermes.lines.capacity";
const POOL = "hermes.db.pool.open";
const EXPORT_INTERVALL_MS = 50;
const TELNYX_KAPAZITAET = 100;
const ELEVENLABS_KAPAZITAET = 6;
const ZEITGRENZE_MS = 120_000;

const KUNDE = "tenant_geheim";
const anruf = (nummer, weg) => ({ callId: `call_geheim_${nummer}`, tenantId: KUNDE, weg });

async function mitMessung(optionen, lauf) {
  const empfaenger = await startEmpfaenger();
  const warnungen = mock.method(console, "warn", () => {});
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    token: TOKEN,
    intervallMs: EXPORT_INTERVALL_MS,
    poolZustand: () => ({ offen: 1, wartend: 0 }),
    ...optionen,
  });
  try {
    return await lauf({ empfaenger, meldungen: () => warnungen.mock.calls.map((a) => a.arguments[0]) });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
    warnungen.mock.restore();
  }
}

const labelSchluessel = (punkt) => punkt.attributes.map((a) => a.key);
const anbieterVon = (punkt) => {
  const label = punkt.attributes.find((a) => a.key === "anbieter");
  return label.value.stringValue;
};
const jeAnbieter = (punkte) => Object.fromEntries(punkte.map((p) => [anbieterVon(p), Number(p.asDouble ?? p.asInt)]));

async function postgresPlaetze(lebensdauer) {
  const db = await echteDatenbankMitRolle(lebensdauer);
  if (!db) return null;
  const bisher = { ...config.store };
  Object.assign(config.store, pgSpeicherKonfiguration(db.adresse));
  try {
    await oeffneSpeicher();
  } finally {
    Object.assign(config.store, bisher);
  }
  const verwaltung = new URL(process.env.HERMES_TEST_POSTGRES_URL);
  verwaltung.pathname = new URL(db.adresse).pathname;
  return {
    plaetze: anrufedaten.leitungsplaetze,
    sql: (text, parameter) => mitVerbindung(verwaltung.href, async (verbindung) => {
      const abfrage = (anweisung, werte) => verbindung.query(anweisung, werte);
      await verwaltungArbeitetFuer(abfrage, KUNDE);
      return abfrage(text, parameter);
    }),
  };
}

const OHNE_POSTGRES = "HERMES_TEST_POSTGRES_URL ist nicht gesetzt";
const aufraeumen = [];
let umgebung;

before(async () => {
  umgebung = await postgresPlaetze({ after: (schritt) => aufraeumen.push(schritt), skip: () => {} });
}, { timeout: ZEITGRENZE_MS });

beforeEach(async () => {
  await umgebung?.sql("DELETE FROM leitungsplatz");
});

after(async () => {
  for (const schritt of aufraeumen) await schritt();
}, { timeout: ZEITGRENZE_MS });

async function belege({ plaetze, sql }, anrufe) {
  for (const einer of anrufe) {
    await legeLaufendenAnrufAn(sql, einer);
    await plaetze.belegenAusgehend(einer);
  }
}

async function pruefeBelegung(t, belegung, erwartetBelegt) {
  await mitMessung({ leitungsplaetzeBelegung: belegung }, async ({ empfaenger }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[BELEGT] && m[KAPAZITAET], { t });
    assert.deepEqual(jeAnbieter(werte[BELEGT].punkte), erwartetBelegt);
    assert.deepEqual(jeAnbieter(werte[KAPAZITAET].punkte), {
      telnyx: TELNYX_KAPAZITAET,
      elevenlabs: ELEVENLABS_KAPAZITAET,
    });
    const alles = JSON.stringify(empfaenger.exporte);
    for (const fremd of ["call_geheim", "tenant_geheim"]) assert.ok(!alles.includes(fremd));
    const schluessel = [BELEGT, KAPAZITAET].flatMap((m) => werte[m].punkte).map(labelSchluessel);
    assert.deepEqual([...new Set(schluessel.flat())], ["anbieter"]);
  });
}

test("Ohne laufenden Anruf meldet die Telemetrie je Anbieter null belegte Leitungen und die Kapazität", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!umgebung) return t.skip(OHNE_POSTGRES);
  await pruefeBelegung(t, umgebung.plaetze.belegung, { telnyx: 0, elevenlabs: 0 });
});

test("Ein Anruf über ElevenLabs belegt dort und bei Telnyx eine Leitung, einer über Telnyx nur bei Telnyx", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!umgebung) return t.skip(OHNE_POSTGRES);
  await belege(umgebung, [anruf(1, "elevenlabs"), anruf(2, "telnyx"), anruf(3, "telnyx")]);
  await pruefeBelegung(t, umgebung.plaetze.belegung, { telnyx: 3, elevenlabs: 1 });
});

test("Beendete Anrufe und abgelaufene Plätze zählen nicht mehr als belegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!umgebung) return t.skip(OHNE_POSTGRES);
  await belege(umgebung, [anruf(4, "elevenlabs"), anruf(5, "telnyx"), anruf(6, "telnyx")]);
  await beendeAnrufOhneLeitung(umgebung.sql, "call_geheim_5");
  await umgebung.sql("UPDATE leitungsplatz SET ablauf_um = now() - interval '1 minute' WHERE call_id = $1", ["call_geheim_6"]);
  await pruefeBelegung(t, umgebung.plaetze.belegung, { telnyx: 1, elevenlabs: 1 });
});

test("K4-H2-5: fällt die Datenbank aus, fehlt der Leitungswert, die übrigen Messwerte kommen weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const belegung = async () => {
    throw new Error("Datenbank nicht erreichbar");
  };
  await mitMessung({ leitungsplaetzeBelegung: belegung }, async ({ empfaenger }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[POOL], { t });
    assert.equal(werte[BELEGT], undefined);
    assert.equal(werte[KAPAZITAET], undefined);
  });
});

test("K4-H2-6: ohne Messmöglichkeit gibt es keine Leitungs-Messwerte", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitMessung({}, async ({ empfaenger, meldungen }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[POOL], { t });
    assert.deepEqual(meldungen().filter((m) => String(m).includes("leitungen")), []);
    assert.equal(werte[BELEGT], undefined);
    assert.equal(werte[KAPAZITAET], undefined);
  });
});
