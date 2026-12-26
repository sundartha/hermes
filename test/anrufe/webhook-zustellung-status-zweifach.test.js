import assert from "node:assert/strict";
import { test } from "node:test";

import { PROVIDER_WEBHOOK_HARDCUT_MS } from "../../src/begriffe/turn-budget.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  WEBHOOK_ZUSTELLUNG_SECRET,
  mitDatenbankVorDemStart,
  mitInstanzHinterRelais,
} from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NICHT_ERREICHBAR = 503;
const ANRUF = "call_status1";
const ANRUF_HAENGT = "call_status2";
const EINE_ZUSAMMENFASSUNG = 1;
const ZAUN_ANRUFE = ["call_zaun1", "call_zaun2"];
const ZUSAMMENFASSUNGEN_MIT_ZAUN = EINE_ZUSAMMENFASSUNG + ZAUN_ANRUFE.length;
const ZEILEN = [
  { role: "caller", text: "Ich moechte einen Termin" },
  { role: "agent", text: "Gern, wann passt es Ihnen?" },
];
const GESPRAECHE = [ANRUF, ...ZAUN_ANRUFE].map((id) => mitGespraech({ id, direction: "outbound", transcript: ZEILEN }));
const GESPRAECH_SQL = "UPDATE call SET cost_profile = $2, elevenlabs_conversation_id = $3, bridged_at = answered_at::timestamptz WHERE id = $1";
const STATUS_SQL = "SELECT status FROM call WHERE id = $1";
const OHNE_ERKENNUNG = "[webhook-idempotenz] wiederholte_zustellung weg=status art=ohne_erkennung grund=frist";

function signierterEndstatus(signer, callId) {
  const rumpf = new URLSearchParams({ CallStatus: "completed", CallSid: `CA_${callId}` }).toString();
  const zeitstempel = String(nowSeconds());
  return {
    pfad: `/voice/status?callId=${callId}`,
    optionen: {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
        "telnyx-timestamp": zeitstempel,
      },
      body: rumpf,
    },
  };
}

const senden = async (instanz, zustellung) => {
  const antwort = await abrufMitFrist(`${instanz.localUrl}${zustellung.pfad}`, zustellung.optionen);
  return { status: antwort.status, text: await antwort.text() };
};

test("Status-Endzustellung gleichzeitig an zwei Instanzen: dieselbe Antwort, die Zusammenfassung entsteht genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = await starteFertigeGespraeche(GESPRAECHE);
  t.after(() => gespraeche.close());
  await mitDatenbankVorDemStart(
    t,
    { anrufe: [ANRUF, ...ZAUN_ANRUFE], env: { ...gespraeche.env, WEBHOOK_ZUSTELLUNG_SECRET }, aenderungen: true },
    async ({ sql, signer, modell, starte, aenderungen }) => {
      for (const { id, costProfile, elevenlabsConversationId } of GESPRAECHE) await sql(GESPRAECH_SQL, [id, costProfile, elevenlabsConversationId]);
      const [a, b] = [await starte(), await starte()];
      const vorher = modell.count();
      const quellen = { quellen: [aenderungen, a.ereignisse, b.ereignisse] };
      const zusammenfassungenBis = (anzahl) => warteBis(t, quellen, () => modell.count() - vorher >= anzahl);
      const zustellung = signierterEndstatus(signer, ANRUF);
      const [vonA, vonB] = await Promise.all([senden(a, zustellung), senden(b, zustellung)]);
      assert.equal(vonA.status, HTTP_OK);
      assert.deepEqual(vonB, vonA);
      await zusammenfassungenBis(EINE_ZUSAMMENFASSUNG);
      for (const [nr, anruf] of ZAUN_ANRUFE.entries()) {
        assert.equal((await senden([a, b][nr], signierterEndstatus(signer, anruf))).status, HTTP_OK);
      }
      await zusammenfassungenBis(ZUSAMMENFASSUNGEN_MIT_ZAUN);
      assert.equal(modell.count() - vorher, ZUSAMMENFASSUNGEN_MIT_ZAUN);
    },
  );
});

test("Endstatus bei hängender Datenbank: die Instanz antwortet rechtzeitig mit 503, und die nächste Zustellung beendet den Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzHinterRelais(t, { anrufe: [ANRUF_HAENGT], aenderungen: true }, async ({ a, sql, signer, relais, aenderungen }) => {
    relais.anhalten();
    const beginn = Date.now();
    const antwort = await senden(a, signierterEndstatus(signer, ANRUF_HAENGT));
    assert.equal(antwort.status, HTTP_NICHT_ERREICHBAR);
    assert.ok(Date.now() - beginn < PROVIDER_WEBHOOK_HARDCUT_MS);
    assert.ok(a.stdout.includes(OHNE_ERKENNUNG), a.stdout);
    relais.fortsetzen();
    assert.equal((await senden(a, signierterEndstatus(signer, ANRUF_HAENGT))).status, HTTP_OK);
    const stand = await warteBis(t, { quellen: [aenderungen] }, async () => {
      const { status } = (await sql(STATUS_SQL, [ANRUF_HAENGT])).rows[0];
      return status === "completed" && status;
    });
    assert.equal(stand, "completed");
  });
});
