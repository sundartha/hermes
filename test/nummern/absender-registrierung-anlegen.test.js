import { test } from "node:test";
import assert from "node:assert/strict";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { fakeProvisioner } from "../helpers.js";
import { nummerZumKaufen } from "./kauf-hilfen.js";
import { SIP_PASSWORT_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { fehlendeZugangsdaten, makeElSipRegistrar } from "../../src/nummern/eingang.ts";

const EL_ACCOUNT = Object.freeze({ apiKey: "xi_test_key", apiBase: "https://api.elevenlabs.io", agentId: "agent_x" });
const SIP_USER = "sip_user_test";
const EL_MIT_TRUNK_ZUGANG = Object.freeze({ ...EL_ACCOUNT, trunkBenutzer: SIP_USER, trunkPasswort: SIP_PASSWORT_BEISPIEL });
const ARGS = { countryCode: "US", connectionId: "conn_1" };
const GEKAUFTE_E164 = "+12025550101";
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const TEST_DID = "+18643028341";

function fetchAttrappe({ listResponse = [], createStatus = HTTP_OK, createBody = { phone_number_id: "phnum_new" } } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });
    if (method === "POST")
      return { ok: createStatus < HTTP_SERVER_ERROR, status: createStatus, json: async () => createBody };
    return { ok: true, status: HTTP_OK, json: async () => listResponse };
  };
  return { fetchImpl, calls };
}

function captureLogger() {
  const logs = [];
  const warns = [];
  return {
    logger: { log: (...args) => logs.push(args.join(" ")), warn: (...args) => warns.push(args.join(" ")) },
    logs,
    warns,
  };
}

test("C1: Eine neue Nummer wird bei ElevenLabs mit dem Ausgang über unsere Telnyx-Verbindung angelegt", async () => {
  const { fetchImpl, calls } = fetchAttrappe({ listResponse: [] });
  const registrar = makeElSipRegistrar({ el: EL_MIT_TRUNK_ZUGANG, fetchImpl });
  const ergebnis = await registrar.ensureRegistration({ e164: TEST_DID, numberId: "num_test1" });
  assert.deepEqual(ergebnis, { phoneNumberId: "phnum_new", angelegt: true });
  const posts = calls.filter((eintrag) => eintrag.method === "POST");
  assert.deepEqual(posts.map((eintrag) => eintrag.body), [
    {
      phone_number: "+18643028341",
      label: "hermes-num_test1",
      provider: "sip_trunk",
      agent_id: "agent_x",
      outbound_trunk_config: {
        address: "sip.telnyx.com",
        transport: "tcp",
        media_encryption: "disabled",
        enabled_codecs: ["PCMU/8000"],
        credentials: { username: "sip_user_test", password: SIP_PASSWORT_BEISPIEL },
      },
    },
  ]);
});

test("C2: Idempotenz 1 (Zustand) - Feld bereits gesetzt -> 0 Anbieter-Aufrufe", async () => {
  const { db, kaufen, nummer } = await nummerZumKaufen();
  await db.query("UPDATE number SET provider_agent_phone_number_id = 'phnum_bereits_da'");
  const { fetchImpl, calls } = fetchAttrappe();
  const sipRegistrar = makeElSipRegistrar({ el: EL_ACCOUNT, fetchImpl });
  const { logger } = captureLogger();
  const prov = fakeProvisioner();
  const { number: result } = await kaufen({ provisioner: prov, sipRegistrar, logger, opts: ARGS });
  assert.equal(result.status, NUMBER_STATUS.ACTIVE);
  assert.equal(calls.length, 0, "kein einziger Anbieter-Aufruf, auch kein GET");
  assert.equal((await nummer()).providerAgentPhoneNumberId, "phnum_bereits_da", "Kennung unveraendert");
});

test("C3: Idempotenz 2 (Wiederanlauf) - Anbieterliste enthaelt die e164 -> 0 POSTs, Kennung uebernommen", async () => {
  const { fetchImpl, calls } = fetchAttrappe({
    listResponse: [{ phone_number: TEST_DID, phone_number_id: "phnum_bestand" }],
  });
  const registrar = makeElSipRegistrar({ el: EL_ACCOUNT, fetchImpl });
  const ergebnis = await registrar.ensureRegistration({ e164: TEST_DID, numberId: "num_test3" });
  assert.deepEqual(ergebnis, { phoneNumberId: "phnum_bestand", angelegt: false });
  assert.equal(calls.filter((eintrag) => eintrag.method === "POST").length, 0, "kein POST");
});

test("C4: Anbieter-500 beim Anlegen -> Nummer bleibt active, Feld bleibt unangelegt, EINE Warn-Zeile", async () => {
  const { kaufen, nummer } = await nummerZumKaufen();
  const { fetchImpl } = fetchAttrappe({ listResponse: [], createStatus: HTTP_SERVER_ERROR, createBody: {} });
  const sipRegistrar = makeElSipRegistrar({ el: EL_ACCOUNT, fetchImpl });
  const { logger, warns } = captureLogger();
  const prov = fakeProvisioner();
  const { number: result } = await kaufen({ provisioner: prov, sipRegistrar, logger, opts: ARGS });
  assert.equal(result.status, NUMBER_STATUS.ACTIVE, "die DID bleibt nutzbar");
  assert.equal((await nummer()).providerAgentPhoneNumberId, null);
  assert.equal(warns.length, 1, "genau eine Warn-Zeile");
  assert.match(warns[0], /FEHLGESCHLAGEN/);
  assert.ok(!prov.log.some((zeile) => zeile.startsWith("release")), "kein Provider-Release");
});

test("C5: sipRegistrar nicht injiziert -> byte-identisch zum Bestand (0 Aufrufe, Feld nicht angelegt)", async () => {
  const { kaufen, nummer } = await nummerZumKaufen();
  const prov = fakeProvisioner();
  const { number: result } = await kaufen({ provisioner: prov, opts: ARGS });
  assert.equal(result.status, NUMBER_STATUS.ACTIVE);
  assert.equal(result.e164, GEKAUFTE_E164);
  assert.equal((await nummer()).providerAgentPhoneNumberId, null);
});

test("C6: Lehnt ElevenLabs die Nummer ab, bleibt sie aktiv, und SIP-Benutzer und SIP-Passwort stehen nicht im Protokoll", async () => {
  const { kaufen } = await nummerZumKaufen();
  const { fetchImpl, calls } = fetchAttrappe({ listResponse: [], createStatus: HTTP_SERVER_ERROR, createBody: {} });
  const sipRegistrar = makeElSipRegistrar({ el: EL_MIT_TRUNK_ZUGANG, fetchImpl });
  const { logger, logs, warns } = captureLogger();
  const { number: result } = await kaufen({ provisioner: fakeProvisioner(), sipRegistrar, logger, opts: ARGS });
  const abgelehnt = calls.filter((eintrag) => eintrag.method === "POST");
  assert.deepEqual(
    abgelehnt.map((eintrag) => eintrag.body.outbound_trunk_config?.credentials),
    [{ username: SIP_USER, password: SIP_PASSWORT_BEISPIEL }],
    "Gegenprobe: Die abgelehnte Anfrage enthielt Benutzer und Passwort",
  );
  assert.equal(result.status, NUMBER_STATUS.ACTIVE);
  const protokoll = [...logs, ...warns].join("\n");
  assert.match(protokoll, /FEHLGESCHLAGEN/);
  assert.ok(!protokoll.includes(SIP_PASSWORT_BEISPIEL), `Passwort im Protokoll:\n${protokoll}`);
  assert.ok(!protokoll.includes(SIP_USER), `Benutzer im Protokoll:\n${protokoll}`);
});

test("C9 (Positiv-Kontrolle): Schluessel und Agent von ElevenLabs gesetzt -> genau 1 POST wie zuvor", async () => {
  const { fetchImpl, calls } = fetchAttrappe({ listResponse: [] });
  const registrar = makeElSipRegistrar({ el: EL_ACCOUNT, fetchImpl });
  const ergebnis = await registrar.ensureRegistration({ e164: TEST_DID, numberId: "num_test9" });
  assert.deepEqual(ergebnis, { phoneNumberId: "phnum_new", angelegt: true });
  assert.equal(calls.filter((eintrag) => eintrag.method === "POST").length, 1);
});

test("C10: ohne SIP-Zugang wird die DID angelegt, mit genau diesem Koerper und ohne Ausgangs-Trunk", async () => {
  const { fetchImpl, calls } = fetchAttrappe({ listResponse: [] });
  const registrar = makeElSipRegistrar({ el: EL_ACCOUNT, fetchImpl });
  const ergebnis = await registrar.ensureRegistration({ e164: TEST_DID, numberId: "num_test10" });
  assert.deepEqual(ergebnis, { phoneNumberId: "phnum_new", angelegt: true });
  const posts = calls.filter((eintrag) => eintrag.method === "POST");
  assert.deepEqual(posts.map((eintrag) => eintrag.body), [
    { phone_number: TEST_DID, label: "hermes-num_test10", provider: "sip_trunk", agent_id: "agent_x" },
  ]);
});

test("C11: Zugangsdaten verlangen nur Schluessel und Agent von ElevenLabs", () => {
  assert.equal(fehlendeZugangsdaten({ el: EL_ACCOUNT }), null);
  assert.equal(fehlendeZugangsdaten({ el: { ...EL_ACCOUNT, apiKey: "" } }), "ELEVENLABS_API_KEY fehlt");
  assert.equal(fehlendeZugangsdaten({ el: { ...EL_ACCOUNT, agentId: "" } }), "ELEVENLABS_AGENT_ID fehlt");
});
