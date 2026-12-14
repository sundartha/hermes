import { test } from "node:test";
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
import { starteHermesAufPglite } from "../pg-helpers.js";
import { starteHermesAufPgliteMitSprachen } from "../helpers/sprachen-nachsaeen.js";

const ZEITGRENZE_MS = 120_000;
const UNKNOWN_TO = "+49999999999";
const ANRUFE_SQL = "SELECT id FROM call";
const anrufIds = async (srv) => (await srv.sql(ANRUFE_SQL)).rows.map((zeile) => zeile.id);
const anrufAnzahl = async (srv) => (await anrufIds(srv)).length;
const postElRueckfallFuerEinzigenAnruf = async (srv) => {
  const [callId] = await anrufIds(srv);
  return postElRueckfall(srv, { callId });
};

const FR_NUMBER = "+33111000222";
const EN_NUMBER = "+44111000333";
const GB_NUMMER_GESPEICHERTE_SPRACHE = "de";
const ENGLISCHE_AZURE_STIMME = "Azure.en-GB-SoniaNeural";
function geoSeed(einstellungsSprache) {
  return {
    nummernSprachen: { [OWNER_TEST_NUMBER.e164]: "de", [FR_NUMBER]: "fr", [EN_NUMBER]: GB_NUMMER_GESPEICHERTE_SPRACHE },
    einstellungsSprachen: einstellungsSprache ? { [BOOTSTRAP_TENANT_ID]: einstellungsSprache } : {},
    seed: geoBestand(),
  };
}

function geoBestand() {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
    numbers: [
      {
        id: "num_owner_de",
        e164: OWNER_TEST_NUMBER.e164,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        country: "DE",
      },
      {
        id: "num_fr",
        e164: FR_NUMBER,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        country: "FR",
      },
      {
        id: "num_en",
        e164: EN_NUMBER,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        country: "GB",
      },
    ],
  });
}

test("unbekannte To -> fail-closed Hangup + Audit, kein Stream, kein Call-Record", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CAtest", From: "+4915112345678", To: UNKNOWN_TO }),
    });
    assert.equal(res.status, 200);
    const twiml = await res.text();
    assert.match(twiml, /<Hangup/, "nicht-routbare Nummer wird hoeflich aufgelegt");
    assert.ok(!twiml.includes('name="stream_token"'), "kein Realtime-Stream fuer unbekannte To");
    await srv.warteBis(t, () => /\[audit\] inbound_unrouted/.test(srv.stdout));
    assert.equal(await anrufAnzahl(srv), 0, "kein Geist-Call fuer unbekannte To");
  } finally {
    await srv.stop();
  }
});

test("Charakterisierung LANG-16 - Inbound-Ablehnung fuer unbekannte Zielnummer ist englisch", async () => {
  const srv = await starteHermesAufPglite();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      headers: { "Accept-Language": "en-US" },
      body: new URLSearchParams({ CallSid: "CAtest", From: "+4915112345678", To: UNKNOWN_TO }),
    });
    assert.equal(res.status, 200);
    const twiml = await res.text();
    assert.ok(twiml.includes(LOCALES.en.nummerNichtErreichbar), `englische Ansage fuer eine unbekannte Nummer: ${twiml}`);
    assert.match(twiml, /<Hangup/);
    assert.equal(await anrufAnzahl(srv), 0, "kein Call-Record fuer unbekannte To");
  } finally {
    await srv.stop();
  }
});

test("fehlende To -> fail-closed Hangup + Audit, kein Call-Record", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CAtest", From: "+4915112345678" }),
    });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<Hangup/);
    await srv.warteBis(t, () => /\[audit\] inbound_unrouted/.test(srv.stdout));
    assert.equal(await anrufAnzahl(srv), 0);
  } finally {
    await srv.stop();
  }
});

test("bekannte Owner-To -> Fehlersatz + Call-Record", async () => {
  const srv = await starteHermesAufPglite();
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({
        CallSid: "CAtest",
        From: "+4915112345678",
        To: OWNER_TEST_NUMBER.e164,
      }),
    });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<Dial/);
    const rueckfall = await postElRueckfallFuerEinzigenAnruf(srv);
    assert.match(await rueckfall.text(), /<Say[^>]*>[^<]+<\/Say><Hangup\/>/, "Owner-Nummer ohne EL-Bedienung bekommt den Fehlersatz");
    const { calls } = await srv.leseSpeicher();
    assert.equal(calls.length, 1, "genau ein Call-Record fuer die Owner-Nummer");
    assert.equal(calls[0].to, OWNER_TEST_NUMBER.e164);
  } finally {
    await srv.stop();
  }
});

function pruefeEnglischeAnsage(twiml) {
  assert.match(twiml, new RegExp(`language="${LOCALES.en.sttLocale}"`), `EN-STT-Locale: ${twiml}`);
  assert.ok(twiml.includes(`voice="${ENGLISCHE_AZURE_STIMME}"`), `EN-Voice: ${twiml}`);
}

async function postIncoming(srv, to) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: "CAtest", From: "+4915112345678", To: to }),
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<Dial/);
  const rueckfall = await postElRueckfallFuerEinzigenAnruf(srv);
  const twiml = await rueckfall.text();
  return { twiml, call: (await srv.leseSpeicher()).calls[0] };
}

test("DE-Nummer -> call.language=en + EN-Voice (Azure.en-GB-Sonia/en-GB)", async () => {
  const srv = await starteHermesAufPgliteMitSprachen(geoSeed());
  try {
    const { twiml, call } = await postIncoming(srv, OWNER_TEST_NUMBER.e164);
    assert.equal(call.language, "en", "Inbound startet auf en, Nummernsprache (DE) zaehlt nicht");
    pruefeEnglischeAnsage(twiml);
  } finally {
    await srv.stop();
  }
});

test("FR-Nummer -> call.language=en + EN-Voice (Azure.en-GB-Sonia/en-GB)", async () => {
  const srv = await starteHermesAufPgliteMitSprachen(geoSeed());
  try {
    const { twiml, call } = await postIncoming(srv, FR_NUMBER);
    assert.equal(call.language, "en", "Inbound startet auf en, Nummernsprache (FR) zaehlt nicht");
    pruefeEnglischeAnsage(twiml);
  } finally {
    await srv.stop();
  }
});

test("GB-Nummer mit gespeicherter Sprache de -> call.language=en + EN-Voice (Azure.en-GB-Sonia/en-GB)", async () => {
  const srv = await starteHermesAufPgliteMitSprachen(geoSeed());
  try {
    const { twiml, call } = await postIncoming(srv, EN_NUMBER);
    assert.equal(call.language, "en", `Inbound startet auf en, Nummernsprache (${GB_NUMMER_GESPEICHERTE_SPRACHE}) zaehlt nicht`);
    pruefeEnglischeAnsage(twiml);
  } finally {
    await srv.stop();
  }
});

test("Alte Sprachwerte an Einstellung und Nummer zaehlen nicht (FR-Nummer, Einstellung de -> call.language=en)", async () => {
  const srv = await starteHermesAufPgliteMitSprachen(geoSeed("de"));
  try {
    const { twiml, call } = await postIncoming(srv, FR_NUMBER);
    assert.equal(
      call.language,
      "en",
      "Inbound startet auf en, weder Owner-Override (de) noch FR-Nummer zaehlen",
    );
    assert.match(twiml, new RegExp(`language="${LOCALES.en.sttLocale}"`), "Voice folgt der Eingangssprache en");
  } finally {
    await srv.stop();
  }
});

test("Anti-Spoof: gespoofte To ohne gueltige Signatur -> 403, kein Routing/Call-Record", async () => {
  const srv = await starteHermesAufPglite({ env: { SKIP_TWILIO_SIGNATURE_CHECK: "false" } });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CAtest", From: "+4915112345678", To: UNKNOWN_TO }),
    });
    assert.equal(res.status, 403, "ohne gueltige Signatur kein Zugriff aufs Routing");
    assert.equal(await anrufAnzahl(srv), 0);
    assert.equal(await res.text(), "invalid inbound signature");
  } finally {
    await srv.stop();
  }
});
