import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { knoten } from "../gemeinsam/abfrageplan.js";
import { SYSTEM_LESER } from "../gemeinsam/system-leser.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = { timeout: 180_000 };
const ANRUFE_AUS_20_TAGEN = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
  SELECT 'anruf-' || n, 'kunde-' || (n % 1999), 'strom-' || n, 'outbound', 'completed',
    to_char(timestamp '2027-03-20 12:00:00' - (n % 20) * interval '1 day', 'YYYY-MM-DD"T"HH24:MI:SS".000Z"')
  FROM generate_series(1, 20000) AS n`;

test("Bei 20.000 Anrufen findet Hermes die Anrufe des Tages über den Index auf ihrem Beginn, ohne alle Anrufe zu lesen", ZEITGRENZE, async () => {
  const { speicher, db } = await oeffneFassadeAufTestdatenbank();
  await db.query("INSERT INTO tenant (id, status) SELECT 'kunde-' || n, 'active' FROM generate_series(0, 1998) AS n");
  await db.query(ANRUFE_AUS_20_TAGEN);
  await db.query("ANALYZE call");
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse("2027-03-20T18:00:00.000Z") - jetztMs() });

  assert.equal(typeof speicher.tagessummen, "function", "der Speicher liefert die Tageszahlen über tagessummen()");
  const { mock: gesendet } = mock.method(db, "query");
  await speicher.tagessummen();
  gesendet.restore();
  const abfragen = gesendet.calls.map(({ arguments: [text, werte] }) => ({ text, werte }));
  const anrufabfragen = abfragen.filter(({ text }) => /\bcall\b/.test(text));

  await db.exec(`SET ROLE ${SYSTEM_LESER}`);
  const zugriffe = [];
  for (const { text, werte } of anrufabfragen) {
    const { rows } = await db.query(`EXPLAIN (FORMAT JSON) ${text}`, werte);
    const [{ Plan: plan }] = rows[0]["QUERY PLAN"];
    zugriffe.push(...knoten(plan));
  }
  assert.ok(zugriffe.some((zugriff) => zugriff["Index Name"] === "call_started_at_idx"), "die Anrufe des Tages kommen über call_started_at_idx");
  const liestAlleAnrufe = zugriffe.filter((zugriff) => zugriff["Relation Name"] === "call" && !zugriff["Index Cond"] && !zugriff["Recheck Cond"]);
  assert.deepEqual(liestAlleAnrufe.map((zugriff) => zugriff["Node Type"]), [], "Zugriffe, die alle Anrufe lesen");
});
