import { test } from "node:test";
import assert from "node:assert/strict";
import { elevenlabsConvai, elevenlabsNummernKonto } from "../../src/elevenlabs/registry.ts";
import {
  handleProvisionJob,
  makeMemoryQueue,
  makeProvisioningOrchestrator,
  makeTrunkSweep,
  inboundTrunkKoerper,
  inboundTrunkSchreibenErlaubt,
  inboundTrunkSchreiberWennErlaubt,
  makeElSipRegistrar,
  makeInboundTrunkSchreiber,
} from "../../src/nummern/eingang.ts";
import {
  INIT_WEBHOOK_TOKEN_MIN_LENGTH,
  SIP_PASSWORD_MIN_LENGTH,
  zugangsFingerabdruck,
} from "../../src/begriffe/inbound-path-decision.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { fakeProvisioner } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { speicherMitNummern } from "../pg-helpers.js";
import { nummerZumKaufen } from "./kauf-hilfen.js";
import { pruefeNaht } from "../gemeinsam/naht-frist.mjs";

const EL_ABRUF_FRIST_MS = 120000;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const EINMAL = 1;
const AGENT = "agent_iex_a10";
const FREMDER_AGENT = "agent_fremd_a10";
const SIP_USER = "iex-a10-sip-benutzer";
const SIP_USER_ALT = "iex-a10-alter-benutzer";
const SIP_PASSWORT = "geheim-iex-a10-passwort-".padEnd(SIP_PASSWORD_MIN_LENGTH, "x");
const INIT_TOKEN = "t".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH);
const TENANT = "t_iex_a10";
const GEKAUFTE_E164 = "+12025550101";
const FREMDE_DID = "+493000009999";
const FRUEHER_ISO = "2026-09-01T08:00:00.000Z";
const T0_ISO = "2026-09-15T08:00:00.000Z";
const EL_BASE = "https://el-attrappe.test";
const EINZEL_PFAD = "/v1/convai/phone-numbers/";
const ANGELEGTE_ID = "phnum_a10_neu";
const TRUNK_ADRESSE = "sip.telnyx.com";
const ONBOARDING_ARGS = Object.freeze({ countryCode: "US", connectionId: "conn_a10" });
const ISO_MUSTER = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const EL_OUTBOUND = Object.freeze({
  apiKey: "xi_a10_key",
  apiBase: EL_BASE,
  agentId: AGENT,
});
const EL_INBOUND = Object.freeze({
  enabled: true,
  sipUser: SIP_USER,
  sipPassword: SIP_PASSWORT,
  initWebhookToken: INIT_TOKEN,
});
const TELEPHONY = Object.freeze({ telnyxSipTrunkUsername: "trunk_user", telnyxSipTrunkPassword: "trunk_pw" });

function schreibConfig({ inbound = {}, outbound = {}, provisioningEnabled = true } = {}) {
  return {
    provisioning: { provisioningEnabled },
    voice: {
      elevenLabsOutbound: { ...EL_OUTBOUND, ...outbound },
      elevenLabsInbound: { ...EL_INBOUND, ...inbound },
    },
    telephony: TELEPHONY,
  };
}

function antwort(status, koerper) {
  return { ok: status < HTTP_BAD_REQUEST, status, json: async () => koerper };
}

function registrierung(e164, aenderung = {}) {
  return {
    phone_number: e164,
    assigned_agent: { agent_id: AGENT },
    outbound_trunk: { address: TRUNK_ADRESSE },
    inbound_trunk: { has_auth_credentials: true, username: SIP_USER, allowed_numbers: [e164] },
    ...aenderung,
  };
}

function mitTrunk(e164, trunkAenderung) {
  const basis = registrierung(e164);
  return { ...basis, inbound_trunk: { ...basis.inbound_trunk, ...trunkAenderung } };
}

function fakeEl({ registrierungen = {}, getStatus = {}, patchStatus = HTTP_OK, postStatus = HTTP_OK, patchErgebnis = {} } = {}) {
  const regs = structuredClone(registrierungen);
  const statusFolgen = structuredClone(getStatus);
  const aufrufe = [];

  function patche(id, koerper) {
    const { credentials, allowed_numbers: erlaubt } = koerper.inbound_trunk_config;
    const trunk = { has_auth_credentials: true, username: credentials.username, allowed_numbers: erlaubt };
    regs[id] = { ...regs[id], inbound_trunk: { ...trunk, ...patchErgebnis } };
    return antwort(HTTP_OK, regs[id]);
  }

  function lieseEinzeln(id) {
    const status = statusFolgen[id]?.shift() ?? HTTP_OK;
    if (status !== HTTP_OK) return antwort(status, {});
    return regs[id] ? antwort(HTTP_OK, regs[id]) : antwort(HTTP_NOT_FOUND, {});
  }

  function lege(koerper) {
    if (postStatus !== HTTP_OK) return antwort(postStatus, {});
    regs[ANGELEGTE_ID] = {
      phone_number: koerper.phone_number,
      assigned_agent: { agent_id: koerper.agent_id },
      outbound_trunk: { address: TRUNK_ADRESSE },
    };
    return antwort(HTTP_OK, { phone_number_id: ANGELEGTE_ID });
  }

  async function fetchImpl(url, init = {}) {
    const pfad = new URL(url).pathname;
    const method = init.method ?? "GET";
    const id = pfad.startsWith(EINZEL_PFAD) ? decodeURIComponent(pfad.slice(EINZEL_PFAD.length)) : null;
    const koerper = init.body ? JSON.parse(init.body) : null;
    aufrufe.push({ method, id, koerper, rohKoerper: init.body });
    if (method === "PATCH") return patchStatus === HTTP_OK ? patche(id, koerper) : antwort(patchStatus, { detail: init.body });
    if (method === "POST") return lege(koerper);
    if (id) return lieseEinzeln(id);
    return antwort(HTTP_OK, Object.entries(regs).map(([phoneNumberId, reg]) => ({ phone_number: reg.phone_number, phone_number_id: phoneNumberId })));
  }

  const patches = () => aufrufe.filter((aufruf) => aufruf.method === "PATCH");
  return { fetchImpl, aufrufe, patches };
}

function elReadVon(fetchImpl) {
  return {
    listPhoneNumbers: () => elevenlabsNummernKonto().listPhoneNumbers({ fetchImpl, account: EL_OUTBOUND }),
    fetchPhoneNumber: (phoneNumberId) => elevenlabsConvai().fetchPhoneNumber({ fetchImpl, account: EL_OUTBOUND, phoneNumberId }),
  };
}

function fakeLogger() {
  const zeilen = [];
  return {
    log: (zeile) => zeilen.push(zeile),
    warn: (zeile) => zeilen.push(zeile),
    error: (zeile) => zeilen.push(zeile),
    text: () => zeilen.join("\n"),
  };
}

function schreiberFuer({ fetchImpl, logger, inbound = {} }) {
  const cfg = schreibConfig({ inbound });
  return makeInboundTrunkSchreiber({ el: cfg.voice.elevenLabsOutbound, zugang: cfg.voice.elevenLabsInbound, fetchImpl, logger });
}

function ohneLeck(text, verboten) {
  for (const wert of verboten) assert.ok(!text.includes(wert), `Leck (${wert}) in: ${text}`);
}

const OFFENE_GATES = [
  ["alles eingerichtet", {}],
  ["alter Wert scope=allowlist mit leerer Liste", { inbound: { scope: "allowlist", tenantIds: [] } }],
  ["alter Wert scope=registrierte_dids", { inbound: { scope: "registrierte_dids", tenantIds: ["t_x"] } }],
];
const GESCHLOSSENE_GATES = [
  ["sipUser leer", { inbound: { sipUser: "" } }],
  ["sipPassword zu kurz", { inbound: { sipPassword: "kurz" } }],
  ["initWebhookToken fehlt", { inbound: { initWebhookToken: undefined } }],
  ["PROVISIONING_ENABLED aus", { provisioningEnabled: false }],
  ["apiKey leer", { outbound: { apiKey: "" } }],
  ["agentId leer", { outbound: { agentId: "" } }],
];

test("IEX-A10-1: Hermes richtet den Eingang bei ElevenLabs nur ein, wenn Bereitstellung, SIP-Zugang, Webhook-Token und Agent gesetzt sind; ein alter Scope-Wert aendert daran nichts", () => {
  for (const [zeile, variante] of OFFENE_GATES) {
    const cfg = schreibConfig(variante);
    assert.equal(inboundTrunkSchreibenErlaubt(cfg), true, zeile);
    assert.equal(inboundTrunkSchreiberWennErlaubt(cfg)?.zugangFp, zugangsFingerabdruck(SIP_USER), zeile);
  }
  for (const [zeile, variante] of GESCHLOSSENE_GATES) {
    const cfg = schreibConfig(variante);
    assert.equal(inboundTrunkSchreibenErlaubt(cfg), false, zeile);
    assert.equal(inboundTrunkSchreiberWennErlaubt(cfg), undefined, zeile);
  }
});

test("IEX-A10-2: inboundTrunkKoerper - exakte Form, jeder leere Wert wirft vor dem Netz", () => {
  const eingabe = { benutzer: SIP_USER, passwort: SIP_PASSWORT, e164: GEKAUFTE_E164 };
  assert.deepEqual(inboundTrunkKoerper(eingabe), {
    inbound_trunk_config: {
      credentials: { username: SIP_USER, password: SIP_PASSWORT },
      allowed_numbers: [GEKAUFTE_E164],
      allowed_addresses: ["0.0.0.0/0"],
    },
  });
  for (const feld of Object.keys(eingabe)) {
    for (const leer of ["", null, undefined]) {
      assert.throws(() => inboundTrunkKoerper({ ...eingabe, [feld]: leer }), /inboundTrunkKoerper/, `${feld}=${leer}`);
    }
  }
});

test("IEX-A10-3: Arbeitet die Warteschlange einen Nummernkauf ab, ist der Eingang der neuen Nummer bei ElevenLabs eingerichtet und der Beleg gespeichert", async (t) => {
  t.mock.method(console, "log", () => {});
  const el = fakeEl();
  t.mock.method(globalThis, "fetch", el.fetchImpl);
  const { store } = await speicherMitNummern({ numbers: [{ id: "num_a10_drain", tenantId: TENANT, status: NUMBER_STATUS.PROVISIONING, country: "US" }] });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, paymentEnabled: false, ...TELEPHONY, elevenLabsOutbound: EL_OUTBOUND, elevenLabsInbound: EL_INBOUND }),
    queue: makeMemoryQueue(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => fakeProvisioner(),
    handleProvisionJob,
    audit: () => {},
  });

  await orchestrator.queueProvisioning("num_a10_drain", TENANT);
  await orchestrator.runProvisioningDrainExclusive();

  const [gespeichert] = (await store.nummernbildVon(TENANT)).numbers;
  assert.equal(gespeichert.status, NUMBER_STATUS.ACTIVE);
  assert.equal(gespeichert.providerAgentPhoneNumberId, ANGELEGTE_ID, "die Nummer ist bei ElevenLabs registriert");
  assert.deepEqual(el.patches().map(({ id, koerper }) => ({ id, koerper })), [
    { id: ANGELEGTE_ID, koerper: inboundTrunkKoerper({ benutzer: SIP_USER, passwort: SIP_PASSWORT, e164: GEKAUFTE_E164 }) },
  ]);
  assert.equal(gespeichert.elInboundTrunkZugangFp, zugangsFingerabdruck(SIP_USER));
});

async function onboarde({ el, inboundTrunkSchreiber, logger = fakeLogger() }) {
  const { kaufen, nummer } = await nummerZumKaufen({ tenantId: TENANT });
  const sipRegistrar = makeElSipRegistrar({ el: EL_OUTBOUND, sipUser: "trunk_user", sipPasswort: "trunk_pw", fetchImpl: el.fetchImpl });
  const deps = { provisioner: fakeProvisioner(), sipRegistrar, inboundTrunkSchreiber, logger };
  const { number: aktiviert } = await kaufen({ ...deps, opts: ONBOARDING_ARGS });
  return { aktiviert, gespeichert: await nummer(), logger };
}

test("IEX-A10-4: Onboarding Erfolg - PATCH, Nach-GET, Beleg mit laufendem Fingerabdruck, kein Geheimnis im Protokoll", async () => {
  const el = fakeEl();
  const logger = fakeLogger();
  const { aktiviert, gespeichert } = await onboarde({ el, logger, inboundTrunkSchreiber: schreiberFuer({ fetchImpl: el.fetchImpl, logger }) });

  assert.deepEqual(el.aufrufe.map(({ method, id }) => `${method}:${id ?? "liste"}`), ["GET:liste", "POST:liste", `PATCH:${ANGELEGTE_ID}`, `GET:${ANGELEGTE_ID}`]);
  assert.deepEqual(el.patches()[0].koerper, inboundTrunkKoerper({ benutzer: SIP_USER, passwort: SIP_PASSWORT, e164: GEKAUFTE_E164 }));
  assert.equal(aktiviert.status, NUMBER_STATUS.ACTIVE);
  assert.equal(gespeichert.elInboundTrunkZugangFp, zugangsFingerabdruck(SIP_USER));
  assert.match(gespeichert.elInboundTrunkBelegtAt, ISO_MUSTER);
  ohneLeck(logger.text(), [SIP_PASSWORT, SIP_USER, GEKAUFTE_E164]);
});

test("IEX-A10-6: Onboarding PATCH 500 mit gespiegeltem Koerper - DID aktiv, kein Retry, kein Beleg, kein Leck", async () => {
  const el = fakeEl({ patchStatus: HTTP_SERVER_ERROR });
  const logger = fakeLogger();
  const { aktiviert, gespeichert } = await onboarde({ el, logger, inboundTrunkSchreiber: schreiberFuer({ fetchImpl: el.fetchImpl, logger }) });

  assert.equal(aktiviert.status, NUMBER_STATUS.ACTIVE);
  assert.equal(el.patches().length, EINMAL, "genau ein Schreibversuch");
  const [patch] = el.patches();
  assert.ok(patch.rohKoerper.includes(SIP_PASSWORT), "Positiv-Kontrolle: der Koerper trug das Passwort");
  assert.equal(gespeichert.elInboundTrunkBelegtAt, undefined);
  assert.equal(gespeichert.elInboundTrunkZugangFp, undefined);
  assert.notEqual(logger.text(), "", "Positiv-Kontrolle: der Fehlschlag wurde protokolliert");
  ohneLeck(logger.text(), [SIP_PASSWORT, SIP_USER, "detail"]);
});

test("IEX-A10-7: Onboarding PATCH angenommen, Nach-GET weicht ab (fremder Agent / andere Nummern) - kein Beleg", async () => {
  const faelle = [
    fakeEl({ registrierungen: { phnum_fremd: registrierung(GEKAUFTE_E164, { assigned_agent: { agent_id: FREMDER_AGENT } }) } }),
    fakeEl({ patchErgebnis: { allowed_numbers: [FREMDE_DID] } }),
  ];
  for (const el of faelle) {
    const logger = fakeLogger();
    const { aktiviert, gespeichert } = await onboarde({ el, logger, inboundTrunkSchreiber: schreiberFuer({ fetchImpl: el.fetchImpl, logger }) });
    assert.equal(aktiviert.status, NUMBER_STATUS.ACTIVE);
    assert.equal(el.patches().length, EINMAL);
    assert.equal(gespeichert.elInboundTrunkBelegtAt, undefined);
    assert.equal(gespeichert.elInboundTrunkZugangFp, undefined);
  }
});

test("IEX-A10-8: Onboarding ohne Trunk-Schreiben - ohne Registrierung oder mit leerem Zugang geht keine Aenderung hinaus, die Nummer wird trotzdem aktiv und hat keinen Beleg", async () => {
  for (const { fall, el, inbound } of [
    { fall: "ohne Registrierung", el: fakeEl({ postStatus: HTTP_SERVER_ERROR }) },
    { fall: "leerer Zugang", el: fakeEl(), inbound: { sipPassword: "" } },
  ]) {
    const logger = fakeLogger();
    const { aktiviert, gespeichert } = await onboarde({ el, logger, inboundTrunkSchreiber: schreiberFuer({ fetchImpl: el.fetchImpl, logger, inbound }) });
    assert.equal(aktiviert.status, NUMBER_STATUS.ACTIVE, fall);
    assert.deepEqual(el.patches(), [], fall);
    assert.equal(gespeichert.elInboundTrunkBelegtAt, undefined, fall);
  }
});

const DID_A = "+493000000001";
const FINGERABDRUCK = zugangsFingerabdruck(SIP_USER);
const ALTER_BELEG = { zeitpunkt: FRUEHER_ISO, fingerabdruck: FINGERABDRUCK };
const NEUER_BELEG = { zeitpunkt: T0_ISO, fingerabdruck: FINGERABDRUCK };
const OHNE_BELEG = { zeitpunkt: null, fingerabdruck: null };
const LEITUNG = "phnum_a10_1";

const aktiveNummer = ({ id = "num_a10_1", e164 = DID_A, leitung = LEITUNG, belegFp = FINGERABDRUCK } = {}) => ({
  id,
  e164,
  tenantId: TENANT,
  status: NUMBER_STATUS.ACTIVE,
  providerAgentPhoneNumberId: leitung,
  elInboundTrunkBelegtAt: belegFp && FRUEHER_ISO,
  elInboundTrunkZugangFp: belegFp,
});

async function sweepe({ numbers = [aktiveNummer()], el, reparaturAn = true }) {
  const { nummern } = speicherBereiche((await speicherMitNummern({ numbers })).store);
  const logger = fakeLogger();
  const reparatur = reparaturAn ? schreiberFuer({ fetchImpl: el.fetchImpl, logger }) : undefined;
  await makeTrunkSweep({ store: nummern, config: schreibConfig(), elRead: elReadVon(el.fetchImpl), reparatur, logger, jetzt: () => new Date(T0_ISO) }).pruefeNummern();
  const belege = Object.fromEntries(
    (await nummern.aktiveNummern()).map(({ id, elInboundTrunkBelegtAt, elInboundTrunkZugangFp }) => [
      id,
      { zeitpunkt: elInboundTrunkBelegtAt ?? null, fingerabdruck: elInboundTrunkZugangFp ?? null },
    ]),
  );
  return { logger, belege };
}

const nummernAus = (faelle) => faelle.map(({ fall, e164, belegFp }) => aktiveNummer({ id: fall, e164, leitung: `phnum_${fall}`, belegFp }));
const registrierungenAus = (faelle) => Object.fromEntries(faelle.filter(({ reg }) => reg).map(({ fall, reg }) => [`phnum_${fall}`, reg]));

const OHNE_AENDERUNG = [
  { fall: "nicht_gefunden", e164: "+493000000011", reg: null, beleg: OHNE_BELEG },
  { fall: "fremder_agent", e164: "+493000000012", reg: registrierung("+493000000012", { assigned_agent: { agent_id: FREMDER_AGENT } }), beleg: OHNE_BELEG },
  { fall: "andere_nummer", e164: "+493000000013", reg: mitTrunk(FREMDE_DID, { allowed_numbers: ["+493000000013"] }), beleg: OHNE_BELEG },
  { fall: "ohne_ausgang", e164: "+493000000014", reg: { ...mitTrunk("+493000000014", { username: SIP_USER_ALT }), outbound_trunk: null }, beleg: OHNE_BELEG },
  { fall: "nicht_lesbar", e164: "+493000000015", reg: mitTrunk("+493000000015", { username: SIP_USER_ALT }), beleg: ALTER_BELEG },
  { fall: "belegt", e164: "+493000000016", reg: registrierung("+493000000016"), beleg: ALTER_BELEG },
];

test("IEX-A10-9: Der Sweep aendert keine Leitung, die fehlt, fremd ist, keinen Ausgang hat, sich nicht lesen laesst oder schon stimmt; nur bei den beiden letzten bleibt der Beleg", async () => {
  const el = fakeEl({ registrierungen: registrierungenAus(OHNE_AENDERUNG), getStatus: { phnum_nicht_lesbar: [HTTP_SERVER_ERROR] } });

  const { belege } = await sweepe({ numbers: nummernAus(OHNE_AENDERUNG), el });

  assert.deepEqual(el.patches(), []);
  assert.deepEqual(belege, Object.fromEntries(OHNE_AENDERUNG.map(({ fall, beleg }) => [fall, beleg])));
});

test("IEX-A10-9: Darf Hermes den Eingang nicht schreiben, verliert eine abweichende Leitung nur ihren Beleg", async () => {
  const el = fakeEl({ registrierungen: { [LEITUNG]: mitTrunk(DID_A, { username: SIP_USER_ALT }) } });

  const { belege } = await sweepe({ el, reparaturAn: false });

  assert.deepEqual(el.patches(), []);
  assert.deepEqual(belege, { num_a10_1: OHNE_BELEG });
});

const REPARIERBAR = [
  { fall: "username_anders", e164: "+493000000021", reg: mitTrunk("+493000000021", { username: SIP_USER_ALT }), belegFp: zugangsFingerabdruck(SIP_USER_ALT) },
  { fall: "ohne_zugangsdaten", e164: "+493000000022", reg: mitTrunk("+493000000022", { has_auth_credentials: false }), belegFp: null },
  { fall: "andere_erlaubte_nummer", e164: "+493000000023", reg: mitTrunk("+493000000023", { allowed_numbers: [FREMDE_DID] }), belegFp: null },
];

test("IEX-A10-9: Weicht nur der Eingang ab, schreibt der Sweep ihn je Nummer genau einmal neu und setzt den Beleg des heutigen Zugangs", async () => {
  const el = fakeEl({ registrierungen: registrierungenAus(REPARIERBAR) });

  const { belege } = await sweepe({ numbers: nummernAus(REPARIERBAR), el });

  assert.deepEqual(
    Object.fromEntries(el.patches().map(({ id, koerper }) => [id, koerper])),
    Object.fromEntries(REPARIERBAR.map(({ fall, e164 }) => [`phnum_${fall}`, inboundTrunkKoerper({ benutzer: SIP_USER, passwort: SIP_PASSWORT, e164 })])),
  );
  assert.equal(el.patches().length, REPARIERBAR.length, "je Nummer genau ein Schreibversuch");
  assert.deepEqual(belege, Object.fromEntries(REPARIERBAR.map(({ fall }) => [fall, NEUER_BELEG])));
});

test("IEX-A10-11: Lehnt ElevenLabs die Reparatur ab, bleibt es bei einem Versuch, der Beleg ist weg, und kein Geheimnis steht im Protokoll", async () => {
  const el = fakeEl({ registrierungen: { [LEITUNG]: mitTrunk(DID_A, { username: SIP_USER_ALT }) }, patchStatus: HTTP_SERVER_ERROR });

  const { belege, logger } = await sweepe({ el });

  assert.equal(el.patches().length, EINMAL);
  assert.deepEqual(belege, { num_a10_1: OHNE_BELEG });
  assert.notEqual(logger.text(), "", "Positiv-Kontrolle: der Sweep hat protokolliert");
  ohneLeck(logger.text(), [SIP_PASSWORT, SIP_USER, zugangsFingerabdruck(SIP_USER), DID_A, "phnum_", "detail"]);
});

test("IEX-A10-12: Laesst sich die reparierte Leitung nicht nachlesen, bekommt die Nummer keinen Beleg", async () => {
  const el = fakeEl({
    registrierungen: { [LEITUNG]: mitTrunk(DID_A, { username: SIP_USER_ALT }) },
    getStatus: { [LEITUNG]: [HTTP_OK, HTTP_SERVER_ERROR] },
  });

  const { belege } = await sweepe({ el });

  assert.equal(el.patches().length, EINMAL);
  assert.deepEqual(belege, { num_a10_1: OHNE_BELEG });
});

test("ElevenLabs-Nummer löschen: ohne eingereichtes fetch geht die Anfrage mit Frist hinaus", () =>
  pruefeNaht(
    () => makeElSipRegistrar({ el: EL_OUTBOUND, sipUser: "u", sipPasswort: "p" }).removeRegistration("pn_1"),
    [EL_ABRUF_FRIST_MS],
  ));

test("ElevenLabs-Trunk schreiben: ohne eingereichtes fetch gehen beide Anfragen mit Frist hinaus", () =>
  pruefeNaht(
    () =>
      makeInboundTrunkSchreiber({ el: EL_OUTBOUND, zugang: { sipUser: "u", sipPassword: "p" } }).ensureInboundTrunk({
        id: "n1",
        e164: "+4930123456",
        providerAgentPhoneNumberId: "pn_1",
      }),
    [EL_ABRUF_FRIST_MS, EL_ABRUF_FRIST_MS],
  ));
