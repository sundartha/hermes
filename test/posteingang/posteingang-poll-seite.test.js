import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const SEITENGROESSE = 20;
const EINTRAEGE_GESAMT = 25;
const REST = EINTRAEGE_GESAMT - SEITENGROESSE;
const MINUTE_MS = 60_000;
const ERSTER_START_MS = Date.parse("2026-08-21T08:00:00.000Z");
const EINGETRAGEN = "2026-08-21T10:00:00.000Z";
const GESEHEN = "2026-08-21T11:00:00.000Z";
const AUDIT_ZEILE = /\[audit\] inbox_poll .*/g;

const ERSTE_SEITE = { von: 0, bis: SEITENGROESSE, remaining: REST };
const ZWEITE_SEITE = { von: SEITENGROESSE, bis: EINTRAEGE_GESAMT, remaining: 0 };

const mandanten = [];

function neuerMandant({ gesehen }) {
  const nummer = String(mandanten.length).padStart(2, "0");
  const mandant = {
    id: `t_seite_${nummer}`,
    sub: `sub-seite-${nummer}`,
    anrufer: `+49151123456${nummer}`,
    anliegen: `Anliegen-Mandant-${nummer}`,
    gesehen,
  };
  mandanten.push(mandant);
  return mandant;
}

const UNGUELTIGE_OFFSETS = [null, "0", "5", "20", 1.5, -1, [1], {}].map((offset) => ({
  offset,
  mandant: neuerMandant({ gesehen: false }),
}));

const RUECKSCHAU = [
  { koerper: { include_seen: true }, seite: ERSTE_SEITE },
  { koerper: { include_seen: true, offset: 0 }, seite: ERSTE_SEITE },
  { koerper: { include_seen: true, offset: 3 }, seite: { von: 3, bis: 23, remaining: 2 } },
  { koerper: { include_seen: true, offset: 20 }, seite: ZWEITE_SEITE },
  { koerper: { include_seen: true, limit: 50 }, seite: ERSTE_SEITE },
  { koerper: { include_seen: true, cursor: "x" }, seite: ERSTE_SEITE },
  { koerper: { include_seen: true, offset: 20, limit: 50, cursor: "x" }, seite: ZWEITE_SEITE },
].map((fall) => ({ ...fall, gesehen: neuerMandant({ gesehen: true }), ungesehen: neuerMandant({ gesehen: false }) }));

const HINTER_DEM_ENDE = [25, 45, 1_000_000].map((offset) => ({ offset, mandant: neuerMandant({ gesehen: true }) }));

const VERBRAUCH = [
  {},
  { offset: 20 },
  { offset: -1 },
  { include_seen: "true", offset: 20 },
  { include_seen: "true", offset: "20" },
  { limit: 50 },
  { cursor: "x" },
].map((koerper) => ({ koerper, mandant: neuerMandant({ gesehen: false }) }));

const IM_LOG = neuerMandant({ gesehen: true });

const eintragsId = (mandant, stelle) => `call_${mandant.id}_${String(stelle).padStart(2, "0")}`;

const anrufeVon = (mandant) =>
  Array.from({ length: EINTRAEGE_GESAMT }, (_, stelle) =>
    seedCall({
      id: eintragsId(mandant, stelle),
      tenantId: mandant.id,
      direction: "inbound",
      from: mandant.anrufer,
      status: "completed",
      startedAt: new Date(ERSTER_START_MS + stelle * MINUTE_MS).toISOString(),
      summary: mandant.anliegen,
      result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
      inboxEntryAt: EINGETRAGEN,
      inboxSeenAt: mandant.gesehen ? GESEHEN : null,
    }),
  );

let srv;

before(async () => {
  srv = await starteHermesAufPglite({
    env: { MULTI_TENANT: "true" },
    seed: seedState({
      tenants: mandanten.map(({ id, sub }) => ({ id, status: "active", idpSubject: sub })),
      calls: mandanten.flatMap(anrufeVon),
    }),
  });
});

after(() => srv?.stop());

async function poll(mandant, koerper) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/inbox/poll`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": mandant.sub },
    body: JSON.stringify(koerper),
  });
  return { status: antwort.status, body: await antwort.json() };
}

function pruefeSeite({ status, body }, mandant, { von, bis, remaining }) {
  assert.equal(status, HTTP_OK);
  assert.deepEqual(Object.keys(body).sort(), ["entries", "remaining"], "Felder der Antwort");
  assert.deepEqual(
    body.entries.map((eintrag) => eintrag.call_id),
    Array.from({ length: bis - von }, (_, index) => eintragsId(mandant, von + index)),
  );
  assert.equal(body.remaining, remaining, "remaining");
}

for (const { offset, mandant } of UNGUELTIGE_OFFSETS) {
  test(`Rückschau mit ungültigem offset ${JSON.stringify(offset)}: 400 invalid_offset, kein Eintrag gilt danach als gesehen`, { timeout: ZEITGRENZE_MS }, async () => {
    assert.deepEqual(await poll(mandant, { include_seen: true, offset }), {
      status: HTTP_BAD_REQUEST,
      body: { error: "invalid_offset" },
    });
    pruefeSeite(await poll(mandant, {}), mandant, ERSTE_SEITE);
  });
}

for (const { koerper, seite, gesehen, ungesehen } of RUECKSCHAU) {
  test(`Rückschau ${JSON.stringify(koerper)}: Einträge ab Stelle ${seite.von}, Rest ${seite.remaining}, gesehen bleibt gesehen und neu bleibt neu`, { timeout: ZEITGRENZE_MS }, async () => {
    pruefeSeite(await poll(gesehen, koerper), gesehen, seite);
    assert.deepEqual((await poll(gesehen, {})).body, { entries: [], remaining: 0 }, "Gesehenes kommt nicht als neu wieder");

    pruefeSeite(await poll(ungesehen, koerper), ungesehen, seite);
    pruefeSeite(await poll(ungesehen, {}), ungesehen, ERSTE_SEITE);
  });
}

for (const { offset, mandant } of HINTER_DEM_ENDE) {
  test(`Rückschau mit offset ${offset} hinter dem Ende: 200, keine Einträge, Rest 0`, { timeout: ZEITGRENZE_MS }, async () => {
    assert.deepEqual(await poll(mandant, { include_seen: true, offset }), {
      status: HTTP_OK,
      body: { entries: [], remaining: 0 },
    });
  });
}

for (const { koerper, mandant } of VERBRAUCH) {
  test(`Abruf neuer Einträge ${JSON.stringify(koerper)}: erste Seite, nur sie gilt als gesehen, der nächste Abruf bringt den Rest`, { timeout: ZEITGRENZE_MS }, async () => {
    pruefeSeite(await poll(mandant, koerper), mandant, ERSTE_SEITE);
    pruefeSeite(await poll(mandant, {}), mandant, ZWEITE_SEITE);
    assert.deepEqual((await poll(mandant, {})).body, { entries: [], remaining: 0 }, "danach ist nichts mehr neu");
  });
}

test("Rückschau mit offset: weder Zusammenfassung noch Rufnummer des Anrufers stehen im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const auditZeilen = () => srv.stdout.match(AUDIT_ZEILE)?.length ?? 0;
  const vorher = auditZeilen();
  const { body } = await poll(IM_LOG, { include_seen: true, offset: 7 });
  assert.equal(body.entries[0].result_summary, IM_LOG.anliegen);
  assert.equal(body.entries[0].caller, IM_LOG.anrufer);

  await srv.warteBis(t, () => auditZeilen() > vorher);
  assert.ok(!srv.stdout.includes(IM_LOG.anliegen), "Zusammenfassung steht im Log");
  assert.ok(!srv.stdout.includes(IM_LOG.anrufer), "Rufnummer steht im Log");
});
