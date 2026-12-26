import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import konfiguration from "../../eslint.config.js";
import { OWNER_TEST_FIRST_NAME, nowSeconds, seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, meldePfad, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const ZEITGRENZE_MS = 120_000;
const UHR_START_MS = 1_800_000_000_000;
const UHR_SCHRITT_MS = 1_000;
const VORSPANN_UHR = [
  "const echt = Date.now;",
  `let zeit = ${UHR_START_MS};`,
  "Date.now = () => {",
  "  const zeilen = new Error().stack.split('\\n'); const aufrufer = (/zeitquelle\\.ts/.test(zeilen[2] ?? '') ? zeilen[3] : zeilen[2]) ?? '';",
  "  if (!/vorspann-(ablauf\\.ts|bruecke\\.ts|ohne-zustand\\.ts)/.test(aufrufer)) return echt();",
  `  const jetzt = zeit; zeit += ${UHR_SCHRITT_MS}; return jetzt;`,
  "};",
].join("\n");
const BRUECKE_NACHLAUF_ID = "call_3407_nach_bruecke";
const bestand = konfiguration.find((block) => block.name === "uhr-als-wert").ignores;

for (const datei of ["vorspann-ablauf.ts", "vorspann-bruecke.ts", "vorspann-ohne-zustand.ts", "inbound-bridges.ts"]) {
  test(`uhr-vorspann: ${datei} steht nicht mehr im Uhr-Bestand`, () => {
    assert.ok(!bestand.includes(`src/elevenlabs/${datei}`));
  });
}

const umgebung = {};

beforeEach(async () => {
  umgebung.attrappe = await starteAttrappe();
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "3407-vorspann" }),
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(VORSPANN_UHR)}`,
  };
  const seed = seedState({
    tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }],
    calls: [
      seedCall({
        id: BRUECKE_NACHLAUF_ID,
        provider: "telnyx",
        answeredAt: new Date().toISOString(),
        bridgedAt: new Date().toISOString(),
        callControlId: calleeVon(BRUECKE_NACHLAUF_ID),
        elCallControlId: elVon(BRUECKE_NACHLAUF_ID),
      }),
    ],
  });
  umgebung.srv = await starteHermesAufPglite({ env, seed });
});

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

function sende(callId, typ, payload) {
  const roh = JSON.stringify({ data: { id: `evt-3407-${typ}-${callId}`, event_type: typ, payload } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${umgebung.srv.localUrl}${meldePfad(callId, payload.call_control_id)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": umgebung.signer.sign(zeit, roh) },
    body: roh,
  });
}

const messwert = (callId, messung, bezug) => {
  const ausgabe = umgebung.srv.stdout;
  const treffer = new RegExp(`${messung} ${bezug}=(-?\\d+) call=${callId}`).exec(ausgabe);
  return treffer ? Number(treffer[1]) : null;
};
const gemessen = (t, { callId, messung, bezug }) => umgebung.srv.warteBis(t, () => messwert(callId, messung, bezug) !== null);

test("uhr-vorspann: die Messwerte des Vorspanns rechnen mit der Uhr des Aufrufers, Brücke und Zeitstempel entstehen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer(0));
  await hebeAb(umgebung.srv, umgebung.signer, callId);
  await gemessen(t, { callId, messung: "playback_start", bezug: "ms_seit_abheben" });
  assert.equal(messwert(callId, "playback_start", "ms_seit_abheben"), UHR_SCHRITT_MS);
  await sende(callId, "call.answered", { call_control_id: elVon(callId) });
  await gemessen(t, { callId, messung: "el_angenommen", bezug: "ms_seit_abheben" });
  assert.equal(messwert(callId, "el_angenommen", "ms_seit_abheben"), 3 * UHR_SCHRITT_MS);
  await sende(callId, "call.playback.ended", { call_control_id: calleeVon(callId), status: "completed" });
  await gemessen(t, { callId, messung: "bridge", bezug: "ms_seit_vorspann_ende" });
  assert.equal(messwert(callId, "bridge", "ms_seit_vorspann_ende"), 2 * UHR_SCHRITT_MS);
  const { srv } = umgebung;
  const anrufIn = (stand) => stand.calls.find((eintrag) => eintrag.id === callId);
  const stand = await srv.warteBis(t, async () => {
    const zustand = await srv.leseSpeicher();
    return anrufIn(zustand).bridgedAt && zustand;
  });
  assert.equal(anrufIn(stand).bridgedAt, new Date(UHR_START_MS + 7 * UHR_SCHRITT_MS).toISOString());
});

test("uhr-vorspann: nach der Brücke ohne Prozesszustand legt das EL-Bein auf, der Anruf endet ohne EL-Vermerk", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { srv } = umgebung;
  await sende(BRUECKE_NACHLAUF_ID, "call.hangup", { call_control_id: elVon(BRUECKE_NACHLAUF_ID) });
  const anrufIn = (stand) => stand.calls.find((eintrag) => eintrag.id === BRUECKE_NACHLAUF_ID);
  const stand = await srv.warteBis(t, async () => {
    const zustand = await srv.leseSpeicher();
    return anrufIn(zustand).status === "completed" && zustand;
  });
  assert.ok(!anrufIn(stand).failureReason);
  assert.ok(!anrufIn(stand).elFallbackAt);
});
