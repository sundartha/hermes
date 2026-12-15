import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "./antwortfrist.mjs";
import { mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const WARTEGRENZE_MS = 5_000;
const ANTWORT_FRIST_MS = 2_000;
const LOG_FRIST_MS = WARTEGRENZE_MS + 3_000;
const AUSGEHEND_BELEGT = 89;
const EINGEHEND_BELEGT = 10;
const PLAETZE_JE_EL_UEBERGABE = 2;
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  SELECT $1 || n, 'telnyx', 'tenant_fremd', now() + interval '1 hour', $2 FROM generate_series(1, $3) AS n`;
const EINGEHEND_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE richtung = 'eingehend'";
const GEWAEHLT_SQL = "SELECT call_control_id FROM call WHERE id = $1";
const ANRUFE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE direction = 'inbound'";

let zaehler = 0;
async function nimmAn(prozess, nummer, fristMs) {
  zaehler += 1;
  const beginn = Date.now();
  const antwort = await abrufMitFrist(
    `${prozess.localUrl}/voice/incoming`,
    {
      method: "POST",
      body: new URLSearchParams({ CallSid: `CAzp${zaehler}`, From: "+4915112340000", To: nummer }),
    },
    { wartezeitMs: LOG_FRIST_MS },
  );
  return { status: antwort.status, dauerMs: Date.now() - beginn };
}

async function mitBelegterLeitung(t, lauf) {
  await mitZweiHermesAufPostgres(t, { mandantGepinnt: false, aenderungen: true }, async (ctx) => {
    const { rows } = await ctx.sql(NUMMER_SQL, [BOOTSTRAP_TENANT_ID]);
    await ctx.sql(BELEGEN_SQL, ["alt_aus_", "ausgehend", AUSGEHEND_BELEGT]);
    await ctx.sql(BELEGEN_SQL, ["alt_ein_", "eingehend", EINGEHEND_BELEGT]);
    return lauf({ ...ctx, nummer: rows[0].e164 });
  });
}

test(
  "Eingehend 5: ein in Prozess A angenommener eingehender Anruf laesst den ausgehenden Start in Prozess B warten",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitBelegterLeitung(t, async ({ a, b, sql, nummer, aenderungen }) => {
      assert.equal((await nimmAn(a, nummer)).status, HTTP_OK);
      await warteBis(
        t,
        { quellen: [aenderungen] },
        async () => (await sql(EINGEHEND_SQL)).rows[0].anzahl === EINGEHEND_BELEGT + PLAETZE_JE_EL_UEBERGABE,
      );
      const antwort = await neueAnrufe().rufeAn(b);
      assert.equal(antwort.status, HTTP_OK);
      const koerper = await antwort.json();
      assert.equal(koerper.status, "dialing");
      const { rows: gewaehlt } = await sql(GEWAEHLT_SQL, [koerper.callId]);
      assert.deepEqual(gewaehlt, [{ call_control_id: null }], "bei belegter Leitung wird nicht gewaehlt");
    });
  },
);

test(
  "SG-31 Eingehender Anruf bei voller Leitung: wird nie abgewiesen und zaehlt nie gegen den Kundenanteil, auch nicht wenn die Datenbank der Leitungsplaetze nicht antwortet",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitBelegterLeitung(t, async ({ a, sql, nummer }) => {
      await sql("BEGIN");
      await sql("LOCK TABLE leitungsplatz IN ACCESS EXCLUSIVE MODE");
      let antwort;
      try {
        antwort = await nimmAn(a, nummer);
        await warteBis(t, { quellen: [a.ereignisse], kind: a.child, ausgabe: () => a.stdout }, () =>
          /\[leitungsplaetze\] Eingehend nicht gezaehlt:/.test(a.stdout),
        );
      } finally {
        await sql("COMMIT");
      }
      assert.equal(antwort.status, HTTP_OK);
      assert.ok(antwort.dauerMs < ANTWORT_FRIST_MS, `Antwort wartet nicht auf die Datenbank: ${antwort.dauerMs} ms`);
      assert.equal((await sql(ANRUFE_SQL)).rows[0].anzahl, 1);
      assert.equal((await sql(EINGEHEND_SQL)).rows[0].anzahl, EINGEHEND_BELEGT, "kein Platz belegt");
    });
  },
);
