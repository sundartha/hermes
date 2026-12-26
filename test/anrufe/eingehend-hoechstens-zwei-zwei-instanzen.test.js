import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const GRENZE = { timeout: 240_000 };
const HTTP_OK = 200;
const ANGENOMMEN = "angenommen";
const ABGEWIESEN = "abgewiesen";
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const ANRUFE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE direction = 'inbound'";

async function mitKundennummer(t, lauf) {
  await mitZweiHermesAufPostgres(t, { mandantGepinnt: false }, async ({ a, b, sql }) => {
    const { rows } = await sql(NUMMER_SQL, [BOOTSTRAP_TENANT_ID]);
    const rufeAn = async (instanz, sid) => {
      const antwort = await abrufMitFrist(`${instanz.localUrl}/voice/incoming`, {
        method: "POST",
        body: new URLSearchParams({ CallSid: sid, From: "+4915112340000", To: rows[0].e164 }),
      });
      assert.equal(antwort.status, HTTP_OK);
      const xml = await antwort.text();
      if (xml.includes("<Dial")) return ANGENOMMEN;
      assert.match(xml, /This line is currently unavailable\. Please try again later\. Goodbye\.<\/Say>\s*<Hangup\/>/);
      return ABGEWIESEN;
    };
    const anrufe = async () => (await sql(ANRUFE_SQL)).rows[0].anzahl;
    return lauf({ a, b, sql, rufeAn, anrufe });
  });
}

test("Kommen drei Anrufe fuer denselben Kunden gleichzeitig an zwei Instanzen an, werden genau zwei angenommen", GRENZE, async (t) => {
  if (!postgresVorhanden()) return;
  await mitKundennummer(t, async ({ a, b, rufeAn, anrufe }) => {
    const antworten = await Promise.all([rufeAn(a, "CAgleich1"), rufeAn(b, "CAgleich2"), rufeAn(a, "CAgleich3")]);
    assert.deepEqual(antworten.toSorted(), [ABGEWIESEN, ANGENOMMEN, ANGENOMMEN]);
    assert.equal(await anrufe(), 2, "der abgewiesene Anruf hinterlaesst keine Anrufzeile");
  });
});

test("Ist die Tabelle der laufenden Anrufe nicht lesbar, wird auch der dritte Anruf angenommen, danach gilt die Grenze wieder", GRENZE, async (t) => {
  if (!postgresVorhanden()) return;
  await mitKundennummer(t, async ({ a, b, sql, rufeAn, anrufe }) => {
    assert.equal(await rufeAn(a, "CAlesbar1"), ANGENOMMEN);
    assert.equal(await rufeAn(b, "CAlesbar2"), ANGENOMMEN);
    await sql("BEGIN");
    await sql("LOCK TABLE leitungsplatz IN ACCESS EXCLUSIVE MODE");
    let dritter;
    try {
      dritter = await rufeAn(a, "CAunlesbar");
    } finally {
      await sql("COMMIT");
    }
    assert.equal(dritter, ANGENOMMEN, "im Zweifel nimmt Hermes den Anruf an");
    assert.equal(await anrufe(), 3);
    assert.equal(await rufeAn(b, "CAwiederlesbar"), ABGEWIESEN, "die ersten zwei Anrufe laufen noch");
  });
});
