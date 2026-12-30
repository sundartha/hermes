import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, legeAnruf, makeTelnyxSigner, neueAnrufNummer, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";

const TENANT_ID = seedCall().tenantId;
const ZEITGRENZE_MS = 120_000;
const KLINGEL_FRIST_MS = 60_000;
const ERSETZE_VON = "setzeVorspannFrist: vorspann.setze,";
const ERSETZE_DURCH = 'setzeVorspannFrist: (a) => (a.frist === "klingel" && a.faelligAt ? Promise.reject(new Error("db weg")) : vorspann.setze(a)),';
const HAKEN = [
  "export async function load(url, kontext, weiter) {",
  "  const ergebnis = await weiter(url, kontext);",
  `  if (url.endsWith('/src/store/vorspann-fristen-sql.js')) ergebnis.source = String(ergebnis.source).replace(${JSON.stringify(ERSETZE_VON)}, ${JSON.stringify(ERSETZE_DURCH)});`,
  "  return ergebnis;",
  "}",
].join("\n");
const SCHREIBFEHLER = [
  "import { register } from 'node:module';",
  `register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(HAKEN)}));`,
].join("\n");

const umgebung = {};

async function starte(zusatz) {
  umgebung.attrappe = await starteAttrappe();
  umgebung.waehlquelle = new EventEmitter();
  const befehle = umgebung.attrappe.waehlbefehle;
  befehle.push = (...neue) => {
    const laenge = Array.prototype.push.apply(befehle, neue);
    umgebung.waehlquelle.emit("aenderung");
    return laenge;
  };
  umgebung.signer = makeTelnyxSigner();
  const env = {
    ...vorspannUmgebung({ attrappe: umgebung.attrappe, signer: umgebung.signer, publicUrl: "https://agent.test", kennung: "6072-klingel" }),
    VORSPANN_KLINGEL_FRIST_MS: String(KLINGEL_FRIST_MS),
    ...zusatz,
  };
  const seed = seedState({ tenants: [{ id: TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }] });
  umgebung.srv = await starteHermesAufTestdatenbank({ env, seed });
}

afterEach(async () => {
  await umgebung.srv.stop();
  await umgebung.attrappe.close();
});

const anrufIn = async (callId) => {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.find((eintrag) => eintrag.id === callId);
};
const waehlbefehle = () => umgebung.attrappe.waehlbefehle;
const pfade = () => umgebung.attrappe.pfade;
const aufgelegt = (callId) => pfade().filter((pfad) => pfad.includes(calleeVon(callId)) && pfad.endsWith("/actions/hangup")).length;

test("6072: scheitert das Schreiben der Klingelfrist, legt Hermes das Bein auf und der Anruf endet als no-answer ohne Annahme", { timeout: ZEITGRENZE_MS }, async (t) => {
  await starte({ NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SCHREIBFEHLER)}` });
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer(20));
  await umgebung.srv.warteBis(t, async () => (await anrufIn(callId)).status !== "active");

  const call = await anrufIn(callId);
  assert.equal(call.status, "failed");
  assert.equal(call.failureReason, "no-answer");
  assert.equal(aufgelegt(callId), 1);
  assert.equal(call.answeredAt ?? null, null);
});

test("6072: gelingt das Schreiben der Klingelfrist, klingelt das Bein weiter und der Anruf bleibt aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
  await starte({});
  const callId = await legeAnruf(umgebung.srv, neueAnrufNummer(21));
  await umgebung.srv.warteBis(t, () => waehlbefehle().includes(`vorspann-${callId}`), [umgebung.waehlquelle]);

  assert.equal((await anrufIn(callId)).status, "active");
  assert.equal(aufgelegt(callId), 0);
});
