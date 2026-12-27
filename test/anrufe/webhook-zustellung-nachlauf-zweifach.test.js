import assert from "node:assert/strict";
import { test } from "node:test";

import { nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { legeEingehendenAnrufAn, meldeEndstatus } from "./gespraech-nach-auflegen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { mitInstanzHinterRelais } from "./zwei-instanzen-postgres.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const MS_JE_S = 1_000;
const OFFENE_TRANSAKTIONEN_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND state LIKE 'idle in transaction%'`;

async function verbundenerAnruf({ a, sql, signer }, callId) {
  await legeEingehendenAnrufAn(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, jetztMs: nowSeconds() * MS_JE_S });
  let nummer = 0;
  return {
    melde: () => meldeEndstatus(a, { callId, signer, jetztMs: nowSeconds() * MS_JE_S, nummer: (nummer += 1) }),
    ende: async () => {
      const { rows: [{ status, buchungen }] } = await sql(ENDE_SQL, [callId]);
      return { status, buchungen };
    },
  };
}

const FAELLE = {
  "hängt die Datenbank, wenn Telnyx das Ende eines verbundenen eingehenden Anrufs meldet, bekommt Telnyx 503, und die nächste Zustellung beendet und bucht den Anruf genau einmal": async (t, instanz) => {
    const { relais } = instanz;
    const { melde, ende } = await verbundenerAnruf(instanz, "call_eingehend_datenbank_haengt");
    t.after(() => relais.fortsetzen());
    relais.anhalten();
    assert.equal(await melde(), HTTP_NICHT_ERREICHBAR);
    relais.fortsetzen();
    assert.equal(await melde(), HTTP_OK);
    assert.deepEqual(await ende(), { status: "completed", buchungen: 1 });
    assert.equal(await melde(), HTTP_OK);
    assert.deepEqual(await ende(), { status: "completed", buchungen: 1 });
  },

  "lehnt die Datenbank das Ende eines verbundenen eingehenden Anrufs ab, bekommt Telnyx 503, es bleibt keine offene Transaktion zurück, und die nächste Zustellung beendet den Anruf": async (t, instanz) => {
    const { a, sql, aenderungen } = instanz;
    const callId = "call_eingehend_datenbank_lehnt_ab";
    const { melde, ende } = await verbundenerAnruf(instanz, callId);
    const stoerung = await stoereDatenbank(t, sql, speichernDesEndes(callId));
    assert.equal(await melde(), HTTP_NICHT_ERREICHBAR);
    assert.equal((await ende()).status, "active");
    await warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => {
      const { rows: [{ anzahl }] } = await sql(OFFENE_TRANSAKTIONEN_SQL);
      return anzahl === 0;
    });
    await stoerung.beheben();
    assert.equal(await melde(), HTTP_OK);
    assert.deepEqual(await ende(), { status: "completed", buchungen: 1 });
  },
};

test("Ende eines verbundenen eingehenden Anrufs, während die Datenbank gestört ist", GRENZE, async (t) => {
  await mitInstanzHinterRelais(t, { aenderungen: true }, async (instanz) => {
    for (const [name, fall] of Object.entries(FAELLE)) await t.test(name, GRENZE, (unterfall) => fall(unterfall, instanz));
  });
});
