import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { LEBT, OHNE_ANGABE, VERBUNDEN_SQL, calleeVon, fehler, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 90_000 };
const TAKT_MS = 15_000;
const HOECHSTENS_JE_RUNDE = 20;
const EINE_MINUTE_MS = 61_000;
const ANRUFE = Array.from({ length: 100 }, (_leer, nr) => `call_9011_gedrosselt_${String(nr).padStart(3, "0")}`);
const BETREIBER = seedCall().tenantId;

const umgebung = {};

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs();
  umgebung.srv = await starteHermesAufTestdatenbank({
    env: nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: makeTelnyxSigner(), kennung: "9011_drosselung", taktMs: TAKT_MS }),
    seed: seedState({ tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, START);

after(async () => {
  umgebung.attrappe?.gibFrei(OHNE_ANGABE);
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

const zeile = (id) => ({ id, tenant_id: BETREIBER, begonnen: isoVor(125), abgehoben: isoVor(120), verbunden: isoVor(120), dauer: 36_000 });

test("9011 Nachfrage K13: drosselt Telnyx mit 429, stellt Hermes in dieser Runde hoechstens 20 Abfragen fuer 100 Anrufe; sobald Telnyx wieder antwortet, werden alle gefragt und laufen weiter", GRENZE, async () => {
  const { attrappe, srv } = umgebung;
  attrappe.antworteSonst(fehler(429, "10011"));
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
  await srv.sql(VERBUNDEN_SQL, [JSON.stringify(ANRUFE.map(zeile))]);

  await srv.hintergrund.starte("fristen");
  assert.ok(attrappe.abfragen().length > 0, "Hermes fragt Telnyx nach den laufenden Leitungen");
  assert.ok(attrappe.abfragen().length <= HOECHSTENS_JE_RUNDE, `nach der ersten 429 fragt Hermes in dieser Runde nicht weiter (gezaehlt: ${attrappe.abfragen().length} Abfragen)`);

  attrappe.antworteSonst(LEBT);
  const vorDerErholung = attrappe.abfragen().length;
  await uhrVorstellen(srv, EINE_MINUTE_MS);
  await srv.hintergrund.starte("fristen");
  const beantwortet = new Set(attrappe.abfragen().slice(vorDerErholung));
  assert.deepEqual(ANRUFE.filter((id) => !beantwortet.has(calleeVon(id))), [], "nach dem Ende der Drosselung wird jede Leitung gefragt");

  const { rows } = await srv.sql("SELECT DISTINCT status FROM call WHERE id = ANY($1)", [ANRUFE]);
  assert.deepEqual(rows.map(({ status }) => status), ["active"], "429 beendet keinen Anruf");
});
