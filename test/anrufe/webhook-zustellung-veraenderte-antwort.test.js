import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { poolAufTestdatenbank } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

Object.assign(config.store, pgSpeicherKonfiguration("postgres://veraenderte-antwort.invalid/hermes"));
config.auth.webhookZustellungSecret = WEBHOOK_ZUSTELLUNG_SECRET;
const datenbank = await neueHermesDatenbank();
poolAufTestdatenbank(datenbank);
const { webhookZustellung } = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

async function beantworteteMeldung(callSid) {
  const meldung = { anker: [`in:${callSid}`], callSid };
  const { kennung } = await webhookZustellung.annehmen(meldung);
  await webhookZustellung.beantworten(kennung, meldung, { status: 200, contentType: "text/xml", body: "<Response>Guten Tag</Response>" });
  return { meldung, kennung };
}

test("Stellt Telnyx eine beantwortete Meldung noch einmal zu, gibt Hermes die gespeicherte Antwort unverändert aus", async () => {
  const { meldung } = await beantworteteMeldung("CA_unveraendert");

  const { antwort } = await webhookZustellung.annehmen(meldung);

  assert.deepEqual(
    { ...antwort, body: antwort?.body.toString("utf8") },
    { status: 200, contentType: "text/xml", body: "<Response>Guten Tag</Response>" },
  );
});

for (const { was, callSid, aenderung } of [
  { was: "der verschlüsselte Text", callSid: "CA_text", aenderung: "koerper = set_byte(koerper, 0, get_byte(koerper, 0) # 1)" },
  { was: "der Startwert der Verschlüsselung (iv)", callSid: "CA_iv", aenderung: "iv = set_byte(iv, 0, get_byte(iv, 0) # 1)" },
  { was: "das Echtheitsmerkmal (tag)", callSid: "CA_tag", aenderung: "tag = set_byte(tag, 0, get_byte(tag, 0) # 1)" },
  { was: "der Statuscode", callSid: "CA_status", aenderung: "status = 503" },
  { was: "der Inhaltstyp", callSid: "CA_inhaltstyp", aenderung: "content_type = 'text/html'" },
]) {
  test(`Wurde in der Datenbank ${was} einer gespeicherten Antwort verändert, gibt Hermes sie bei der nächsten Zustellung nicht aus`, async () => {
    const { meldung, kennung } = await beantworteteMeldung(callSid);
    const { rows } = await datenbank.query(`UPDATE webhook_zustellung SET ${aenderung} WHERE kennung = $1 RETURNING kennung`, [kennung]);
    assert.deepEqual(rows, [{ kennung }], "genau diese Antwort wurde verändert");

    const { eigen, antwort } = await webhookZustellung.annehmen(meldung);

    assert.deepEqual({ eigen, antwort }, { eigen: false, antwort: null });
  });
}
