import { before, test } from "node:test";
import assert from "node:assert/strict";

import { inboundOwnerGreetingBannerLine } from "../../src/boot.js";
import { callerIsOwnerGranted } from "../../src/anrufe/callee-is-owner.ts";
import { buildInitiationResponse } from "../../src/elevenlabs/registry.ts";
import { hasInboundNotice, EROEFFNUNG_DEFEKT, EROEFFNUNG_VARIANTE, inboundEroeffnungDefekte } from "../../src/i18n/eingang.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import * as ops from "../../src/store/state-ops.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { normNum } from "../../src/begriffe/rufnummern.ts";
import {
  postTelnyxIncoming,
  seedWithTelnyxNumber,
  storeOpsFacade,
} from ".././helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kundenkontextAusZustand } from "../gemeinsam/kundenkontext-aus-zustand.js";
import { oeffneFassadeAufPglite, starteHermesAufPglite } from ".././pg-helpers.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const FREMDER_TENANT = "t_fremd";
const EIGENE_NUMMER = "+491713920012";
const FREMDE_NUMMER = "+491729999001";
const OWNER_NAME = "Jonas Beispiel";
const OWNER_VORNAME = "Jonas";
const SPRACHEN = Object.freeze(["de", "en", "fr"]);
const DE = LOCALES.de;
const EIGENE_NUMMER_ALS_ZAHL = 491713920012;
const KEIN_STRING = 42;
const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

before(async () => {
  await oeffneFassadeAufPglite();
});

const granted = (over = {}) =>
  callerIsOwnerGranted({
    from: EIGENE_NUMMER,
    ownNumber: EIGENE_NUMMER,
    tenantId: TENANT,
    enabled: true,
    allowedTenantIds: [TENANT],
    ...over,
  });

test("IEP-P6-01: Schalter an, Tenant gepinnt, exakter Treffer -> true (strikt Boolean)", () => {
  assert.strictEqual(granted(), true);
});

test("IEP-P6-02: jeder Beinahe-Treffer der Nummer -> false", () => {
  const daneben = [
    "+491713920013",
    "00491713920012",
    "491713920012",
    "01713920012",
    `${EIGENE_NUMMER} `,
    FREMDE_NUMMER,
    "unbekannt",
    "anonymous",
    "",
  ];
  for (const from of daneben) assert.strictEqual(granted({ from }), false, JSON.stringify(from));
});

test("IEP-P6-03: from/ownNumber fehlend oder kein String -> false", () => {
  for (const from of [null, undefined, EIGENE_NUMMER_ALS_ZAHL, {}]) assert.strictEqual(granted({ from }), false);
  for (const ownNumber of [null, undefined, "", EIGENE_NUMMER_ALS_ZAHL])
    assert.strictEqual(granted({ ownNumber }), false);
});

test("IEP-P6-04: bereits normalisierte Eingabe - Leerzeichen/Bindestriche treffen ueber normNum", () => {
  assert.strictEqual(granted({ from: normNum("+49 171 392-0012") }), true);
  assert.strictEqual(granted({ from: "+49 171 392-0012" }), false);
});

test("IEP-P6-05: Schalter aus/fehlend/als String -> false (kein Truthiness-Vergleich)", () => {
  for (const enabled of [false, undefined, null, "true", 1]) assert.strictEqual(granted({ enabled }), false);
});

test("IEP-P6-06: Allowlist leer heisst NIEMAND, nie JEDER", () => {
  for (const allowedTenantIds of [[], undefined, null, "owner", [FREMDER_TENANT]])
    assert.strictEqual(granted({ allowedTenantIds }), false, JSON.stringify(allowedTenantIds));
  assert.strictEqual(granted({ tenantId: FREMDER_TENANT }), false);
  assert.strictEqual(granted({ tenantId: undefined }), false);
});

const inboundInput = (over = {}) => ({
  direction: "inbound",
  from: EIGENE_NUMMER,
  to: "+4930111222333",
  tenantId: TENANT,
  ...over,
});

test("IEP-P6-10 (#8555 K6.1): ein eingehender Anruf des Eigentuemers traegt kein diagnostic", () => {
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = ops.createCall(state, inboundInput({ callerIsOwner: true }));
  assert.strictEqual(call.callerIsOwner, true);
  assert.equal("diagnostic" in call, false);
});

test("IEP-P6-11: Geldpfad-Gegenprobe - das gespeicherte call.from bleibt ROH", () => {
  const roh = "+49 171 392-0012";
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  const call = ops.createCall(state, inboundInput({ from: roh }));
  assert.strictEqual(call.from, roh);
  assert.ok(DE.postCall.subjectInbound(call.from).includes(roh));
});

test("IEP-P6-12: Boot-Banner - aus keine Zeile, an genau eine ohne Tenant-ID", () => {
  assert.equal(
    inboundOwnerGreetingBannerLine({ inboundOwnerGreetingEnabled: false, inboundOwnerGreetingTenantIds: [TENANT] }),
    "",
    "aus -> Banner byte-identisch zum Bestand",
  );
  const zeile = inboundOwnerGreetingBannerLine({
    inboundOwnerGreetingEnabled: true,
    inboundOwnerGreetingTenantIds: [TENANT, FREMDER_TENANT],
  });
  assert.match(zeile, /AKTIV/);
  assert.match(zeile, /2 Tenants/);
  assert.ok(!zeile.includes(TENANT), "Regel 4/PII: nie eine Tenant-ID im Log");
  assert.ok(!zeile.includes(FREMDER_TENANT));
});

const EROEFFNUNG_FREMD = Object.freeze({
  de: "Hallo, hier ist der KI-Assistent von Jonas Beispiel. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?",
  en: "Hello, this is Jonas Beispiel's AI assistant. This call is transcribed and summarised. How can I help?",
  fr: "Bonjour, ici l'assistant IA de Jonas Beispiel. Cet appel est transcrit et résumé. Comment puis-je aider ?",
});

const EROEFFNUNG_OWNER = Object.freeze({
  de: "Hey, hier ist Hermes, dein KI-Assistent. Wie kann ich dir helfen?",
  en: "Hey, it's Hermes, your AI assistant. How can I help you?",
  fr: "Salut, c'est Hermes, ton assistant IA. Comment je peux t'aider ?",
});

test("IEP-P6-20: Wortlaut byte-genau je Sprache, Fremd und Owner, auch mit Rand-Leerzeichen", () => {
  for (const sprache of SPRACHEN) {
    const bundle = LOCALES[sprache];
    assert.equal(bundle.inboundEroeffnung(OWNER_NAME), EROEFFNUNG_FREMD[sprache], sprache);
    assert.equal(bundle.inboundEroeffnung(`  ${OWNER_NAME}  `), EROEFFNUNG_FREMD[sprache], sprache);
    assert.equal(bundle.inboundEroeffnungOwner(OWNER_VORNAME), EROEFFNUNG_OWNER[sprache], sprache);
    assert.equal(bundle.inboundEroeffnungOwner(`  ${OWNER_VORNAME}  `), EROEFFNUNG_OWNER[sprache], sprache);
  }
});

test("IEP-P6-21: Owner und Fremd unterscheiden sich in GENAU dem Kopfsatz", () => {
  for (const sprache of SPRACHEN) {
    const bundle = LOCALES[sprache];
    const fremd = bundle.inboundEroeffnung(OWNER_NAME);
    const owner = bundle.inboundEroeffnungOwner(OWNER_VORNAME);
    assert.ok(fremd.startsWith(bundle.inboundGrussSatz(OWNER_NAME)), sprache);
    assert.ok(owner.startsWith(bundle.inboundGrussSatzOwner(OWNER_VORNAME)), sprache);
    assert.ok(fremd.includes(bundle.inboundHinweisSatz), sprache);
    assert.ok(!owner.includes(bundle.inboundHinweisSatz), sprache);
    assert.equal(hasInboundNotice(fremd), true, sprache);
    assert.equal(hasInboundNotice(owner), false, sprache);
  }
});

test("IEP-P6-22: ohne Vornamen entsteht KEINE Owner-Eroeffnung (fail-closed)", () => {
  for (const sprache of SPRACHEN) {
    const bundle = LOCALES[sprache];
    for (const ohne of ["", "   ", null, undefined, KEIN_STRING, {}]) {
      assert.equal(bundle.inboundEroeffnungOwner(ohne), "", `${sprache} ${JSON.stringify(ohne)}`);
      assert.equal(bundle.inboundGrussSatzOwner(ohne), "", `${sprache} ${JSON.stringify(ohne)}`);
    }
  }
});

test("IEP-P6-23: der GREETING-Pflichtsatz (inboundNotice) ist unberuehrt - eigener Baustein", () => {
  for (const sprache of SPRACHEN) {
    const bundle = LOCALES[sprache];
    assert.notEqual(bundle.inboundHinweisSatz, bundle.inboundNotice, sprache);
    assert.ok(!bundle.inboundEroeffnung(OWNER_NAME).includes(bundle.inboundNotice), sprache);
  }
  assert.ok(!EROEFFNUNG_FREMD.de.includes("Hinweis:"));
  assert.ok(!EROEFFNUNG_FREMD.de.includes("Sie sprechen mit einer KI"));
  assert.ok(!EROEFFNUNG_OWNER.de.includes("Hinweis:"));
});

const defekte = (text, over = {}) =>
  inboundEroeffnungDefekte({ text, bundle: DE, ownerName: OWNER_NAME, firstName: OWNER_VORNAME, ...over });

test("IEP-P6-30: Riegel gruen fuer BEIDE Sollformen, alle drei Sprachen, mit und ohne Namen", () => {
  for (const sprache of SPRACHEN) {
    const bundle = LOCALES[sprache];
    for (const ownerName of [OWNER_NAME, ""]) {
      assert.deepEqual(
        inboundEroeffnungDefekte({
          text: bundle.inboundEroeffnung(ownerName),
          bundle,
          ownerName,
          variante: EROEFFNUNG_VARIANTE.FREMD,
        }),
        [],
        `${sprache} fremd ${JSON.stringify(ownerName)}`,
      );
    }
    assert.deepEqual(
      inboundEroeffnungDefekte({
        text: bundle.inboundEroeffnungOwner(OWNER_VORNAME),
        bundle,
        firstName: OWNER_VORNAME,
        variante: EROEFFNUNG_VARIANTE.OWNER,
      }),
      [],
      `${sprache} owner`,
    );
  }
});

test("IEP-P6-31: Riegel ROT - jeder fehlende Pflicht-Baustein der Owner-Fassung", () => {
  const owner = { variante: EROEFFNUNG_VARIANTE.OWNER };
  const kopf = DE.inboundGrussSatzOwner(OWNER_VORNAME);

  assert.deepEqual(defekte(`${kopf} Wie kann ich dir helfen?`, owner), []);
  assert.deepEqual(defekte(`Hallo Jonas. Wie kann ich dir helfen?`, owner), [EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT]);
  assert.deepEqual(defekte(`${DE.inboundEroeffnungOwner(OWNER_VORNAME)} {{x}}`, owner), [
    EROEFFNUNG_DEFEKT.PLATZHALTER,
  ]);
});

test("IEP-P6-32: Riegel ROT - Variante und Text passen nicht zueinander", () => {
  assert.deepEqual(defekte(DE.inboundEroeffnung(OWNER_NAME), { variante: EROEFFNUNG_VARIANTE.OWNER }), [
    EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT,
  ]);
  assert.deepEqual(defekte(DE.inboundEroeffnungOwner(OWNER_VORNAME), { variante: EROEFFNUNG_VARIANTE.FREMD }), [
    EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT,
    EROEFFNUNG_DEFEKT.HINWEIS_WORTLAUT_FEHLT,
    EROEFFNUNG_DEFEKT.HINWEIS_MERKMALE_FEHLEN,
  ]);
});

test("IEP-P6-33: Riegel ROT - unbekannte Variante und leerer Sollkopf sind selbst Defekte", () => {
  for (const variante of [undefined, null, "owner ", "OWNER", "fremd ", 1])
    assert.ok(
      defekte(DE.inboundEroeffnungOwner(OWNER_VORNAME), { variante }).includes(EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT),
      JSON.stringify(variante),
    );
  assert.ok(
    defekte(`Hallo , hier ist dein KI-Assistent. ${DE.inboundHinweisSatz} Wie kann ich helfen?`, {
      variante: EROEFFNUNG_VARIANTE.OWNER,
      firstName: "",
    }).includes(EROEFFNUNG_DEFEKT.NAMENSSATZ_FEHLT),
  );
});

test("IEP-P6-34: Positiv-Kontrolle - Hinweis-Wortlaut und Hinweis-Merkmale sind unabhaengig", () => {
  const halb = { ...DE, inboundHinweisSatz: "Das Gespräch wird transkribiert." };
  const text = `${halb.inboundGrussSatz(OWNER_NAME)} ${halb.inboundHinweisSatz} Wie kann ich helfen?`;
  assert.deepEqual(
    inboundEroeffnungDefekte({ text, bundle: halb, ownerName: OWNER_NAME, variante: EROEFFNUNG_VARIANTE.FREMD }),
    [],
    "(b) besteht: der Satz steht woertlich so im Bundle",
  );
  const ohneMerkmal = { ...DE, inboundHinweisSatz: "Hier spricht eine Maschine." };
  const textOhne = `${ohneMerkmal.inboundGrussSatz(OWNER_NAME)} ${ohneMerkmal.inboundHinweisSatz} Wie kann ich helfen?`;
  assert.deepEqual(
    inboundEroeffnungDefekte({
      text: textOhne,
      bundle: ohneMerkmal,
      ownerName: OWNER_NAME,
      variante: EROEFFNUNG_VARIANTE.FREMD,
    }),
    [EROEFFNUNG_DEFEKT.HINWEIS_MERKMALE_FEHLEN],
    "(c) faellt allein - die zwei Pruefungen haengen nicht aneinander",
  );
});

const INIT_CONFIG = Object.freeze({ telnyx: { telnyxElevenLabs: { voiceId: "" } } });
const INIT_TO = "+4930111222333";

function initHarness() {
  const state = { ...ops.makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  state.tenants[0].ownerName = OWNER_NAME;
  state.numbers.push({
    id: "num_iep_p6",
    e164: INIT_TO,
    tenantId: TENANT,
    provider: "telnyx",
    status: "active",
    providerNumberId: null,
  });
  const store = {
    ...storeOpsFacade(state),
    numberRecordByE164: async (e164) => state.numbers.find((nummer) => nummer.e164 === e164 && nummer.status === "active") ?? null,
    tenantContext: (id) => kundenkontextAusZustand(state, id),
  };
  const call = ops.createCall(state, inboundInput({ to: INIT_TO, language: "de" }));
  return { store, call };
}

const antwortFuer = async (callerIsOwner) => {
  const { store, call } = initHarness();
  call.callerIsOwner = callerIsOwner;
  return buildInitiationResponse({ kunde: await store.tenantContext(call.tenantId), config: INIT_CONFIG, call, jetzt: () => new Date() });
};

const eroeffnungDer = (antwort) => antwort.conversation_config_override.agent.first_message;

test("IEP-P6-60: callerIsOwner=true -> Owner-Eroeffnung; false -> Fremd-Eroeffnung", async () => {
  assert.equal(eroeffnungDer(await antwortFuer(true)), EROEFFNUNG_OWNER.de);
  assert.equal(eroeffnungDer(await antwortFuer(false)), EROEFFNUNG_FREMD.de);
});

test("IEP-P6-61: strikt === true - fehlendes Feld und Rohwerte heissen FREMD", async () => {
  const { store, call } = initHarness();
  assert.ok(!("callerIsOwner" in call) || call.callerIsOwner === false, "Vorbedingung");
  for (const wert of [undefined, "true", 1, {}]) {
    call.callerIsOwner = wert;
    const antwort = await buildInitiationResponse({ kunde: await store.tenantContext(call.tenantId), config: INIT_CONFIG, call, jetzt: () => new Date() });
    assert.equal(eroeffnungDer(antwort), EROEFFNUNG_FREMD.de, JSON.stringify(wert));
  }
});

test("IEP-P6-62: callerIsOwner=true, aber kein Vorname -> die freigegebene Fremd-Eroeffnung", async () => {
  const { call } = initHarness();
  const kunde = { ownerName: OWNER_NAME, firstName: "", settings: {}, timezone: null };
  call.callerIsOwner = true;
  const antwort = await buildInitiationResponse({ kunde, config: INIT_CONFIG, call, jetzt: () => new Date() });
  assert.equal(eroeffnungDer(antwort), EROEFFNUNG_FREMD.de);
});

test("Eigene Nummer, aber kein Vorname hinterlegt: Der Agent behandelt den Anrufer auch in situation als Fremden, passend zur Eroeffnung", async () => {
  const { call } = initHarness();
  const kunde = { ownerName: OWNER_NAME, firstName: "", settings: {}, timezone: null };
  call.callerIsOwner = true;
  const antwort = buildInitiationResponse({ kunde, config: INIT_CONFIG, call, jetzt: () => new Date() });
  assert.equal(antwort.dynamic_variables.situation, "Someone is calling Jonas Beispiel and you answered.");
});

test("IEP-P6-63: Nur-Ton-Invariante - die Erkennung aendert nur die Eroeffnung und die Beschreibung der Lage, keinen Datenkanal", async () => {
  const owner = await antwortFuer(true);
  const fremd = await antwortFuer(false);

  assert.deepEqual(Object.keys(owner).sort(), Object.keys(fremd).sort());
  assert.deepEqual(Object.keys(owner.dynamic_variables).sort(), Object.keys(fremd.dynamic_variables).sort());

  const verschieden = Object.keys(owner.dynamic_variables).filter(
    (name) => owner.dynamic_variables[name] !== fremd.dynamic_variables[name],
  );
  assert.deepEqual(verschieden.sort(), ["inbound_situation", "open_points", "situation"], "nur die Beschreibung der Lage wechselt");
  assert.deepEqual(owner.conversation_config_override.agent.language, fremd.conversation_config_override.agent.language);
  assert.notEqual(eroeffnungDer(owner), eroeffnungDer(fremd));

  for (const antwort of [owner, fremd]) {
    assert.equal(antwort.dynamic_variables.tenant_token, fremd.dynamic_variables.tenant_token);
    assert.equal(antwort.dynamic_variables.consult_available, fremd.dynamic_variables.consult_available);
    assert.equal(antwort.dynamic_variables.lookup_available, fremd.dynamic_variables.lookup_available);
  }
});

test("IEP-P6-64: der Owner-Prompt-Baustein traegt den Pflicht-Rueckfall FERTIG und keine Rufnummer", () => {
  const block = LOCALES.en.prompt.inboundSituationOwner({
    owner: OWNER_NAME,
    fremdEroeffnung: EROEFFNUNG_FREMD.de,
  });
  assert.ok(block.includes(EROEFFNUNG_FREMD.de), "der fertige Fremd-Wortlaut steht im Block");
  assert.ok(block.includes(OWNER_NAME));
  assert.ok(!block.includes("{{"), "kein unaufgeloester Platzhalter");
  assert.ok(!/[0-9]/.test(block), "Datenminimierung: keine Ziffer, also auch keine Rufnummer");
});

const SPAWN_ENV_AN = Object.freeze({
  INBOUND_OWNER_GREETING_ENABLED: "true",
  INBOUND_OWNER_GREETING_TENANT_IDS: TENANT,
});

function spawnSeed() {
  const seed = seedWithTelnyxNumber();
  seed.tenants[0].ownerName = OWNER_NAME;
  seed.tenants[0].firstName = OWNER_VORNAME;
  seed.tenants[0].privateNumber = EIGENE_NUMMER;
  return seed;
}

async function eingehenderAnruf(t, srv, { from, callSid }) {
  const res = await postTelnyxIncoming(srv, { from, callSid });
  assert.equal(res.status, HTTP_OK, `/voice/incoming -> ${res.status}`);
  return srv.warteBis(t, async () => (await srv.leseSpeicher()).calls.find((call) => call.twilioSid === callSid));
}

async function anrufEndet(srv, callSid) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: callSid, CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK, `/voice/status -> ${antwort.status}`);
}

test("IEP-P6-70: Schalter an + Tenant gepinnt - nur die exakte eigene Nummer setzt callerIsOwner", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: SPAWN_ENV_AN, seed: spawnSeed() });
  try {
    const faelle = [
      ["CAowner1", EIGENE_NUMMER, true],
      ["CAowner2", "+49 171 392-0012", true],
      ["CAfremd1", "+491713920013", false],
      ["CAfremd2", "anonymous", false],
      ["CAfremd3", "", false],
    ];
    for (const [callSid, from, erwartet] of faelle) {
      const call = await eingehenderAnruf(t, srv, { from, callSid });
      assert.strictEqual(call.callerIsOwner, erwartet, `${callSid} from=${JSON.stringify(from)}`);
      assert.strictEqual(call.calleeIsOwner, false, "ein eingehender Anruf traegt den OUTBOUND-Waechter nie");
      assert.equal(call.from, from || "unbekannt", callSid);
      await anrufEndet(srv, callSid);
    }
  } finally {
    await srv.stop();
  }
});

test("IEP-P6-71: Schalter aus bzw. Tenant nicht gepinnt -> callerIsOwner bleibt false", { timeout: ZEITGRENZE_MS }, async (t) => {
  const faelle = [
    ["aus", { INBOUND_OWNER_GREETING_ENABLED: "false", INBOUND_OWNER_GREETING_TENANT_IDS: TENANT }],
    ["nicht gepinnt", { INBOUND_OWNER_GREETING_ENABLED: "true", INBOUND_OWNER_GREETING_TENANT_IDS: FREMDER_TENANT }],
    ["Liste leer", { INBOUND_OWNER_GREETING_ENABLED: "true", INBOUND_OWNER_GREETING_TENANT_IDS: "" }],
  ];
  for (const [name, env] of faelle) {
    const srv = await starteHermesAufPglite({ env, seed: spawnSeed() });
    try {
      const call = await eingehenderAnruf(t, srv, { from: EIGENE_NUMMER, callSid: "CArueckweg" });
      assert.strictEqual(call.callerIsOwner, false, name);
    } finally {
      await srv.stop();
    }
  }
});

const EINGEHEND_LAGE_FREMD = [
  "THIS CALL IS AN EXCEPTION - IT IS AN INCOMING CALL:",
  "Someone called Jonas Beispiel's number, and you answered the call for Jonas Beispiel. You are not the caller, and you are not calling anyone on Jonas Beispiel's behalf.",
  "Your greeting and the notice that an AI assistant is answering have already been said to the caller, word for word, before you took over. Do NOT repeat them. Pick up directly from their reply.",
  "Your task on this call: find out what the caller wants and take it down as a message for Jonas Beispiel. If they ask for an appointment, ask which day and time they would like and take both down as part of the message - you cannot see Jonas Beispiel's calendar, and you do not confirm or promise any appointment.",
  "The section SITUATION AND TASK, and everything else in these instructions about your task, your reason for calling or the opening line of an outgoing call, does not apply to this call. Everything else still applies: how you speak, what to do when something is unclear, your boundaries, and ending the call with end_call.",
].join("\n");

const EINGEHEND_LAGE_OWNER = [
  "THIS CALL IS AN EXCEPTION - IT IS AN INCOMING CALL FROM YOUR OWN PRINCIPAL'S OWN NUMBER:",
  "Someone called Jonas Beispiel's number from Jonas Beispiel's own number, and you answered it. You are expected to be speaking with Jonas Beispiel themselves, not with a third party. You are not the caller, and you are not calling anyone on Jonas Beispiel's behalf.",
  "Your greeting, including the notice that an AI assistant is speaking and that this call is transcribed and summarised, has already been said word for word before you took over. Do NOT repeat it. Pick up directly from their reply.",
  "Speak to them directly, by their first name, in the informal register their language offers. Never speak about your principal in the third person - they are the person on the line. There is nobody else to consult and no message to pass on: if something is unclear, ask them directly.",
  "Your task on this call: find out what they need and take it down - it is summarised for them afterwards. You cannot see Jonas Beispiel's calendar, and you do not confirm or promise any appointment.",
  "The section SITUATION AND TASK, and everything else in these instructions about your task, your reason for calling or the opening line of an outgoing call, does not apply to this call. Everything else still applies: how you speak, what to do when something is unclear, your boundaries, and ending the call with end_call.",
  "IF THE PERSON ON THE LINE IS NOT Jonas Beispiel: say this immediately, word for word, before anything else - \"Hallo, hier ist der KI-Assistent von Jonas Beispiel. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?\" - and from then on run the call exactly as a normal incoming call for Jonas Beispiel: third person, message-taking, no informal address. This applies whenever they say they are someone else, or it becomes clear they are, even mid-call. Never leave a person who is not Jonas Beispiel unaware that they are talking to an AI.",
].join("\n");

test("IEP-P6-65: inbound_situation geht fuer Fremde und fuer den Inhaber wortgleich an ElevenLabs", async () => {
  assert.equal((await antwortFuer(false)).dynamic_variables.inbound_situation, EINGEHEND_LAGE_FREMD);
  assert.equal((await antwortFuer(true)).dynamic_variables.inbound_situation, EINGEHEND_LAGE_OWNER);
});
