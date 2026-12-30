import assert from "node:assert/strict";
import { test } from "node:test";

import { AENDERUNGEN_DER_WARTESCHLANGE_MELDEN_SQL } from "../anrufe/hermes-mit-postgres.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteschlangeAnAdresse } from "../gemeinsam/pgboss-umgebung.js";
import { aufbau, bisVerarbeitet, genauEinKonto, KUNDE } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 240_000 });
const VERMERKEN_SQL = "INSERT INTO stripe_kunde_abgleich (kunde, gemeldet_am) VALUES ($1, clock_timestamp())";
const WARTENDE_ANRUFSTARTS_SQL = "SELECT 1 FROM pgboss.job WHERE name = 'anrufstart' AND state < 'active'";
const GESCHEITERTE_SQL = "SELECT output->>'message' AS grund FROM pgboss.job WHERE name = 'stripe_kunde' AND state = 'failed'";

async function serverHoltMehrmalsAb(t, { a, sql, aenderungen }, warteschlange) {
  for (const callId of ["call_marke_1", "call_marke_2", "call_marke_3"]) {
    await warteschlange.enqueue({ kind: "anrufstart", payload: { callId }, idempotencyKey: `anrufstart_${callId}` });
    await warteBis(t, { quellen: [aenderungen], kind: a.child, ausgabe: () => a.stdout }, async () => (await sql(WARTENDE_ANRUFSTARTS_SQL)).length === 0);
  }
}

test("Zwei Server teilen sich die Warteschlange, einer davon ohne Web-Login: Der gesunde bearbeitet den gemeldeten Kunden, und kein Auftrag scheitert", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t, { QUEUE_BACKEND: "pgboss", SESSION_SECRET: "" });
  if (!welt) return;
  const { a: ohneWebLogin, b, adresse, sql, weitererServer } = welt;
  await b.stop();
  const warteschlange = warteschlangeAnAdresse(t, adresse);
  await sql(AENDERUNGEN_DER_WARTESCHLANGE_MELDEN_SQL);
  await sql(VERMERKEN_SQL, [KUNDE]);
  await warteschlange.enqueue({ kind: "stripe_kunde", payload: { kunde: KUNDE }, idempotencyKey: `stripe_kunde_${KUNDE}` });
  await serverHoltMehrmalsAb(t, welt, warteschlange);
  assert.deepEqual(await sql(GESCHEITERTE_SQL), [], "der Server ohne Web-Login lässt den Auftrag für den gesunden liegen");

  const gesund = await weitererServer({ SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS });
  const zuZweit = { ...welt, a: ohneWebLogin, b: gesund };
  await bisVerarbeitet(t, zuZweit);

  assert.deepEqual(await sql(GESCHEITERTE_SQL), [], "auch zusammen mit dem gesunden Server scheitert kein Auftrag");
  await genauEinKonto(zuZweit);
});
