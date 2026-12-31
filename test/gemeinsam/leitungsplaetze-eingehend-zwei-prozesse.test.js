import assert from "node:assert/strict";
import test from "node:test";

import { abrufMitFrist } from "./antwortfrist.mjs";
import { mitZweiHermesAufPostgres, neueAnrufe, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { mitVerbindung } from "./postgres-datenbank.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const AUSGEHEND_BELEGT = 89;
const EINGEHEND_BELEGT = 10;
const PLAETZE_JE_EL_UEBERGABE = 2;
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  SELECT $1 || n, 'telnyx', 'tenant_fremd', now() + interval '1 hour', $2 FROM generate_series(1, $3) AS n`;
const EINGEHEND_SQL = "SELECT count(*)::int AS anzahl FROM leitungsplatz WHERE richtung = 'eingehend'";
const GEWAEHLT_SQL = "SELECT call_control_id FROM call WHERE id = $1";
const ANRUFE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE direction = 'inbound'";
const ZWEI_SEKUNDEN_AUF_DIE_TABELLE_WARTEN_SQL = "SET lock_timeout = '2s'; SELECT 1 FROM leitungsplatz LIMIT 1";
const POSTGRES_WARTEN_ABGELAUFEN = "55P03";
const VOR_ABLAUF = "Antwort vor Ablauf von 2 Sekunden";
const NACH_ABLAUF = "Antwort erst nach Ablauf von 2 Sekunden";

let zaehler = 0;
async function nimmAn(prozess, nummer) {
  zaehler += 1;
  const antwort = await abrufMitFrist(
    `${prozess.localUrl}/voice/incoming`,
    {
      method: "POST",
      body: new URLSearchParams({ CallSid: `CAzp${zaehler}`, From: "+4915112340000", To: nummer }),
    },
  );
  return antwort.status;
}

async function zweiSekundenAufDieTabelleWarten(verbindung) {
  try {
    await verbindung.query(ZWEI_SEKUNDEN_AUF_DIE_TABELLE_WARTEN_SQL);
    return VOR_ABLAUF;
  } catch (fehler) {
    if (fehler.code !== POSTGRES_WARTEN_ABGELAUFEN) throw fehler;
    return NACH_ABLAUF;
  }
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
      assert.equal(await nimmAn(a, nummer), HTTP_OK);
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
  "SG-31 Eingehender Anruf bei voller Leitung: wird nicht wegen der Leitung abgewiesen und zaehlt nie gegen den ausgehenden Kundenanteil, auch nicht wenn die Datenbank der Leitungsplaetze nicht antwortet; der Anrufer bekommt dann trotzdem binnen 2 Sekunden eine Antwort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitBelegterLeitung(t, async ({ a, sql, nummer, db }) => {
      const { status, rechtzeitig } = await mitVerbindung(db.adresse, async (zweiter) => {
        await sql("BEGIN");
        await sql("LOCK TABLE leitungsplatz IN ACCESS EXCLUSIVE MODE");
        const zweiterWartet = zweiSekundenAufDieTabelleWarten(zweiter);
        let antwort;
        try {
          antwort = await nimmAn(a, nummer);
        } finally {
          await sql("COMMIT");
        }
        return { status: antwort, rechtzeitig: await zweiterWartet };
      });
      assert.equal(status, HTTP_OK);
      assert.equal(rechtzeitig, VOR_ABLAUF);
      assert.equal((await sql(ANRUFE_SQL)).rows[0].anzahl, 1);
      assert.equal((await sql(EINGEHEND_SQL)).rows[0].anzahl, EINGEHEND_BELEGT, "kein Platz belegt");
    });
  },
);
