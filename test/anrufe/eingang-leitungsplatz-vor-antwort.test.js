import assert from "node:assert/strict";
import { test } from "node:test";

import { ANRUF_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { mitHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const STAND_SQL = `SELECT c.status, array_agg(l.anbieter ORDER BY l.anbieter) FILTER (WHERE l.richtung = 'eingehend') AS plaetze
  FROM call c LEFT JOIN leitungsplatz l ON l.call_id = c.id WHERE c.twilio_sid = $1 GROUP BY c.id, c.status`;
const ANGENOMMEN_UND_GEZAEHLT = [{ status: "active", plaetze: ["elevenlabs", "telnyx"] }];
const BELEGEN_DAUERT_SQL = `CREATE FUNCTION belegen_dauert() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_sleep(0.3); RETURN NULL; END $$;
  CREATE TRIGGER belegen_dauert BEFORE INSERT ON leitungsplatz FOR EACH STATEMENT EXECUTE FUNCTION belegen_dauert()`;

async function mitKundennummer(t, lauf) {
  await mitHermesAufPostgres(t, { mandantGepinnt: false }, async ({ srv, sql }) => {
    const { rows } = await sql(NUMMER_SQL, [BOOTSTRAP_TENANT_ID]);
    const rufeAn = async (sid) => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
        method: "POST",
        body: new URLSearchParams({ CallSid: sid, From: "+4915112340000", To: rows[0].e164 }),
      });
      return { status: antwort.status, xml: await antwort.text() };
    };
    return lauf({ sql, rufeAn });
  });
}

test(
  "Hat Hermes einen eingehenden Anruf angenommen, sind Anruf und Leitungsplatz schon gespeichert, auch wenn das Belegen dauert",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundennummer(t, async ({ sql, rufeAn }) => {
      await sql(BELEGEN_DAUERT_SQL);
      const antwort = await rufeAn("CAplatzvorantwort");
      const { rows } = await sql(STAND_SQL, ["CAplatzvorantwort"]);
      assert.equal(antwort.status, HTTP_OK);
      assert.match(antwort.xml, /<Dial/);
      assert.deepEqual(rows, ANGENOMMEN_UND_GEZAEHLT, "direkt nach der Antwort belegt der Anruf seine Leitungsplaetze");
    });
  },
);

test(
  "Startet derselbe Kunde gerade einen ausgehenden Anruf, wartet ein eingehender nicht darauf und wird angenommen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundennummer(t, async ({ sql, rufeAn }) => {
      await sql("SELECT pg_advisory_lock($1, hashtext($2))", [ANRUF_SPERRE_NAMENSRAUM, BOOTSTRAP_TENANT_ID]);
      const antwort = await rufeAn("CAnebenausgehend");
      assert.equal(antwort.status, HTTP_OK);
      assert.match(antwort.xml, /<Dial/, "der Anruf wird angenommen, waehrend der ausgehende Start die Sperre noch haelt");
    });
  },
);
