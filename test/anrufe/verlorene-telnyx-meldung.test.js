import assert from "node:assert/strict";
import { before, test } from "node:test";

import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGeteiltesHermes } from "./elevenlabs-waehlt-geteilt.js";
import { wiederholeFristenBis } from "./fristen-wiederholen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { NACH_GESPRAECH_AUFGELEGT, sendeMeldung } from "./telnyx-leitung-melden.js";

const ZEITGRENZE = { timeout: 120_000 };
const SEKUNDE_MS = 1_000;
const ZWEI_MINUTEN_MS = 120_000;
const ZEHN_MINUTEN_MS = 600_000;
const EINE_STUNDE_MS = 3_600_000;
const ZWEI_STUNDEN_MS = 7_200_000;
const ANTWORTFRIST_ELEVENLABS_MS = 10_000;

const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();
const sekunden = (iso) => Math.floor(Date.parse(iso) / SEKUNDE_MS);
const iso = (zeitpunkt) => zeitpunkt && new Date(zeitpunkt).toISOString();
const fertigNach = (sekunden, zeiten = {}) => ({ status: "done", transcript: [], metadata: { call_duration_secs: sekunden, error: null, ...zeiten } });

let geteilt;
before(async (t) => {
  geteilt = await starteGeteiltesHermes(t, { kennung: "verloren_9974", faelle: 8 });
});

async function standVon(srv, callId) {
  const [zeile] = (await srv.sql(ENDE_SQL, [callId])).rows;
  return {
    status: zeile.status,
    grund: zeile.failure_reason,
    abgehobenUm: iso(zeile.answered_at),
    beendetUm: iso(zeile.ended_at),
    minuten: zeile.minuten,
    buchungen: zeile.buchungen,
  };
}

async function anrufEndet(t, srv, callId) {
  let stand;
  await warteAuf(
    () => `Hermes beendet den Anruf, der Anruf ist aber noch „${stand?.status}“`,
    (signal) =>
      srv.warteBis({ signal }, async () => {
        stand = await standVon(srv, callId);
        return stand.status !== "active";
      }),
    t.signal,
  );
  return stand;
}

const wiederholeFristenBisZumEnde = (t, srv, callId) =>
  wiederholeFristenBis(t, srv, {
    was: "Hermes beendet den nie als abgehoben gemeldeten Anruf",
    bedingung: async () => (await standVon(srv, callId)).status !== "active",
  });

async function beendet(t, srv, callId) {
  const stand = await anrufEndet(t, srv, callId);
  await srv.hintergrund.abwarten();
  return stand;
}

async function klingelnderAnruf(anbieterverhalten) {
  const fall = await geteilt.naechsterFall(anbieterverhalten);
  const callId = await fall.starteAngenommen();
  const [{ startedAt }] = await fall.anrufe();
  return { ...fall, callId, startedAt };
}

async function gespraechOhneEndeMeldung(anbieterverhalten) {
  const anruf = await klingelnderAnruf(anbieterverhalten);
  const abgehobenUm = spaeter(anruf.startedAt, 5 * SEKUNDE_MS);
  await uhrVorstellen(anruf.srv, 5 * SEKUNDE_MS);
  assert.equal(await anruf.melde({ typ: "call.answered", um: abgehobenUm }), 200);
  return { ...anruf, abgehobenUm };
}

async function erreicheHoechstdauer({ srv, callId }, nachAbhebenMs) {
  await uhrVorstellen(srv, nachAbhebenMs);
  await setzeFrist(srv.sql, { callId, art: "hoechstdauer", inZeit: "-1 second" });
}

for (const { wann, nachAbhebenMs } of [
  { wann: "beim Ablauf der Höchstdauer", nachAbhebenMs: ZWEI_STUNDEN_MS },
  { wann: "nach einem Ausfall eine Stunde hinter der Höchstdauer", nachAbhebenMs: ZWEI_STUNDEN_MS + EINE_STUNDE_MS },
])
  test(`Geht die Meldung vom Auflegen verloren, fragt Hermes erst ${wann} bei ElevenLabs nach, und der Kunde zahlt nur die zwei gesprochenen Minuten`, ZEITGRENZE, async (t) => {
    const anruf = await gespraechOhneEndeMeldung({ fertig: fertigNach(120) });
    const { srv, anbieter, callId, abgehobenUm } = anruf;
    assert.equal(anbieter.gespraechsabfragen(anruf.gespraech), 0, "Abfragen bei ElevenLabs vor der Grenze");

    await erreicheHoechstdauer(anruf, nachAbhebenMs);
    await srv.hintergrund.starte("fristen");

    const beendetUm = spaeter(abgehobenUm, ZWEI_MINUTEN_MS);
    assert.deepEqual(await beendet(t, srv, callId), { status: "completed", grund: null, abgehobenUm, beendetUm, minuten: 2, buchungen: 1 });
    assert.deepEqual(anruf.aufgelegt(), [anruf.leitung]);
  });

for (const { fall, antwortBis, wartezeitMs } of [
  { fall: "antwortet ElevenLabs mit einem Fehler", antwortBis: () => async () => ({ status: 500, koerper: { detail: "Fehler" } }), wartezeitMs: 0 },
  { fall: "antwortet ElevenLabs gar nicht", antwortBis: (testende) => () => testende, wartezeitMs: ANTWORTFRIST_ELEVENLABS_MS },
])
  test(`Läuft die Höchstdauer ab und ${fall}, endet der Anruf trotzdem an der Höchstdauer, und Hermes legt auf`, ZEITGRENZE, async (t) => {
    const testende = Promise.withResolvers();
    t.after(() => testende.resolve());
    const anruf = await gespraechOhneEndeMeldung({ gespraechsantwort: antwortBis(testende.promise) });
    const { srv, anbieter, callId, abgehobenUm } = anruf;

    await erreicheHoechstdauer(anruf, ZWEI_STUNDEN_MS);
    const fristenlauf = srv.hintergrund.starte("fristen");
    await srv.warteBis(t, async () => anbieter.gespraechsabfragen(anruf.gespraech) > 0 || (await standVon(srv, callId)).status !== "active", [anbieter.ereignisse]);
    await uhrVorstellen(srv, wartezeitMs);
    await anrufEndet(t, srv, callId);
    testende.resolve();
    await fristenlauf;

    const beendetUm = spaeter(abgehobenUm, ZWEI_STUNDEN_MS);
    assert.deepEqual(await beendet(t, srv, callId), { status: "completed", grund: "max-duration-cap", abgehobenUm, beendetUm, minuten: 120, buchungen: 1 });
    assert.deepEqual(anruf.aufgelegt(), [anruf.leitung]);
  });

async function meldeWaehrendDerFrage(t, { anruf, antwort, angaben }) {
  const { srv, anbieter } = anruf;
  const hatGefragt = () => anbieter.gespraechsabfragen(anruf.gespraech) > 0;
  const fristenlauf = wiederholeFristenBis(t, srv, { was: "Hermes fragt bei ElevenLabs nach dem Gespräch", bedingung: hatGefragt });
  await srv.warteBis(t, hatGefragt, [anbieter.ereignisse]);
  assert.equal(await sendeMeldung(srv, anruf.meldungZu(angaben)), 200);
  antwort.resolve({ status: 200, koerper: { status: "in-progress", transcript: [], metadata: {} } });
  await fristenlauf;
  await srv.hintergrund.abwarten();
}

test("Kommt die Meldung vom Auflegen an, während Hermes an der Höchstdauer noch bei ElevenLabs fragt, gilt sie: zwei Minuten, ohne Abbruchgrund", ZEITGRENZE, async (t) => {
  const antwort = Promise.withResolvers();
  t.after(() => antwort.resolve());
  const anruf = await gespraechOhneEndeMeldung({ gespraechsantwort: () => antwort.promise });
  const { srv, callId, abgehobenUm } = anruf;
  const beendetUm = spaeter(abgehobenUm, ZWEI_MINUTEN_MS);

  await erreicheHoechstdauer(anruf, ZWEI_STUNDEN_MS);
  await meldeWaehrendDerFrage(t, { anruf, antwort, angaben: { typ: "call.hangup", um: beendetUm, ursache: NACH_GESPRAECH_AUFGELEGT, gesendetS: sekunden(spaeter(abgehobenUm, ZWEI_STUNDEN_MS)) } });

  assert.deepEqual(await standVon(srv, callId), { status: "completed", grund: null, abgehobenUm, beendetUm, minuten: 2, buchungen: 1 });
});

test("Kommt die Meldung vom Abheben an, während Hermes wegen „keine Antwort“ noch bei ElevenLabs fragt, läuft das Gespräch weiter", ZEITGRENZE, async (t) => {
  const antwort = Promise.withResolvers();
  t.after(() => antwort.resolve());
  const anruf = await klingelnderAnruf({ gespraechsantwort: () => antwort.promise });
  const { srv, callId, startedAt } = anruf;

  await uhrVorstellen(srv, ZEHN_MINUTEN_MS);
  const abgehobenUm = spaeter(startedAt, ZEHN_MINUTEN_MS);
  await meldeWaehrendDerFrage(t, { anruf, antwort, angaben: { typ: "call.answered", um: abgehobenUm, gesendetS: sekunden(abgehobenUm) } });

  const { status, grund } = await standVon(srv, callId);
  assert.deepEqual({ status, grund }, { status: "active", grund: null });
  assert.deepEqual(anruf.aufgelegt(), []);
});

test("Geht die Meldung vom Abheben verloren und meldet Telnyx nur das Auflegen, endet der Anruf als geführtes Gespräch mit den Zeiten und den zwei Minuten, die ElevenLabs nennt", ZEITGRENZE, async (t) => {
  const anruf = await klingelnderAnruf();
  const { srv, callId, startedAt } = anruf;
  const abgehobenS = sekunden(startedAt) + 5;
  const abgehobenUm = new Date(abgehobenS * SEKUNDE_MS).toISOString();
  const beendetUm = spaeter(abgehobenUm, ZWEI_MINUTEN_MS);
  anruf.gespraechIstFertig(fertigNach(120, { start_time_unix_secs: abgehobenS, accepted_time_unix_secs: abgehobenS }));
  await uhrVorstellen(srv, ZWEI_MINUTEN_MS + 10 * SEKUNDE_MS);
  assert.equal(await anruf.melde({ typ: "call.hangup", um: beendetUm, ursache: NACH_GESPRAECH_AUFGELEGT }), 503, "Auflegen ohne Abheben");

  await uhrVorstellen(srv, ZEHN_MINUTEN_MS);
  await wiederholeFristenBisZumEnde(t, srv, callId);

  assert.deepEqual(await beendet(t, srv, callId), { status: "completed", grund: null, abgehobenUm, beendetUm, minuten: 2, buchungen: 1 });
  assert.deepEqual(anruf.aufgelegt(), [anruf.leitung]);
});

test("Hat niemand abgehoben und nennt auch ElevenLabs keine Gesprächszeit, endet der Anruf als „keine Antwort“, ohne gebuchte Minuten", ZEITGRENZE, async (t) => {
  const anruf = await klingelnderAnruf();
  const { srv, callId, startedAt } = anruf;
  anruf.gespraechIstFertig(fertigNach(0, { start_time_unix_secs: sekunden(startedAt) }));
  assert.equal(await anruf.melde({ typ: "call.hangup", ursache: NACH_GESPRAECH_AUFGELEGT }), 503, "Auflegen ohne Abheben");

  await uhrVorstellen(srv, ZEHN_MINUTEN_MS);
  await wiederholeFristenBisZumEnde(t, srv, callId);

  const { status, grund, abgehobenUm, minuten } = await beendet(t, srv, callId);
  assert.deepEqual({ status, grund, abgehobenUm, minuten }, { status: "failed", grund: "no-answer", abgehobenUm: null, minuten: 0 });
});
