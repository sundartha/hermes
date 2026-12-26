import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { ENDE_SQL, LEBT, OHNE_ANGABE, VERBUNDEN_SQL, beendetUm, calleeVon, fehler, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 90_000 };
const TAKT_MS = 15_000;
const ZWEI_TAKTE_MS = 2 * TAKT_MS;
const BETREIBER = seedCall().tenantId;

const sechzig = (art) => Array.from({ length: 60 }, (_leer, nr) => `call_9229_${art}_${String(nr).padStart(2, "0")}`);
const ZUERST_GEFRAGT_LEBEN = sechzig("a_lebt");
const DANACH_GEFRAGT_GESTOERT = sechzig("b_gestoert");
const ZULETZT_GEFRAGT = "call_9229_c_letzter";

const umgebung = {};

before(async () => {
  umgebung.attrappe = await starteTelnyxUndElevenLabs();
  umgebung.srv = await starteHermesAufPglite({
    env: nachfrageUmgebung({ attrappe: umgebung.attrappe, signer: makeTelnyxSigner(), kennung: "9229_stoerung", taktMs: TAKT_MS }),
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

const zeile = (id) => ({ id, tenant_id: BETREIBER, begonnen: isoVor(125), abgehoben: isoVor(120), verbunden: isoVor(120), dauer: 36_000 });

test("9229 Nachfrage: antwortet Telnyx fuer 60 von 121 Anrufen mit 500, fragt Hermes in derselben Runde trotzdem weiter, und der letzte Anruf endet mit der Endezeit von Telnyx", GRENZE, async () => {
  const { attrappe, srv } = umgebung;
  const endeUm = isoVor(30);
  for (const id of ZUERST_GEFRAGT_LEBEN) attrappe.antworte(calleeVon(id), LEBT);
  for (const id of DANACH_GEFRAGT_GESTOERT) attrappe.antworte(calleeVon(id), fehler(500));
  attrappe.antworte(calleeVon(ZULETZT_GEFRAGT), beendetUm(endeUm));
  await srv.uhr.anhalten();
  await srv.sql(VERBUNDEN_SQL, [JSON.stringify([...ZUERST_GEFRAGT_LEBEN, ...DANACH_GEFRAGT_GESTOERT, ZULETZT_GEFRAGT].map(zeile))]);

  const letzter = async () => (await srv.sql(ENDE_SQL, [ZULETZT_GEFRAGT])).rows[0];
  await spaetestens(() => attrappe.abfragen().length > 0, ZWEI_TAKTE_MS);
  assert.ok(attrappe.abfragen().length > 0, "Vorbedingung: Hermes fragt Telnyx nach den laufenden Leitungen");
  await spaetestens(async () => (await letzter()).status !== "active", ZWEI_TAKTE_MS);

  const { status, ended_at: ende } = await letzter();
  assert.equal(status, "completed", `der letzte Anruf wartet nicht auf spaetere Runden (bisher ${attrappe.abfragen().length} Abfragen)`);
  assert.equal(new Date(ende).toISOString(), endeUm, "das Ende ist die von Telnyx genannte Endezeit");
});
