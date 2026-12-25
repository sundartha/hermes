import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { LEBT, OHNE_ANGABE, VERBUNDEN_SQL, calleeVon, fehler, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 90_000 };
const TAKT_MS = 5_000;
const INNERHALB_DER_RUNDE_MS = 2_000;
const ZWEI_TAKTE_MS = 3 * TAKT_MS;
const HOECHSTENS_JE_RUNDE = 20;
const EINE_MINUTE_MS = 61_000;
const ANRUFE = Array.from({ length: 100 }, (_leer, nr) => `call_9011_gedrosselt_${String(nr).padStart(3, "0")}`);
const BETREIBER = seedCall().tenantId;

const umgebung = {};

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs();
  umgebung.srv = await starteHermesAufPglite({
    env: nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: makeTelnyxSigner(), kennung: "9011_drosselung", taktMs: TAKT_MS }),
    seed: seedState({ tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] }),
  });
}, START);

after(async () => {
  umgebung.attrappe?.gibFrei(OHNE_ANGABE);
  await umgebung.srv?.stop();
  await umgebung.attrappe?.close();
});

async function spaetestens(bedingung, ms) {
  const signal = AbortSignal.timeout(ms);
  await umgebung.srv.warteBis({ signal }, bedingung, [umgebung.attrappe.ereignisse]).catch((grund) => {
    if (!signal.aborted) throw grund;
  });
}

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

const zeile = (id) => ({ id, tenant_id: BETREIBER, begonnen: isoVor(125), abgehoben: isoVor(120), verbunden: isoVor(120), dauer: 36_000 });

test("9011 Nachfrage K13: drosselt Telnyx mit 429, stellt Hermes in dieser Runde hoechstens 20 Abfragen fuer 100 Anrufe; sobald Telnyx wieder antwortet, werden alle gefragt und laufen weiter", GRENZE, async () => {
  const { attrappe, srv } = umgebung;
  attrappe.antworteSonst(fehler(429, "10011"));
  await srv.uhr.anhalten();
  await srv.sql(VERBUNDEN_SQL, [JSON.stringify(ANRUFE.map(zeile))]);

  await spaetestens(() => attrappe.abfragen().length > 0, ZWEI_TAKTE_MS);
  assert.ok(attrappe.abfragen().length > 0, "Hermes fragt Telnyx nach den laufenden Leitungen");
  await verstrichen(INNERHALB_DER_RUNDE_MS);
  assert.ok(attrappe.abfragen().length <= HOECHSTENS_JE_RUNDE, `nach der ersten 429 fragt Hermes in dieser Runde nicht weiter (gezaehlt: ${attrappe.abfragen().length} Abfragen)`);

  attrappe.antworteSonst(LEBT);
  const vorDerErholung = attrappe.abfragen().length;
  await uhrVorstellen(srv, EINE_MINUTE_MS);
  const ohneAntwort = () => {
    const beantwortet = new Set(attrappe.abfragen().slice(vorDerErholung));
    return ANRUFE.filter((id) => !beantwortet.has(calleeVon(id)));
  };
  await spaetestens(() => ohneAntwort().length === 0, 2 * ZWEI_TAKTE_MS);
  assert.deepEqual(ohneAntwort(), [], "nach dem Ende der Drosselung wird jede Leitung gefragt");

  const { rows } = await srv.sql("SELECT DISTINCT status FROM call WHERE id = ANY($1)", [ANRUFE]);
  assert.deepEqual(rows.map(({ status }) => status), ["active"], "429 beendet keinen Anruf");
});
