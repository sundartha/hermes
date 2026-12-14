import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedWithTelnyxNumber, postTelnyxIncoming, TELNYX_TEST_TENANT_NUMBER } from "../helpers.js";
import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const EIGENE_NUMMER = "+33123456789";
const ANRUFER = "+4915112345678";

const EINSTELLUNG_SPRACHE_SQL = "UPDATE settings SET language = $2 WHERE tenant_id = $1 RETURNING tenant_id";
const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE e164 = $1 RETURNING id";

async function starteMitGespeichertenSprachen(optionen, schritte) {
  const gesaet = await starteHermesAufPglite(optionen);
  try {
    for (const { sql, werte } of schritte) {
      const { rows } = await gesaet.sql(sql, werte);
      assert.equal(rows.length, 1, `${sql} speichert ${werte.join(" ")}`);
    }
    return gesaet;
  } catch (fehler) {
    await gesaet.stop();
    throw fehler;
  }
}

const seedGespeichertFr = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
    numbers: [
      {
        ...vorspannSeedNummer({ tenantId: BOOTSTRAP_TENANT_ID, nummer: EIGENE_NUMMER, id: "num_owner" }),
        country: "FR",
      },
    ],
  });

const SPRACHEN_GESPEICHERT_FR = [
  { sql: EINSTELLUNG_SPRACHE_SQL, werte: [BOOTSTRAP_TENANT_ID, "de"] },
  { sql: NUMMERNSPRACHE_SQL, werte: [EIGENE_NUMMER, "fr"] },
];

test("5986-4a: Eingehender Anruf startet auf en, auch wenn Nummer fr, Mandant fr und Einstellung de gespeichert haben", async () => {
  const srv = await starteMitGespeichertenSprachen({ env: { ALLOWED_NUMBERS: ANRUFER }, seed: seedGespeichertFr() }, SPRACHEN_GESPEICHERT_FR);
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CA5986four", From: ANRUFER, To: EIGENE_NUMMER }),
    });
    assert.equal(antwort.status, HTTP_OK);
    const eingehend = (await srv.leseSpeicher()).calls.find((call) => call.direction === "inbound");
    assert.equal(eingehend.language, "en", "eingehender Anruf startet auf Englisch, gespeicherte Sprachen zaehlen nicht");
  } finally {
    await srv.stop();
  }
});

test("5986-4b: Eingehender Anruf bei erschoepfter Kostendecke wird auf englisch abgewiesen, auch wenn die Nummer fr gespeichert hat", async () => {
  const srv = await starteMitGespeichertenSprachen(
    {
      env: { MAX_BUDGET_EUR: "0" },
      seed: seedWithTelnyxNumber(),
    },
    [{ sql: NUMMERNSPRACHE_SQL, werte: [TELNYX_TEST_TENANT_NUMBER, "fr"] }],
  );
  try {
    const res = await postTelnyxIncoming(srv, { callSid: "CA5986four_b" });
    assert.equal(res.status, HTTP_OK);
    const texml = await res.text();
    assert.match(texml, /<Hangup\/>/);
    assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `englische Ansage bei erreichter Kostendecke: ${texml}`);
  } finally {
    await srv.stop();
  }
});
