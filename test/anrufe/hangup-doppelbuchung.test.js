import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { meldeLeitungAufgelegt } from "./gespraech-nach-auflegen.js";
import { calleeVon, elVon } from "./leitung-nachfrage-attrappe.js";
import { aufgelegt, endeVon, starteWelt, verbunden, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const GEFUEHRTE_MINUTEN = 1;
const KEINE_CENT = 0;
const ABGERECHNET_SQL = "SELECT billed_at IS NOT NULL AS abgerechnet FROM call WHERE id = $1";

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

async function legtAuf(callId, leitung) {
  assert.equal(await meldeLeitungAufgelegt(welt.srv, { callId, leitung, signer: welt.signer, jetztMs: welt.jetztMs }), HTTP_OK);
}

const abgerechnet = (t, callId) =>
  warte(t, welt, { worauf: `${callId} ist abgerechnet`, bis: async () => {
    const { rows: [zeile] } = await welt.srv.sql(ABGERECHNET_SQL, [callId]);
    return zeile.abgerechnet;
  } });

async function erwarteEineBuchung(t, callId) {
  await abgerechnet(t, callId);
  await abgerechnet(t, await aufgelegt(welt, `${callId}_danach`));
  await welt.srv.hintergrund.abwarten();
  const { status, minuten, buchungen } = await endeVon(welt, callId);
  assert.deepEqual({ status, minuten, buchungen }, { status: "completed", minuten: GEFUEHRTE_MINUTEN, buchungen: 1 });
  const { usage } = await welt.srv.leseSpeicher();
  assert.equal(usage[BOOTSTRAP_TENANT_ID]?.costCents ?? KEINE_CENT, KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
}

for (const { fall, id, beende } of [
  { fall: "wird ein Gespräch einmal als aufgelegt gemeldet", id: "call_bucht_einmal", beende: (callId) => legtAuf(callId, calleeVon(callId)) },
  {
    fall: "kommen die Meldungen beider Leitungen nacheinander",
    id: "call_bucht_nacheinander",
    beende: async (callId) => {
      await legtAuf(callId, calleeVon(callId));
      await legtAuf(callId, elVon(callId));
    },
  },
  { fall: "kommen die Meldungen beider Leitungen gleichzeitig", id: "call_bucht_gleichzeitig", beende: (callId) => Promise.all([calleeVon(callId), elVon(callId)].map((leitung) => legtAuf(callId, leitung))) },
])
  test(`${fall}, werden seine Minuten genau einmal gebucht`, GRENZE, async (t) => {
    await verbunden(welt, id);
    await beende(id);
    await erwarteEineBuchung(t, id);
  });

test("kommt die Meldung der zweiten Leitung erst nach einem Neustart, werden die Minuten nicht noch einmal gebucht", START, async (t) => {
  const id = await verbunden(welt, "call_bucht_nach_neustart");
  await legtAuf(id, calleeVon(id));
  await abgerechnet(t, id);
  welt.srv = await welt.srv.neustart();
  await welt.vergehen(0);
  await legtAuf(id, elVon(id));
  await erwarteEineBuchung(t, id);
});
