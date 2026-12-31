import { test } from "node:test";
import assert from "node:assert/strict";
import {
  seedState,
  mcpPost,
  toolCall,
  readToolResult,
  makeTelnyxSigner,
  nowSeconds,
} from "../helpers.js";
import { starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const DEPLOY_TOKEN = "v6-anrufpause-deploy-token-mindestens-32";
const TELNYX_NR = "+13125550100";
const ZIEL = "+4917312345678";
const EL_BEIN_ENDUNG = "-el";
const RUFNUMMER_ABGLEICH_PFAD = "/v1/convai/phone-numbers";
const LAUFEND_PFAD = "/intern/anrufe-laufend";
const ZWEI_MINUTEN_MS = 120_000;
const PAUSENTEXT =
  "Outbound calls are temporarily paused by the Hermes operator. No call was placed. Please try again later.";
const AUFTRAG = { to: ZIEL, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") };

const telnyxEnv = (attrappe) => ({
  ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "pause" }),
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN,
});

const TELNYX_OWNER = { e164: TELNYX_NR, provider: "telnyx", providerAgentPhoneNumberId: "phnum_v6_pause" };

async function starteTelnyxAttrappe() {
  const attrappe = await starteAttrappe();
  const starts = () => attrappe.waehlbefehle.filter((befehl) => !befehl.endsWith(EL_BEIN_ENDUNG)).length;
  return { ...attrappe, starts, schliesse: attrappe.close };
}

function pauseAnfrage(srv, anfrage = {}) {
  return abrufMitFrist(`${srv.localUrl}/intern/anrufpause`, {
    ...anfrage,
    headers: { Authorization: `Bearer ${DEPLOY_TOKEN}`, "Content-Type": "application/json" },
  });
}

async function pauseLesen(srv) {
  const res = await pauseAnfrage(srv);
  assert.equal(res.status, HTTP_OK);
  return (await res.json()).an;
}

async function pauseSetzen(srv, an) {
  const res = await pauseAnfrage(srv, { method: "POST", body: JSON.stringify({ an }) });
  assert.equal(res.status, HTTP_OK);
  assert.deepEqual(await res.json(), { an });
}

async function placeCallUeberMcp(srv) {
  const res = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", { ...AUFTRAG, language: "de" }));
  return readToolResult(res);
}

async function mitTelnyx(lauf) {
  const attrappe = await starteTelnyxAttrappe();
  const servers = [];
  const starte = async (optionen = {}) => {
    const srv = await starteHermesAufTestdatenbank({ env: telnyxEnv(attrappe), ownerNumber: TELNYX_OWNER, ...optionen });
    servers.push(srv);
    return srv;
  };
  try {
    await lauf({ attrappe, starte });
  } finally {
    for (const srv of servers) await srv.stop();
    await attrappe.schliesse();
  }
}

test("Die Anrufpause sperrt Anrufe über MCP und REST vor dem Anbieter, danach geht genau der nächste Anruf durch", { timeout: ZEITGRENZE_MS }, async () => {
  await mitTelnyx(async ({ attrappe, starte }) => {
    const srv = await starte();
    assert.equal(await pauseLesen(srv), false, "Standard ist aus");
    await pauseSetzen(srv, true);
    assert.equal(await pauseLesen(srv), true);

    const ueberMcp = await placeCallUeberMcp(srv);
    assert.equal(ueberMcp.isError, true);
    assert.equal(ueberMcp.content[0].text, PAUSENTEXT, "der Pausentext an die KI ist auch bei deutschem Auftrag englisch");
    const ueberRest = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(AUFTRAG),
    });
    assert.equal(ueberRest.status, HTTP_FORBIDDEN);
    assert.deepEqual(await ueberRest.json(), { error: "frozen", reason: "frozen" });
    assert.equal(attrappe.starts(), 0, "kein Anrufstart beim Anbieter");
    assert.equal((await srv.leseSpeicher()).calls.length, 0, "kein Anruf angelegt");

    await pauseSetzen(srv, false);
    const erlaubt = await placeCallUeberMcp(srv);
    assert.notEqual(erlaubt.isError, true, JSON.stringify(erlaubt));
    assert.equal(attrappe.starts(), 1, "genau ein Anrufstart beim Anbieter");
    assert.equal((await srv.leseSpeicher()).calls.length, 1);
    assert.equal(srv.stdout.includes(ZIEL.slice(1)), false, "die volle Nummer steht nicht im Protokoll");
  });
});

function auflegenMelden(srv, signer, callId) {
  const zeitstempel = String(nowSeconds());
  const rumpf = new URLSearchParams({ CallSid: "tnx_v6_laufend", CallStatus: "completed" }).toString();
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: rumpf,
    headers: {
      "telnyx-timestamp": zeitstempel,
      "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf),
      "Content-Type": "application/x-www-form-urlencoded",
    },
  });
}

test("Die Anrufpause lässt einen laufenden Anruf unberührt, und sein Auflegen wird verarbeitet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const laufender = {
    id: "call_v6_laufend",
    tenantId: BOOTSTRAP_TENANT_ID,
    direction: "outbound",
    provider: "telnyx",
    twilioSid: "tnx_v6_laufend",
    from: TELNYX_NR,
    to: ZIEL,
    status: "active",
    startedAt: new Date(Date.now() - ZWEI_MINUTEN_MS).toISOString(),
  };
  const signer = makeTelnyxSigner();
  await mitTelnyx(async ({ attrappe, starte }) => {
    const srv = await starte({
      seed: seedState({ calls: [laufender] }),
      env: {
        ...telnyxEnv(attrappe),
        SKIP_TWILIO_SIGNATURE_CHECK: "false",
        TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
      },
    });
    const laufend = () =>
      abrufMitFrist(`${srv.localUrl}${LAUFEND_PFAD}`, { headers: { Authorization: `Bearer ${DEPLOY_TOKEN}` } }).then(
        (antwort) => antwort.json(),
      );
    assert.deepEqual(await laufend(), { laufend: 1 });
    const umschaltAnfragen = () => attrappe.anfragen.filter((anfrage) => !(anfrage.methode === "GET" && anfrage.pfad.startsWith(RUFNUMMER_ABGLEICH_PFAD))).length;
    const anfragenVorher = umschaltAnfragen();
    await pauseSetzen(srv, true);
    assert.deepEqual(await laufend(), { laufend: 1 });
    const call = (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === laufender.id);
    assert.equal(call.status, "active");
    assert.equal(umschaltAnfragen(), anfragenVorher, "kein Anbieteraufruf beim Umschalten");
    const res = await auflegenMelden(srv, signer, laufender.id);
    assert.equal(res.status, HTTP_OK);
    const nachher = await srv.warteBis(t, async () => {
      const zustand = await srv.leseSpeicher();
      return zustand.calls.some((anruf) => anruf.id === laufender.id && anruf.status === "completed") && zustand;
    });
    assert.ok(nachher.calls.find((anruf) => anruf.id === laufender.id).endedAt, "Ende vermerkt");
    assert.deepEqual(await laufend(), { laufend: 0 });
    assert.equal(await pauseLesen(srv), true, "die Pause bleibt nach dem Auflegen an");
  });
});
