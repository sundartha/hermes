import assert from "node:assert/strict";

import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { messwerteUmgebung, wartezeitenBisJetzt } from "../gemeinsam/wartezeit-export.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { TELNYX_TEST_OWNER_NUMBER, nowSeconds } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { makeTelnyxSigner, starteAnruf, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { meldeLeitungAufgelegt } from "./gespraech-nach-auflegen.js";

const gewaehltNach = (ms) => (welt) => uhrVorstellen(welt.srv, ms);

export async function starteVorspannWelt(zusatz = {}) {
  const empfaenger = await startEmpfaenger();
  const welt = { empfaenger, signer: makeTelnyxSigner(), jetztMs: nowSeconds() * 1_000, beimWaehlen: gewaehltNach(0) };
  welt.telnyx = await starteAttrappe(undefined, null, (_callId, res) => welt.beimWaehlen(welt, res));
  welt.stop = async () => {
    await welt.srv?.stop();
    await welt.telnyx.close();
    await empfaenger.stop();
  };
  welt.wahlDauert = (ms) => {
    welt.beimWaehlen = gewaehltNach(ms);
  };
  welt.srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannUmgebung({ attrappe: welt.telnyx, signer: welt.signer, publicUrl: "https://agent.test", kennung: "10112" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ...messwerteUmgebung(empfaenger),
      ...zusatz,
    },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  await uhrAnhalten(welt.srv);
  return welt;
}

export async function neuGemessen(t, { empfaenger }, { strecke, vorher }) {
  const jetzt = await wartezeitenBisJetzt(t, empfaenger, strecke);
  return { werte: jetzt.werte - vorher.werte, sekunden: jetzt.sekunden - vorher.sekunden };
}

export async function gewaehlt(welt, ziel, sekunden = 0) {
  welt.wahlDauert(sekunden * 1_000);
  const { status, koerper } = await starteAnruf(welt.srv, ziel);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

export async function legeAuf({ srv, signer }, callId, leitungen) {
  for (const leitung of leitungen)
    assert.equal(await meldeLeitungAufgelegt(srv, { callId, leitung, signer, jetztMs: nowSeconds() * 1_000 }), 200);
  await srv.hintergrund.abwarten();
}
