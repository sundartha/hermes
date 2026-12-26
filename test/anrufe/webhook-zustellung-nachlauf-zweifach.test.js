import assert from "node:assert/strict";
import { test } from "node:test";

import { nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { endeSchreibenScheitert } from "./datenbank-stoerung.js";
import { legeEingehendenAnrufAn, meldeEndstatus } from "./gespraech-nach-auflegen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { mitInstanzHinterRelais } from "./zwei-instanzen-postgres.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const MS_JE_S = 1_000;
const OFFENE_TRANSAKTIONEN_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND state LIKE 'idle in transaction%'`;

async function mitVerbundenemAnruf(t, callId, lauf) {
  await mitInstanzHinterRelais(t, { aenderungen: true }, async ({ a, sql, signer, relais, aenderungen }) => {
    await legeEingehendenAnrufAn(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, jetztMs: nowSeconds() * MS_JE_S });
    let nummer = 0;
    await lauf({
      a, sql, relais, aenderungen,
      melde: () => meldeEndstatus(a, { callId, signer, jetztMs: nowSeconds() * MS_JE_S, nummer: (nummer += 1) }),
      ende: async () => {
        const { rows: [{ status, buchungen }] } = await sql(ENDE_SQL, [callId]);
        return { status, buchungen };
      },
    });
  });
}

test("hängt die Datenbank, wenn Telnyx das Ende eines verbundenen eingehenden Anrufs meldet, bekommt Telnyx 503, und die nächste Zustellung beendet und bucht den Anruf genau einmal", GRENZE, async (t) => {
  await mitVerbundenemAnruf(t, "call_eingehend_datenbank_haengt", async ({ relais, melde, ende }) => {
    relais.anhalten();
    assert.equal(await melde(), HTTP_NICHT_ERREICHBAR);
    relais.fortsetzen();
    assert.equal(await melde(), HTTP_OK);
    assert.deepEqual(await ende(), { status: "completed", buchungen: 1 });
    assert.equal(await melde(), HTTP_OK);
    assert.deepEqual(await ende(), { status: "completed", buchungen: 1 });
  });
});

test("lehnt die Datenbank das Ende eines verbundenen eingehenden Anrufs ab, bekommt Telnyx 503, es bleibt keine offene Transaktion zurück, und die nächste Zustellung beendet den Anruf", GRENZE, async (t) => {
  const callId = "call_eingehend_datenbank_lehnt_ab";
  await mitVerbundenemAnruf(t, callId, async ({ a, sql, aenderungen, melde, ende }) => {
    const stoerung = await endeSchreibenScheitert(sql, callId);
    assert.equal(await melde(), HTTP_NICHT_ERREICHBAR);
    assert.equal((await ende()).status, "active");
    await warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => {
      const { rows: [{ anzahl }] } = await sql(OFFENE_TRANSAKTIONEN_SQL);
      return anzahl === 0;
    });
    await stoerung.beheben();
    assert.equal(await melde(), HTTP_OK);
    assert.deepEqual(await ende(), { status: "completed", buchungen: 1 });
  });
});
