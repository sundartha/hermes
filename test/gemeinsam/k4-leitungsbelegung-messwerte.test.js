import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { config } from "../../src/config.ts";
import { leitungsplaetze, makeLeitungsplaetze, oeffneSpeicher } from "../../src/store/eingang.js";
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
const SEKUNDE_MS = 1000;
const TELNYX_KAPAZITAET = 100;
const ELEVENLABS_KAPAZITAET = 6;
const ZWOELF_MINUTEN_S = 720;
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

async function postgresPlaetze(t) {
  const db = await echteDatenbankMitRolle(t);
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
    plaetze: leitungsplaetze,
    sql: (text, parameter) => mitVerbindung(verwaltung.href, async (verbindung) => {
      const abfrage = (anweisung, werte) => verbindung.query(anweisung, werte);
      await verwaltungArbeitetFuer(abfrage, KUNDE);
      return abfrage(text, parameter);
    }),
  };
}

const gefuellt = async (plaetze) => {
  await plaetze.belegenAusgehend(anruf(1, "elevenlabs"));
  await plaetze.belegenAusgehend(anruf(2, "telnyx"));
  await plaetze.belegenAusgehend(anruf(3, "telnyx"));
};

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

test("K4-H2-1: belegte Plätze und Kapazität je Anbieter stehen aus der Datenbank in der Telemetrie", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await postgresPlaetze(t);
  if (!umgebung) return;
  const { plaetze, sql } = umgebung;
  await pruefeBelegung(t, plaetze.belegung, { telnyx: 0, elevenlabs: 0 });
  for (const nummer of [1, 2, 3]) await legeLaufendenAnrufAn(sql, anruf(nummer, "telnyx"));
  await gefuellt(plaetze);
  await pruefeBelegung(t, plaetze.belegung, { telnyx: 3, elevenlabs: 1 });
  assert.deepEqual(await plaetze.belegung(), [
    { anbieter: "telnyx", belegt: 3, kapazitaet: TELNYX_KAPAZITAET },
    { anbieter: "elevenlabs", belegt: 1, kapazitaet: ELEVENLABS_KAPAZITAET },
  ]);
  await beendeAnrufOhneLeitung(sql, "call_geheim_2");
  await sql("UPDATE leitungsplatz SET ablauf_um = now() - interval '1 minute' WHERE call_id = $1", ["call_geheim_3"]);
  await pruefeBelegung(t, plaetze.belegung, { telnyx: 1, elevenlabs: 1 });
});

test("K4-H2-4: der Speicher-Adapter meldet dieselben Werte, auch nach mehr als 12 Minuten", { timeout: ZEITGRENZE_MS }, async (t) => {
  let jetztMs = 0;
  const plaetze = makeLeitungsplaetze({ jetztMs: () => jetztMs });
  await gefuellt(plaetze);
  await pruefeBelegung(t, plaetze.belegung, { telnyx: 3, elevenlabs: 1 });
  jetztMs += (ZWOELF_MINUTEN_S + 1) * SEKUNDE_MS;
  await pruefeBelegung(t, plaetze.belegung, { telnyx: 3, elevenlabs: 1 });
});

test("K4-H2-5: fällt die Datenbank aus, wird geloggt und geschluckt, die übrigen Messwerte kommen weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const belegung = async () => {
    throw new Error("Datenbank nicht erreichbar");
  };
  await mitMessung({ leitungsplaetzeBelegung: belegung }, async ({ empfaenger, meldungen }) => {
    const werte = await warteAufExport(empfaenger, (m) => m[POOL], { t });
    assert.equal(werte[BELEGT], undefined);
    assert.ok(meldungen().includes("[betriebsmessung] leitungen fehlgeschlagen: Datenbank nicht erreichbar"));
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

test("K4-H2-7: ohne Telemetrie wird die Datenbank nicht gefragt", async () => {
  let aufrufe = 0;
  const telemetrie = await starteTelemetrie({
    leitungsplaetzeBelegung: async () => {
      aufrufe += 1;
      return [];
    },
  });
  assert.equal(telemetrie.aktiv, false);
  assert.equal(aufrufe, 0);
});
