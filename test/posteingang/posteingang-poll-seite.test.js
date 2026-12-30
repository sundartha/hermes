import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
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

const RUECKSCHAU = [
  { include_seen: true },
  { include_seen: true, offset: 20, limit: 50, cursor: "x" },
].map((koerper) => ({ koerper, gesehen: neuerMandant({ gesehen: true }), ungesehen: neuerMandant({ gesehen: false }) }));

const VERBRAUCH = [
  {},
  { include_seen: "true" },
  { offset: 20, limit: 50, cursor: "x" },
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
  srv = await starteHermesAufTestdatenbank({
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

for (const { koerper, gesehen, ungesehen } of RUECKSCHAU) {
  test(`Rückschau ${JSON.stringify(koerper)}: die ersten 20 Einträge, Rest 5, gesehen bleibt gesehen und neu bleibt neu`, { timeout: ZEITGRENZE_MS }, async () => {
    pruefeSeite(await poll(gesehen, koerper), gesehen, ERSTE_SEITE);
    assert.deepEqual((await poll(gesehen, {})).body, { entries: [], remaining: 0 }, "Gesehenes kommt nicht als neu wieder");

    pruefeSeite(await poll(ungesehen, koerper), ungesehen, ERSTE_SEITE);
    pruefeSeite(await poll(ungesehen, {}), ungesehen, ERSTE_SEITE);
  });
}

for (const { koerper, mandant } of VERBRAUCH) {
  test(`Abruf neuer Einträge ${JSON.stringify(koerper)}: erste Seite, nur sie gilt als gesehen, der nächste Abruf bringt den Rest`, { timeout: ZEITGRENZE_MS }, async () => {
    pruefeSeite(await poll(mandant, koerper), mandant, ERSTE_SEITE);
    pruefeSeite(await poll(mandant, {}), mandant, ZWEITE_SEITE);
    assert.deepEqual((await poll(mandant, {})).body, { entries: [], remaining: 0 }, "danach ist nichts mehr neu");
  });
}

test("Rückschau: weder Zusammenfassung noch Rufnummer des Anrufers stehen im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const auditZeilen = () => srv.stdout.match(AUDIT_ZEILE)?.length ?? 0;
  const vorher = auditZeilen();
  const { body } = await poll(IM_LOG, { include_seen: true });
  assert.equal(body.entries[0].result_summary, IM_LOG.anliegen);
  assert.equal(body.entries[0].caller, IM_LOG.anrufer);

  await srv.warteBis(t, () => auditZeilen() > vorher);
  assert.ok(!srv.stdout.includes(IM_LOG.anliegen), "Zusammenfassung steht im Log");
  assert.ok(!srv.stdout.includes(IM_LOG.anrufer), "Rufnummer steht im Log");
});
