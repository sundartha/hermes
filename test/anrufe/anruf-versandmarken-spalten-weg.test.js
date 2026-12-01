import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { OWNER_TEST_NUMBER } from "../helpers.js";

const ANRUFER = "+4915112346631";
const SID = "v3:6630-h2-ohne-spalten";
const HTTP_OK = 200;
const ENTFERNT = ["summary_sms_sent_at", "summary_mail_sent_at", "not_placed_mail_sent_at"];

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });

test("Nach den Migrationen hat call die drei Versandmarken nicht mehr, ein angenommener Anruf steht trotzdem in call", async () => {
  const { db } = laufendesHermes();
  const { rows: spalten } = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'call'");
  const namen = spalten.map((zeile) => zeile.column_name);
  for (const spalte of ENTFERNT) assert.ok(!namen.includes(spalte), spalte);
  assert.ok(namen.includes("billed_at"));
  assert.ok(namen.includes("inbox_entry_at"));
  const antwort = await laufendesHermes().aufwaermen("/voice/incoming", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallSid: SID, From: ANRUFER, To: OWNER_TEST_NUMBER.e164 }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM call WHERE twilio_sid = $1", [SID]);
  assert.equal(rows[0].anzahl, 1);
});
