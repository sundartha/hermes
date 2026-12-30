import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { ANRUF_ANLEGEN_SQL } from "../anrufe/transkript-lauf-hilfen.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const ANDERE_INSTANZ = "andere-instanz";

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] }),
  });
  await srv.sql("INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now() + interval '1 hour')", [ANDERE_INSTANZ]);
}, GRENZE);

after(() => srv?.stop());

async function anrufDerAnderenInstanz(id) {
  await srv.sql(ANRUF_ANLEGEN_SQL, [id, BOOTSTRAP_TENANT_ID, isoVor(0)]);
  await srv.sql("UPDATE call SET instanz = $2 WHERE id = $1", [id, ANDERE_INSTANZ]);
}

async function meldeBeendet(callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  return antwort.status;
}

async function anrufzeile(callId) {
  const { rows } = await srv.sql("SELECT status, ended_at IS NOT NULL AS hat_ende FROM call WHERE id = $1", [callId]);
  return { ...rows[0] };
}

test("Meldet Telnyx das Ende eines Anrufs, während die Datenbank ausfällt, bekommt es 503, und die nächste Zustellung beendet den Anruf", GRENZE, async () => {
  const callId = "call_2662_ausfall";
  await anrufDerAnderenInstanz(callId);

  await srv.stoeren.mitFehler(/./);
  try {
    assert.equal(await meldeBeendet(callId), HTTP_NICHT_ERREICHBAR, "ohne gespeichertes Ende muss Telnyx die Meldung noch einmal schicken");
  } finally {
    await srv.stoeren.aufheben();
  }
  assert.deepEqual(await anrufzeile(callId), { status: "active", hat_ende: false });

  assert.equal(await meldeBeendet(callId), HTTP_OK);
  assert.deepEqual(await anrufzeile(callId), { status: "completed", hat_ende: true });
});

test("Meldet Telnyx das Ende eines Anrufs, den Hermes nicht kennt, bekommt es 200, und Hermes sucht den Anruf nur einmal", GRENZE, async () => {
  const callId = "call_gibt_es_nicht_2662";
  const kennung = await srv.anfragen.zaehlen(/./, callId);

  assert.equal(await meldeBeendet(callId), HTTP_OK);
  await srv.hintergrund.abwarten();
  const abfragen = await srv.anfragen.gezaehlt(kennung);
  assert.equal(abfragen, 2, "eine Leseabfrage und eine Abfrage für den einzigen Mandanten, also ein Versuch");
});
