import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { halteDatenbankAn, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { preislisteSaat } from "../gemeinsam/preisliste-saat.js";
import { angerufenerHebtAb, beinLegtAuf, gespraechVerbinden, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, starteAnruf } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const MS_JE_SEKUNDE = 1000;

const PREISE_MIKRO_USD = [
  { land: "DE", zielvorwahl: "491511", mikroUsd: 40_100 },
  { land: "IT", zielvorwahl: "39333", mikroUsd: 250_100 },
  { land: "ES", zielvorwahl: "34612", mikroUsd: 250_100 },
  { land: "FR", zielvorwahl: "33612", mikroUsd: 620_000 },
];
const DEUTSCHES_HANDY_FAKTOR_1 = "+4915112345678";
const ZWEITES_DEUTSCHES_HANDY_FAKTOR_1 = "+4915112345679";
const ITALIENISCHES_HANDY_FAKTOR_3 = "+393331234567";
const SPANISCHES_HANDY_FAKTOR_3 = "+34612345678";
const FRANZOESISCHES_HANDY_FAKTOR_5 = "+33612345678";
const SPANIEN_WIRD_TEURER_SQL = "UPDATE telnyx_preis SET mikro_usd = 620000 WHERE zielvorwahl = '34612'";

const HOECHSTDAUER_FAELLE = [
  { name: "30 Restminuten zu einem deutschen Handy (Faktor 1)", schonGebucht: 0, ziel: DEUTSCHES_HANDY_FAKTOR_1, hoechstdauerS: 1800 },
  { name: "30 Restminuten zu einem italienischen Handy (Faktor 3)", schonGebucht: 0, ziel: ITALIENISCHES_HANDY_FAKTOR_3, hoechstdauerS: 600 },
  { name: "10 Restminuten zu einem italienischen Handy (Faktor 3), abgerundet auf volle Minuten", schonGebucht: 20, ziel: ITALIENISCHES_HANDY_FAKTOR_3, hoechstdauerS: 180 },
  { name: "5 Restminuten zu einem Ziel mit Faktor 5", schonGebucht: 25, ziel: FRANZOESISCHES_HANDY_FAKTOR_5, hoechstdauerS: 60 },
];
const BUCHUNG_FAELLE = [
  { name: "3:20 Minuten zu einem deutschen Handy (Faktor 1)", schonGebucht: 0, ziel: DEUTSCHES_HANDY_FAKTOR_1, dauerS: 200, minuten: 4 },
  { name: "3:20 Minuten zu einem italienischen Handy (Faktor 3)", schonGebucht: 0, ziel: ITALIENISCHES_HANDY_FAKTOR_3, dauerS: 200, minuten: 12 },
  { name: "Faktor 5 und 60 erlaubte Sekunden, das Auflegen kommt erst nach 63 Sekunden", schonGebucht: 25, ziel: FRANZOESISCHES_HANDY_FAKTOR_5, dauerS: 63, minuten: 5 },
];
const REST_VERBRAUCHT_FAELLE = [
  { name: "Faktor 5 und noch 4 Restminuten", schonGebucht: 25, ziel: FRANZOESISCHES_HANDY_FAKTOR_5 },
  { name: "Faktor 1 und noch 0 Restminuten", schonGebucht: 29, ziel: DEUTSCHES_HANDY_FAKTOR_1 },
];
const OHNE_HOECHSTDAUER_FAELLE = [
  { name: "die Restminuten nicht lesen", stoerung: ({ kunde }) => ({ tabelle: "usage_event", bei: "lesen", wenn: `gelesen.tenant_id = '${kunde.id}'` }) },
  { name: "die Höchstdauer nicht speichern", stoerung: ({ callId }) => ({ tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${callId}' AND NEW.max_duration_s IS DISTINCT FROM OLD.max_duration_s` }) },
];
const WEITERE_TESTS = 5;

const kundenMitUsNummer = vorspannMandanten({
  kennung: "teures_ziel",
  anzahl: HOECHSTDAUER_FAELLE.length + BUCHUNG_FAELLE.length + REST_VERBRAUCHT_FAELLE.length + OHNE_HOECHSTDAUER_FAELLE.length + WEITERE_TESTS,
  angaben: { ownerName: "Kunde Teures Ziel", stripePlanSlug: "starter" },
});
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { ...kundenMitUsNummer.env, ELEVENLABS_OUTBOUND_ENABLED: "true", MULTI_TENANT: "true", MINUTEN_STARTER: "30", ELEVENLABS_RESULT_POLL_MS: "60000" },
    seed: seedState(kundenMitUsNummer.saat),
    vorStart: preislisteSaat(PREISE_MIKRO_USD),
  });
  await uhrAnhalten(srv);
}, GRENZE);

after(() => srv?.stop(), GRENZE);

const SCHON_GEBUCHT_SQL = `INSERT INTO usage_event (id, tenant_id, kind, quantity, cost_cents, occurred_at)
  VALUES ('ue_vorab_' || $1::text, $1, $2, $3, 0, '2026-06-01T00:00:00.000Z')`;

async function kundeMit({ schonGebucht }) {
  const kunde = kundenMitUsNummer.naechster();
  await srv.sql(SCHON_GEBUCHT_SQL, [kunde.id, USAGE_EVENT_KIND.VOICE_MINUTE, schonGebucht]);
  return kunde;
}

async function anrufGestartet({ kunde, ziel }) {
  const { status, koerper } = await starteAnruf(srv, ziel, { kopf: kunde.kopf });
  assert.equal(status, HTTP_OK, `Vorbedingung: der Anruf startet: ${JSON.stringify(koerper)}`);
  return koerper.callId;
}

async function anrufStatus({ kunde, callId }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}`, { headers: kunde.kopf });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

const hoechstdauerNachAbheben = (t, callId) =>
  srv.warteBis(t, async () => {
    const { rows } = await srv.sql("SELECT max_duration_s FROM call WHERE id = $1 AND answered_at IS NOT NULL", [callId]);
    return rows[0]?.max_duration_s;
  });

const anrufBeendet = (t, callId) =>
  srv.warteBis(t, async () => (await srv.sql("SELECT 1 FROM call WHERE id = $1 AND status <> 'active'", [callId])).rows.length === 1);

async function gebuchteMinuten(callId) {
  const { rows } = await srv.sql("SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = $2", [callId, USAGE_EVENT_KIND.VOICE_MINUTE]);
  return rows.map(({ minuten }) => minuten);
}

async function angerufenerLegtAufNach(t, { callId, dauerS }) {
  await uhrVorstellen(srv, dauerS * MS_JE_SEKUNDE);
  await beinLegtAuf(srv, callId);
  await anrufBeendet(t, callId);
}

for (const { name, schonGebucht, ziel, hoechstdauerS } of HOECHSTDAUER_FAELLE) {
  test(`Ein Gespräch darf nur so lange dauern, wie das Paket zu diesem Ziel reicht: ${name} ergeben ${hoechstdauerS} Sekunden`, GRENZE, async (t) => {
    const callId = await anrufGestartet({ kunde: await kundeMit({ schonGebucht }), ziel });

    await angerufenerHebtAb(srv, callId, t.signal);

    assert.equal(await hoechstdauerNachAbheben(t, callId), hoechstdauerS);
    await beinLegtAuf(srv, callId);
  });
}

for (const { name, schonGebucht, ziel, dauerS, minuten } of BUCHUNG_FAELLE) {
  test(`Gebucht werden die angefangenen Gesprächsminuten mal dem Faktor des Ziels: ${name} bucht einmal ${minuten} Minuten`, GRENZE, async (t) => {
    const callId = await anrufGestartet({ kunde: await kundeMit({ schonGebucht }), ziel });
    await gespraechVerbinden(srv, callId, t.signal);

    await angerufenerLegtAufNach(t, { callId, dauerS });

    assert.deepEqual(await gebuchteMinuten(callId), [minuten]);
  });
}

test("Reichen 4 Restminuten bei Faktor 5 nicht für eine Gesprächsminute, startet der Anruf nicht: 402 minutes mit Faktor 5 und Rest 4, beim Anbieter kommt keine Wahl an", GRENZE, async () => {
  const kunde = await kundeMit({ schonGebucht: 26 });
  const wahlenVorher = srv.vorspannAttrappe.waehlaufrufe.length;

  const { status, koerper } = await starteAnruf(srv, FRANZOESISCHES_HANDY_FAKTOR_5, { kopf: kunde.kopf });

  assert.deepEqual(
    { status, koerper },
    { status: HTTP_PAYMENT_REQUIRED, koerper: { error: "minutes", reason: "minutes", minutenfaktor: 5, restminuten: 4 } },
  );
  assert.equal(srv.vorspannAttrappe.waehlaufrufe.length, wahlenVorher);
});

test("Wird das Ziel nach dem Start teurer, bleiben Höchstdauer und Buchung beim Faktor vom Start", GRENZE, async (t) => {
  const callId = await anrufGestartet({ kunde: await kundeMit({ schonGebucht: 0 }), ziel: SPANISCHES_HANDY_FAKTOR_3 });
  await srv.sql(SPANIEN_WIRD_TEURER_SQL);

  await gespraechVerbinden(srv, callId, t.signal);
  const hoechstdauerS = await hoechstdauerNachAbheben(t, callId);
  await angerufenerLegtAufNach(t, { callId, dauerS: 200 });

  assert.deepEqual({ hoechstdauerS, gebucht: await gebuchteMinuten(callId) }, { hoechstdauerS: 600, gebucht: [12] });
});

test("Nimmt bei einem Ziel mit Faktor 3 niemand ab, wird nichts gebucht", GRENZE, async (t) => {
  const kunde = await kundeMit({ schonGebucht: 0 });
  const callId = await anrufGestartet({ kunde, ziel: ITALIENISCHES_HANDY_FAKTOR_3 });
  assert.equal((await anrufStatus({ kunde, callId })).minutenfaktor, 3, "Vorbedingung: der Anruf trägt seit dem Start den Faktor 3");

  await angerufenerLegtAufNach(t, { callId, dauerS: 40 });

  assert.deepEqual(await gebuchteMinuten(callId), []);
});

test("Hebt jemand ab, während ein Gespräch mit Faktor 3 seit 61 Sekunden läuft, fehlen dessen 6 Minuten: von 30 bleiben 24 Minuten Höchstdauer", GRENZE, async (t) => {
  const kunde = await kundeMit({ schonGebucht: 0 });
  const teuresGespraech = await anrufGestartet({ kunde, ziel: ITALIENISCHES_HANDY_FAKTOR_3 });
  await gespraechVerbinden(srv, teuresGespraech, t.signal);
  const callId = await anrufGestartet({ kunde, ziel: DEUTSCHES_HANDY_FAKTOR_1 });
  await uhrVorstellen(srv, 61 * MS_JE_SEKUNDE);

  await angerufenerHebtAb(srv, callId, t.signal);

  assert.equal(await hoechstdauerNachAbheben(t, callId), 24 * 60);
  await beinLegtAuf(srv, callId);
  await beinLegtAuf(srv, teuresGespraech);
});

async function klingeltWaehrendAnderesGespraechEineMinuteVerbraucht(t, { schonGebucht, ziel }) {
  const kunde = await kundeMit({ schonGebucht });
  const callId = await anrufGestartet({ kunde, ziel });
  const anderesGespraech = await anrufGestartet({ kunde, ziel: ZWEITES_DEUTSCHES_HANDY_FAKTOR_1 });
  await gespraechVerbinden(srv, anderesGespraech, t.signal);
  await uhrVorstellen(srv, MS_JE_SEKUNDE);
  t.after(() => beinLegtAuf(srv, anderesGespraech));
  return { kunde, callId };
}

const befehlspfad = (callId, befehl) => `/v2/calls/${calleeVon(callId)}/actions/${befehl}`;

function befehleAnAngerufenen(callId) {
  const anfang = befehlspfad(callId, "");
  const pfade = srv.vorspannAttrappe.pfade.filter((pfad) => pfad.startsWith(anfang));
  return pfade.map((pfad) => pfad.slice(anfang.length));
}

async function ausgangFuerKunden({ kunde, callId }) {
  const { status, failureReason } = await anrufStatus({ kunde, callId });
  return { status, grund: failureReason, befehle: befehleAnAngerufenen(callId), gebucht: await gebuchteMinuten(callId) };
}

for (const { name, schonGebucht, ziel } of REST_VERBRAUCHT_FAELLE) {
  test(`Reicht der Rest beim Abheben nicht mehr für eine Minute, legt Hermes sofort auf, nennt dem Kunden die aufgebrauchten Minuten als Grund, spielt nichts ab und bucht nichts, auch wenn die Prüfung 2 Sekunden dauert: ${name}`, GRENZE, async (t) => {
    const { kunde, callId } = await klingeltWaehrendAnderesGespraechEineMinuteVerbraucht(t, { schonGebucht, ziel });
    const minutenLesen = await halteDatenbankAn(t, srv, { tabelle: "usage_event", bei: "lesen", wenn: `gelesen.tenant_id = '${kunde.id}'` });

    await angerufenerHebtAb(srv, callId, t.signal);
    await minutenLesen.erreicht(t);
    await uhrVorstellen(srv, 2 * MS_JE_SEKUNDE);
    await minutenLesen.beheben();
    await anrufBeendet(t, callId);
    await srv.hintergrund.abwarten();

    assert.deepEqual(await ausgangFuerKunden({ kunde, callId }), { status: "completed", grund: "budget-exhausted", befehle: ["hangup"], gebucht: [] });
  });
}

for (const { name, stoerung } of OHNE_HOECHSTDAUER_FAELLE) {
  test(`Kann Hermes beim Abheben ${name}, obwohl der Kunde noch 30 Minuten hat, legt es auf, bucht nichts und behauptet nicht, die Minuten seien aufgebraucht`, GRENZE, async (t) => {
    const kunde = await kundeMit({ schonGebucht: 0 });
    const callId = await anrufGestartet({ kunde, ziel: DEUTSCHES_HANDY_FAKTOR_1 });
    const { beheben } = await stoereDatenbank(t, srv.sql, stoerung({ kunde, callId }));

    await angerufenerHebtAb(srv, callId, t.signal);
    await srv.warteBis(t, () => befehleAnAngerufenen(callId).includes("hangup"), [srv.vorspannAttrappe.ereignisse]);
    await uhrVorstellen(srv, MS_JE_SEKUNDE);
    await beheben();
    await beinLegtAuf(srv, callId);
    await anrufBeendet(t, callId);

    assert.deepEqual(await ausgangFuerKunden({ kunde, callId }), { status: "completed", grund: null, befehle: ["hangup"], gebucht: [] });
  });
}

test("Legt Hermes beim Abheben sofort auf, wird auch dann nichts gebucht, wenn der Anbieter das Ende meldet, bevor er den Auflegebefehl beantwortet", GRENZE, async (t) => {
  const { callId } = await klingeltWaehrendAnderesGespraechEineMinuteVerbraucht(t, { schonGebucht: 25, ziel: FRANZOESISCHES_HANDY_FAKTOR_5 });
  const auflegen = srv.vorspannAttrappe.halteZurueck((pfad) => pfad === befehlspfad(callId, "hangup"));
  t.after(auflegen.gibFrei);

  await angerufenerHebtAb(srv, callId, t.signal);
  await srv.warteBis(t, () => auflegen.angekommen.length === 1, [srv.vorspannAttrappe.ereignisse]);
  await uhrVorstellen(srv, MS_JE_SEKUNDE);
  await beinLegtAuf(srv, callId);
  await anrufBeendet(t, callId);

  assert.deepEqual(await gebuchteMinuten(callId), []);
});
