import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  OWNER_TEST_NUMBER,
  seedState,
  TELNYX_TEST_SIGNATURE_HEADERS,
  postElRueckfall,
} from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const UNBEKANNTE_NUMMER = "+49999999999";
const ENGLISCHE_AZURE_STIMME = "Azure.en-GB-SoniaNeural";
const DEUTSCHE_NUMMER = Object.freeze({
  id: "num_owner_de",
  e164: OWNER_TEST_NUMBER.e164,
  tenantId: BOOTSTRAP_TENANT_ID,
  provider: "telnyx",
  status: "active",
  country: "DE",
});

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }], numbers: [DEUTSCHE_NUMMER] }),
  });
}, GRENZE);

after(() => srv?.stop(), GRENZE);

async function rufeAn(callSid, ziel) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: callSid, From: "+4915112345678", ...ziel }),
  });
  assert.equal(res.status, 200);
  return res.text();
}

const angelegteAnrufe = async (callSid) => (await srv.leseSpeicher()).calls.filter((anruf) => anruf.twilioSid === callSid);

async function ansageOhneSprachagent(callId) {
  return (await postElRueckfall(srv, { callId })).text();
}

test("Ein Anruf auf eine unbekannte Nummer hört eine englische Absage, wird aufgelegt und nicht gespeichert", GRENZE, async () => {
  const twiml = await rufeAn("CAunbekannt", { To: UNBEKANNTE_NUMMER });
  assert.ok(twiml.includes(LOCALES.en.nummerNichtErreichbar), `englische Absage: ${twiml}`);
  assert.match(twiml, /<Hangup/);
  assert.ok(!twiml.includes('name="stream_token"'), `keine Verbindung zum Sprachagenten: ${twiml}`);
  assert.deepEqual(await angelegteAnrufe("CAunbekannt"), []);
});

test("Ein Anruf ohne Zielnummer wird aufgelegt und nicht gespeichert", GRENZE, async () => {
  assert.match(await rufeAn("CAohneziel", {}), /<Hangup/);
  assert.deepEqual(await angelegteAnrufe("CAohneziel"), []);
});

test("Ein Anruf auf eine Kundennummer wird verbunden und gespeichert; antwortet der Sprachagent nicht, hört der Anrufer einen Satz und wird aufgelegt", GRENZE, async () => {
  assert.match(await rufeAn("CAbekannt", { To: OWNER_TEST_NUMBER.e164 }), /<Dial/);
  const anrufe = await angelegteAnrufe("CAbekannt");
  assert.deepEqual(anrufe.map(({ to }) => to), [OWNER_TEST_NUMBER.e164]);
  assert.match(await ansageOhneSprachagent(anrufe[0].id), /<Say[^>]*>[^<]+<\/Say><Hangup\/>/);
});

test("Ein Anruf auf eine deutsche Nummer beginnt auf Englisch, denn das Land der Nummer bestimmt die Sprache nicht", GRENZE, async () => {
  await rufeAn("CAdeutsch", { To: OWNER_TEST_NUMBER.e164 });
  const [anruf] = await angelegteAnrufe("CAdeutsch");
  assert.equal(anruf.language, "en");
  const twiml = await ansageOhneSprachagent(anruf.id);
  assert.match(twiml, new RegExp(`language="${LOCALES.en.sttLocale}"`));
  assert.ok(twiml.includes(`voice="${ENGLISCHE_AZURE_STIMME}"`), `englische Stimme: ${twiml}`);
});
