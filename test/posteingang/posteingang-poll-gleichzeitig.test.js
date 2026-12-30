import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const EINGETRAGEN = "2026-08-21T10:00:00.000Z";
const EINTRAEGE = [0, 1, 2];
const JSON_TYP = "application/json";
const ALS_GESEHEN_MARKIEREN = /^\s*UPDATE call\b[\s\S]*\binbox_seen_at\b/;

const mandanten = [];

function neuerMandant(name) {
  const mandant = { id: `t_${name}`, sub: `sub-${name}` };
  mandanten.push(mandant);
  return mandant;
}

const KOERPER_OHNE_OBJEKT = [
  { name: "leeres Array", koerper: "[]", typ: JSON_TYP },
  { name: "Array mit Zahl", koerper: "[1]", typ: JSON_TYP },
  { name: "Text", koerper: "hallo", typ: "text/plain" },
].map((fall, index) => ({ ...fall, mandant: neuerMandant(`koerper_${index}`) }));
const ZU_ZWEIT = neuerMandant("zu_zweit");
const ZU_SECHST = neuerMandant("zu_sechst");
const RUECKSCHAU = neuerMandant("rueckschau");

const idsVon = (mandant) => EINTRAEGE.map((stelle) => `call_${mandant.id}_${stelle}`);

const anrufeVon = (mandant) =>
  idsVon(mandant).map((id, stelle) =>
    seedCall({
      id,
      tenantId: mandant.id,
      direction: "inbound",
      status: "completed",
      startedAt: `2026-08-21T09:0${stelle}:00.000Z`,
      inboxEntryAt: EINGETRAGEN,
      inboxSeenAt: null,
    }),
  );

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { MULTI_TENANT: "true" },
    seed: seedState({
      tenants: mandanten.map(({ id, sub }) => ({ id, status: "active", idpSubject: sub })),
      calls: mandanten.flatMap(anrufeVon),
    }),
  });
});

after(() => srv?.stop());

async function gelieferteIds(mandant, { koerper, typ = JSON_TYP } = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/inbox/poll`, {
    method: "POST",
    headers: { "x-internal-identity": mandant.sub, ...(koerper === undefined ? {} : { "content-type": typ }) },
    body: koerper,
  });
  assert.equal(antwort.status, HTTP_OK);
  const { entries } = await antwort.json();
  return entries.map((eintrag) => eintrag.call_id);
}

async function gleichzeitig(t, mandant, anzahl) {
  await srv.stoeren.haengend(ALS_GESEHEN_MARKIEREN);
  const abrufe = Promise.all(Array.from({ length: anzahl }, () => gelieferteIds(mandant)));
  try {
    await srv.warteBis(t, async () => (await srv.stoeren.gehalten()) >= anzahl);
  } finally {
    await srv.stoeren.aufheben();
  }
  return abrufe;
}

test("Zwei gleichzeitige Abrufe: einer bekommt alle neuen Einträge, der andere keinen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antworten = await gleichzeitig(t, ZU_ZWEIT, 2);
  assert.deepEqual(antworten.flat().sort(), idsVon(ZU_ZWEIT), "jede call_id genau einmal");
  assert.ok(antworten.some((ids) => ids.length === 0), "eine Antwort ist leer");
});

test("Sechs gleichzeitige Abrufe: jeder neue Eintrag kommt genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antworten = await gleichzeitig(t, ZU_SECHST, 6);
  assert.deepEqual(antworten.flat().sort(), idsVon(ZU_SECHST), "jede call_id genau einmal");
});

for (const { name, koerper, typ, mandant } of KOERPER_OHNE_OBJEKT) {
  test(`Abruf mit Körper ohne Objekt (${name}) wirkt wie ein leerer Körper: neue Einträge kommen`, { timeout: ZEITGRENZE_MS }, async () => {
    assert.deepEqual(await gelieferteIds(mandant, { koerper, typ }), idsVon(mandant));
  });
}

test("include_seen holt gesehene Einträge zurück, in einem Array-Körper wirkt es nicht", { timeout: ZEITGRENZE_MS }, async () => {
  await gelieferteIds(RUECKSCHAU, { koerper: "{}" });
  assert.deepEqual(await gelieferteIds(RUECKSCHAU, { koerper: JSON.stringify([{ include_seen: true }]) }), []);
  assert.deepEqual(await gelieferteIds(RUECKSCHAU, { koerper: JSON.stringify({ include_seen: true }) }), idsVon(RUECKSCHAU));
});
