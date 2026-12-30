import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { legeNummernAn, testdatenbankAlsRolleOhneSuperuser, speicherMitNummern, starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { ohne as ohneFeld } from "../gemeinsam/umgebung.mjs";

let beleg, ops, makePgStore, speicherBereiche, NUMBER_STATUS, BOOTSTRAP, pfad;

before(async () => {
  beleg = await import("../../src/nummern/eingang.ts");
  pfad = await import("../../src/begriffe/inbound-path-decision.ts");
  ops = await import("../../src/store/state-ops.js");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ speicherBereiche } = await import("../../src/store/eingang.js"));
  ({ NUMBER_STATUS } = await import("../../src/begriffe/nummern.ts"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
});

const SIP_USER = "iex-a8-sip-benutzer";
const SIP_USER_ANDERS = "iex-a8-anderer-benutzer";
const HEX_SIP_USER = "0123456789abcdef";
const AGENT = "agent_iex_a8";
const T0_ISO = "2026-09-15T08:00:00.123Z";
const T1_ISO = "2026-09-15T09:30:00.456Z";
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;
const HTTP_SERVER_ERROR = 500;
const FP_MUSTER = /^[0-9a-f]{16}$/;
const ERWARTETE_FP_LAENGE = 16;
const ZAHL_STATT_STRING = 42;
const KAPPUNG_UEBERHANG = 2;
const MISCH_ANZAHL = 6;
const ZEIT_ANZAHL = 6;
const ZEITGRENZE_MS = 120_000;
const GEHEIMER_FEHLERTEXT = "GEHEIM-iex-a8-fehlertext";
const FREMDE_DID = "+493000009999";
const ZWEITE_NUMMER = 2;

function sha256Hex16(wert) {
  const hex = crypto.createHash("sha256").update(wert).digest("hex");
  return hex.slice(0, ERWARTETE_FP_LAENGE);
}

function didFuer(index) {
  return `+49300000${String(index).padStart(pfad.DID_ENDUNG_ZIFFERN, "0")}`;
}

function nummer({ index, status = "active", registrierungsId = `phnum_a8_${index}`, ...rest }) {
  return {
    id: `num_a8_${index}`,
    e164: didFuer(index),
    tenantId: "tenant_a8",
    status,
    providerAgentPhoneNumberId: registrierungsId,
    ...rest,
  };
}

function passendeRegistrierung(e164) {
  return {
    phone_number: e164,
    assigned_agent: { agent_id: AGENT },
    inbound_trunk: { has_auth_credentials: true, username: SIP_USER, allowed_numbers: [e164] },
  };
}

function sweepConfig({ enabled = true, sipUser = SIP_USER, sipPassword, apiKey = "key_a8", agentId = AGENT } = {}) {
  return {
    voice: {
      elevenLabsInbound: {
        enabled,
        tenantIds: ["tenant_a8"],
        scope: "allowlist",
        sipUser,
        sipPassword: sipPassword ?? "p".repeat(pfad.SIP_PASSWORD_MIN_LENGTH),
        initWebhookToken: "t".repeat(pfad.INIT_WEBHOOK_TOKEN_MIN_LENGTH),
      },
      elevenLabsOutbound: { apiKey, agentId },
    },
  };
}

function fakeLogger() {
  const zeilen = [];
  return {
    zeilen,
    log: (zeile) => zeilen.push({ stufe: "log", zeile }),
    warn: (zeile) => zeilen.push({ stufe: "warn", zeile }),
    error: (zeile) => zeilen.push({ stufe: "error", zeile }),
    text: () => zeilen.map((eintrag) => eintrag.zeile).join("\n"),
  };
}

function fakeStore(numbers, ueberschreibungen = {}) {
  const state = { ...ops.makeDefaultState(), numbers, numberAssignments: [], provisioningJobs: [] };
  const aufrufe = { setzen: 0, loeschen: 0 };
  return {
    state,
    aufrufe,
    load: () => state,
    aktiveNummern: async () => state.numbers.filter(({ status }) => status === NUMBER_STATUS.ACTIVE),
    async trunkBelegSetzen({ numberId, nowIso, zugangFp }) {
      aufrufe.setzen += 1;
      const nummer = ops.findNumber(state, numberId);
      const schonBelegt = nummer?.elInboundTrunkBelegtAt && nummer.elInboundTrunkZugangFp === zugangFp;
      if (nummer?.status === NUMBER_STATUS.ACTIVE && !schonBelegt)
        Object.assign(nummer, { elInboundTrunkBelegtAt: nowIso, elInboundTrunkZugangFp: zugangFp });
    },
    async trunkBelegLoeschen({ numberId }) {
      aufrufe.loeschen += 1;
      const nummer = ops.findNumber(state, numberId);
      delete nummer.elInboundTrunkBelegtAt;
      delete nummer.elInboundTrunkZugangFp;
    },
    ...ueberschreibungen,
  };
}

const LISTE = "liste";

async function listenEintrag(kennung, antwort) {
  try {
    return [{ phone_number_id: kennung, ...(await antwort()) }];
  } catch (fehler) {
    return fehler.providerStatus === HTTP_NOT_FOUND ? [] : [{ phone_number_id: kennung }];
  }
}

function fakeElRead(antworten, { listeOhneAngaben = false } = {}) {
  const abrufe = [];
  return {
    abrufe,
    listPhoneNumbers: async () => {
      abrufe.push(LISTE);
      if (listeOhneAngaben) return Object.keys(antworten).map((kennung) => ({ phone_number_id: kennung }));
      return (await Promise.all(Object.entries(antworten).map(([kennung, antwort]) => listenEintrag(kennung, antwort)))).flat();
    },
    fetchPhoneNumber: async (phoneNumberId) => {
      abrufe.push(phoneNumberId);
      return antworten[phoneNumberId]();
    },
  };
}

function anbieterFehler(status) {
  const fehler = new Error(`ElevenLabs Nummernabruf fehlgeschlagen: HTTP ${status}`);
  fehler.providerStatus = status;
  return fehler;
}

function lauf({ store, elRead, config: sweepKonfig = sweepConfig(), logger = fakeLogger() }) {
  const sweep = beleg.makeTrunkSweep({ store, config: sweepKonfig, elRead, logger, jetzt: () => new Date(T0_ISO) });
  return { logger, laeuft: sweep.pruefeNummern() };
}

test("IEX-A8-1: Fingerabdruck ist deterministisch, 16 Hex von sha256(sipUser), leer/kein String -> null", () => {
  const fp = pfad.zugangsFingerabdruck(SIP_USER);
  assert.equal(pfad.ZUGANG_FP_HEX_ZEICHEN, ERWARTETE_FP_LAENGE);
  assert.equal(pfad.zugangsFingerabdruck(SIP_USER), fp);
  assert.match(fp, FP_MUSTER);
  assert.equal(fp, sha256Hex16(SIP_USER));
  assert.notEqual(pfad.zugangsFingerabdruck(SIP_USER_ANDERS), fp);
  assert.notEqual(fp, SIP_USER);
  assert.notEqual(pfad.zugangsFingerabdruck(HEX_SIP_USER), HEX_SIP_USER);
  assert.equal(pfad.zugangsFingerabdruck(""), null);
  assert.equal(pfad.zugangsFingerabdruck(undefined), null);
  assert.equal(pfad.zugangsFingerabdruck(ZAHL_STATT_STRING), null);
});

const DID_BASIS = "+493000001111";

function mitTrunk(aenderung) {
  const reg = passendeRegistrierung(DID_BASIS);
  return { ...reg, inbound_trunk: { ...reg.inbound_trunk, ...aenderung } };
}
function trunkOhne(feld) {
  const reg = passendeRegistrierung(DID_BASIS);
  return { ...reg, inbound_trunk: ohneFeld(reg.inbound_trunk, feld) };
}
function mitRegistrierung(aenderung) {
  return { ...passendeRegistrierung(DID_BASIS), ...aenderung };
}

const ABWEICHUNGS_FAELLE = [
  ["has_auth_credentials false", () => mitTrunk({ has_auth_credentials: false }), {}],
  ["has_auth_credentials fehlt", () => trunkOhne("has_auth_credentials"), {}],
  ["username anders", () => mitTrunk({ username: SIP_USER_ANDERS }), {}],
  ["username fehlt und sipUser leer (G3)", () => trunkOhne("username"), { sipUser: "" }],
  ["allowed_numbers anders", () => mitTrunk({ allowed_numbers: [FREMDE_DID] }), {}],
  ["allowed_numbers [DID, fremd]", () => mitTrunk({ allowed_numbers: [DID_BASIS, FREMDE_DID] }), {}],
  ["allowed_numbers fehlt", () => trunkOhne("allowed_numbers"), {}],
  ["agent_id anders", () => mitRegistrierung({ assigned_agent: { agent_id: "agent_fremd" } }), {}],
  ["agent_id fehlt", () => mitRegistrierung({ assigned_agent: {} }), {}],
  ["agentId leer", () => passendeRegistrierung(DID_BASIS), { agentId: "" }],
  ["phone_number anders (D2)", () => mitRegistrierung({ phone_number: FREMDE_DID }), {}],
  ["registrierung null", () => null, {}],
  ["registrierung {}", () => ({}), {}],
];

test("IEX-A8-2: belegeInboundTrunk - Basisfall BELEGT", () => {
  const ergebnis = beleg.belegeInboundTrunk({
    number: { e164: DID_BASIS },
    registrierung: passendeRegistrierung(DID_BASIS),
    sipUser: SIP_USER,
    agentId: AGENT,
  });
  assert.equal(ergebnis, beleg.TRUNK_BELEG.BELEGT);
});

for (const [label, baueRegistrierung, eingaben] of ABWEICHUNGS_FAELLE) {
  test(`IEX-A8-2: belegeInboundTrunk - ${label} -> ABWEICHUNG, wirft nie`, () => {
    const ergebnis = beleg.belegeInboundTrunk({
      number: { e164: DID_BASIS },
      registrierung: baueRegistrierung(),
      sipUser: SIP_USER,
      agentId: AGENT,
      ...eingaben,
    });
    assert.equal(ergebnis, beleg.TRUNK_BELEG.ABWEICHUNG);
  });
}

test("IEX-A8-3: nur 404 ist ABWEICHUNG, jeder andere Abruffehler UNBEKANNT", () => {
  assert.equal(beleg.belegAusAbruffehler(anbieterFehler(HTTP_NOT_FOUND)), beleg.TRUNK_BELEG.ABWEICHUNG);
  for (const status of [HTTP_UNAUTHORIZED, HTTP_FORBIDDEN, HTTP_TOO_MANY, HTTP_SERVER_ERROR]) {
    assert.equal(beleg.belegAusAbruffehler(anbieterFehler(status)), beleg.TRUNK_BELEG.UNBEKANNT, `HTTP ${status}`);
  }
  assert.equal(beleg.belegAusAbruffehler(new Error("fetch failed")), beleg.TRUNK_BELEG.UNBEKANNT);
});

test("IEX-A8-4: ein zu kurzes SIP-Passwort meldet zugang_unvollstaendig, ein fehlender ElevenLabs-Schluessel oder Agent el_konto_unvollstaendig, vollstaendige Einstellungen kein Hindernis", () => {
  assert.equal(beleg.trunkSweepHindernis(sweepConfig({ enabled: false }).voice), null);
  assert.equal(beleg.trunkSweepHindernis(sweepConfig({ sipPassword: "kurz" }).voice), "zugang_unvollstaendig");
  assert.equal(beleg.trunkSweepHindernis(sweepConfig({ apiKey: "" }).voice), "el_konto_unvollstaendig");
  assert.equal(beleg.trunkSweepHindernis(sweepConfig({ agentId: "" }).voice), "el_konto_unvollstaendig");
  assert.equal(beleg.trunkSweepHindernis(sweepConfig().voice), null);
});

const PG_BELEG = { id: "num_a8_beleg", tenantId: "t_a8_beleg" };

async function belegSpeicher(nummern) {
  const { store } = await speicherMitNummern({ numbers: nummern.map((eintrag) => ({ tenantId: PG_BELEG.tenantId, providerNumberId: `ext_${eintrag.id}`, ...eintrag })) });
  return { store, nummern: speicherBereiche(store).nummern };
}

async function belegVon(store, numberId) {
  const gelesen = (await store.nummernbildVon(PG_BELEG.tenantId)).numbers.find((eintrag) => eintrag.id === numberId);
  return { belegtAt: gelesen.elInboundTrunkBelegtAt ?? null, zugangFp: gelesen.elInboundTrunkZugangFp ?? null };
}

test("IEX-A8-5: der Trunk-Beleg in der Datenbank wird je Fingerabdruck einmal gesetzt, ein neuer Fingerabdruck setzt ihn neu", async () => {
  const { store, nummern } = await belegSpeicher([{ ...PG_BELEG, e164: didFuer(1), status: "active" }]);
  const beleg = (nowIso, zugangFp) => nummern.trunkBelegSetzen({ tenantId: PG_BELEG.tenantId, numberId: PG_BELEG.id, nowIso, zugangFp });

  await beleg(T0_ISO, "fp_alt");
  assert.deepEqual(await belegVon(store, PG_BELEG.id), { belegtAt: T0_ISO, zugangFp: "fp_alt" });

  await beleg(T1_ISO, "fp_alt");
  assert.deepEqual(await belegVon(store, PG_BELEG.id), { belegtAt: T0_ISO, zugangFp: "fp_alt" }, "derselbe Fingerabdruck laesst den ersten Zeitpunkt stehen");

  await beleg(T1_ISO, "fp_neu");
  assert.deepEqual(await belegVon(store, PG_BELEG.id), { belegtAt: T1_ISO, zugangFp: "fp_neu" }, "ein neuer Zugang belegt den Trunk neu");
});

test("IEX-A8-5: ein Fingerabdruck ohne Zeitpunkt zaehlt nicht als Beleg, der naechste Lauf setzt den Zeitpunkt", async () => {
  const { store, nummern } = await belegSpeicher([{ ...PG_BELEG, e164: didFuer(1), status: "active", elInboundTrunkZugangFp: "fp_eins" }]);
  await nummern.trunkBelegSetzen({ tenantId: PG_BELEG.tenantId, numberId: PG_BELEG.id, nowIso: T0_ISO, zugangFp: "fp_eins" });
  assert.deepEqual(await belegVon(store, PG_BELEG.id), { belegtAt: T0_ISO, zugangFp: "fp_eins" });
});

test("IEX-A8-5: eine Nummer in Einrichtung, eine freigegebene und eine unbekannte Nummer bekommen keinen Beleg", async () => {
  const inEinrichtung = { id: "num_a8_prov", status: NUMBER_STATUS.PROVISIONING, e164: null };
  const freigegeben = { id: "num_a8_frei", status: NUMBER_STATUS.RELEASED, e164: null };
  const { store, nummern } = await belegSpeicher([inEinrichtung, freigegeben]);
  for (const numberId of [inEinrichtung.id, freigegeben.id, "num_unbekannt"])
    await nummern.trunkBelegSetzen({ tenantId: PG_BELEG.tenantId, numberId, nowIso: T0_ISO, zugangFp: "fp" });
  assert.deepEqual(await belegVon(store, inEinrichtung.id), { belegtAt: null, zugangFp: null });
  assert.deepEqual(await belegVon(store, freigegeben.id), { belegtAt: null, zugangFp: null });
});

test("IEX-A8-7: die Freigabe einer Nummer entfernt den Beleg zusammen mit der Registrierung", async () => {
  const belegt = { ...PG_BELEG, e164: didFuer(1), status: "active", providerAgentPhoneNumberId: "phnum_a8_frei", elInboundTrunkBelegtAt: T0_ISO, elInboundTrunkZugangFp: "fp" };
  const { store, nummern } = await belegSpeicher([belegt]);
  await nummern.nummerFreigeben({ id: belegt.id, tenantId: belegt.tenantId, e164: belegt.e164 });
  const gelesen = (await store.nummernbildVon(PG_BELEG.tenantId)).numbers.find((eintrag) => eintrag.id === belegt.id);
  assert.equal(gelesen.status, NUMBER_STATUS.RELEASED);
  assert.equal("elInboundTrunkBelegtAt" in gelesen, false);
  assert.equal("elInboundTrunkZugangFp" in gelesen, false);
  assert.equal(gelesen.providerAgentPhoneNumberId ?? null, null);
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner, db };
}

async function reopen(runner) {
  const reopened = makePgStore(runner);
  await reopened.init();
  return reopened;
}

const PG_MIT_BELEG = { id: "num_a8_pg1", tenantId: "t_a8_pg1" };
const PG_OHNE_BELEG = { id: "num_a8_pg2", tenantId: "t_a8_pg2" };

async function pgNummer(store, { id, tenantId }) {
  return (await store.nummernbildVon(tenantId)).numbers.find((eintrag) => eintrag.id === id);
}

test("IEX-A8-9: pg - Beleg ueberlebt Reopen, Clear und Bestand ohne Beleg sind abwesend", async () => {
  const { store, runner, db } = await makePgTestStore();
  await legeNummernAn(db, {
    numbers: [
      { ...PG_MIT_BELEG, e164: didFuer(1), status: "active", providerNumberId: "ext_t_a8_pg1" },
      { ...PG_OHNE_BELEG, e164: didFuer(ZWEITE_NUMMER), status: "active", providerNumberId: "ext_t_a8_pg2" },
    ],
  });
  await speicherBereiche(store).nummern.trunkBelegSetzen({ tenantId: PG_MIT_BELEG.tenantId, numberId: PG_MIT_BELEG.id, nowIso: T0_ISO, zugangFp: "fp_pg" });

  const erster = await reopen(runner);
  assert.equal((await pgNummer(erster, PG_MIT_BELEG)).elInboundTrunkBelegtAt, T0_ISO, "identischer ISO-String (Millisekunden)");
  assert.equal((await pgNummer(erster, PG_MIT_BELEG)).elInboundTrunkZugangFp, "fp_pg");
  assert.equal("elInboundTrunkBelegtAt" in (await pgNummer(erster, PG_OHNE_BELEG)), false);
  assert.equal("elInboundTrunkZugangFp" in (await pgNummer(erster, PG_OHNE_BELEG)), false);

  await speicherBereiche(erster).nummern.trunkBelegLoeschen({ tenantId: PG_MIT_BELEG.tenantId, numberId: PG_MIT_BELEG.id });
  const zweiter = await reopen(runner);
  assert.equal("elInboundTrunkBelegtAt" in (await pgNummer(zweiter, PG_MIT_BELEG)), false);
  assert.equal("elInboundTrunkZugangFp" in (await pgNummer(zweiter, PG_MIT_BELEG)), false);
});

test("IEX-A8-10: Ergebniszeile - 0 aktiv", async () => {
  const { logger, laeuft } = lauf({ store: fakeStore([]), elRead: fakeElRead({}) });
  await laeuft;
  assert.deepEqual(logger.zeilen, [
    { stufe: "log", zeile: "[el-trunk] sweep fertig aktiv=0 belegt=0 repariert=0 abweichung=0 unbekannt=0 ohne_registrierung=0 ohne_ausgang=0" },
  ]);
});

test("IEX-A8-10: Ergebniszeile - 1 belegt ohne Endungsteil", async () => {
  const eine = nummer({ index: 1 });
  const elRead = fakeElRead({ [eine.providerAgentPhoneNumberId]: () => passendeRegistrierung(eine.e164) });
  const { logger, laeuft } = lauf({ store: fakeStore([eine]), elRead });
  await laeuft;
  assert.equal(logger.text(), "[el-trunk] sweep fertig aktiv=1 belegt=1 repariert=0 abweichung=0 unbekannt=0 ohne_registrierung=0 ohne_ausgang=1");
});

function mischfall() {
  const numbers = [
    nummer({ index: 6, registrierungsId: null }),
    nummer({ index: 3 }),
    nummer({ index: 1 }),
    nummer({ index: 5 }),
    nummer({ index: 2 }),
    nummer({ index: 4 }),
  ];
  const elRead = fakeElRead({
    phnum_a8_1: () => passendeRegistrierung(didFuer(1)),
    phnum_a8_2: () => ({ ...passendeRegistrierung(didFuer(ZWEITE_NUMMER)), assigned_agent: { agent_id: "agent_fremd" } }),
    phnum_a8_3: () => Promise.reject(anbieterFehler(HTTP_NOT_FOUND)),
    phnum_a8_4: () => Promise.reject(anbieterFehler(HTTP_SERVER_ERROR)),
    phnum_a8_5: () => Promise.reject(new Error("fetch failed")),
  });
  return { numbers, elRead };
}

test("IEX-A8-10: Ergebniszeile - n gemischt, Endungen sortiert", async () => {
  const { numbers, elRead } = mischfall();
  assert.equal(numbers.length, MISCH_ANZAHL);
  const { logger, laeuft } = lauf({ store: fakeStore(numbers), elRead });
  await laeuft;
  const zeilen = logger.zeilen.map((eintrag) => eintrag.zeile);
  assert.deepEqual(zeilen.slice(0, -1).sort(), [
    "[el-trunk] abruf_fehler endung=…0004 status=500",
    "[el-trunk] abruf_fehler endung=…0005 status=fehler",
  ]);
  assert.equal(
    zeilen.at(-1),
    "[el-trunk] sweep fertig aktiv=6 belegt=1 repariert=0 abweichung=2 unbekannt=2 ohne_registrierung=1 ohne_ausgang=6 " +
      "ohne_beleg_endungen=…0002,…0003,…0004,…0005,…0006",
  );
});

test("IEX-A8-10: Ergebniszeile - Kappung auf SONDE_MAX_ENDUNGEN plus Rest", async () => {
  const anzahl = beleg.SONDE_MAX_ENDUNGEN + KAPPUNG_UEBERHANG;
  const ersteIndex = 101;
  const numbers = Array.from({ length: anzahl }, (_leer, versatz) =>
    nummer({ index: ersteIndex + versatz, registrierungsId: null }),
  );
  const { logger, laeuft } = lauf({ store: fakeStore(numbers), elRead: fakeElRead({}) });
  await laeuft;
  const sichtbar = numbers.slice(0, beleg.SONDE_MAX_ENDUNGEN).map((eintrag) => pfad.e164Endung(eintrag.e164));
  assert.equal(
    logger.text(),
    `[el-trunk] sweep fertig aktiv=${anzahl} belegt=0 repariert=0 abweichung=0 unbekannt=0 ohne_registrierung=${anzahl} ohne_ausgang=${anzahl} ` +
      `ohne_beleg_endungen=${sichtbar.join(",")},+${KAPPUNG_UEBERHANG}`,
  );
  assert.ok(logger.text().includes("…0110,+2"), "Positiv-Kontrolle: zehnte Endung ist …0110");
});

test("IEX-A8-11: BELEGT setzt, ABWEICHUNG loescht, UNBEKANNT laesst stehen, nicht aktiv/ohne Registrierung ohne GET", async () => {
  const fpAlt = "fp_alt_bleibt";
  const numbers = [
    nummer({ index: 1 }),
    nummer({ index: 2, elInboundTrunkBelegtAt: T1_ISO, elInboundTrunkZugangFp: fpAlt }),
    nummer({ index: 3, elInboundTrunkBelegtAt: T1_ISO, elInboundTrunkZugangFp: fpAlt }),
    nummer({ index: 4, registrierungsId: null }),
    nummer({ index: 5, status: NUMBER_STATUS.PROVISIONING }),
    nummer({ index: 7, status: NUMBER_STATUS.RELEASED }),
  ];
  const store = fakeStore(numbers);
  const elRead = fakeElRead({
    phnum_a8_1: () => passendeRegistrierung(didFuer(1)),
    phnum_a8_2: () => Promise.reject(anbieterFehler(HTTP_NOT_FOUND)),
    phnum_a8_3: () => Promise.reject(anbieterFehler(HTTP_TOO_MANY)),
  });
  const { logger, laeuft } = lauf({ store, elRead });
  await laeuft;

  const [belegt, abweichung, unbekannt] = store.state.numbers;
  assert.equal(belegt.elInboundTrunkBelegtAt, T0_ISO);
  assert.equal(belegt.elInboundTrunkZugangFp, pfad.zugangsFingerabdruck(SIP_USER));
  assert.equal("elInboundTrunkBelegtAt" in abweichung, false);
  assert.equal("elInboundTrunkZugangFp" in abweichung, false);
  assert.equal(unbekannt.elInboundTrunkBelegtAt, T1_ISO);
  assert.equal(unbekannt.elInboundTrunkZugangFp, fpAlt);
  assert.deepEqual([...elRead.abrufe].sort(), [LISTE, "phnum_a8_3"]);
  assert.match(logger.text(), / aktiv=4 belegt=1 repariert=0 abweichung=1 unbekannt=1 ohne_registrierung=1 /);
});

function verzoegerterElRead(kennungen) {
  const offen = { jetzt: 0, max: 0 };
  const zurueckgehalten = [];
  const ereignisse = new EventEmitter();
  return {
    offen,
    zurueckgehalten,
    ereignisse,
    listPhoneNumbers: async () => kennungen.map((kennung) => ({ phone_number_id: kennung })),
    fetchPhoneNumber: (phoneNumberId) =>
      new Promise((resolve) => {
        offen.jetzt += 1;
        offen.max = Math.max(offen.max, offen.jetzt);
        zurueckgehalten.push({
          phoneNumberId,
          freigeben: () => {
            offen.jetzt -= 1;
            resolve(passendeRegistrierung(didFuer(Number(phoneNumberId.split("_").pop()))));
          },
          freigegeben: false,
        });
        ereignisse.emit("aenderung");
      }),
  };
}

test("IEX-A8-12: hoechstens SWEEP_PARALLEL GETs offen, Ergebniszeile erst nach dem LETZTEN GET", { timeout: ZEITGRENZE_MS }, async (t) => {
  const letzteId = `phnum_a8_${ZEIT_ANZAHL}`;
  const numbers = Array.from({ length: ZEIT_ANZAHL }, (_leer, versatz) => nummer({ index: versatz + 1 }));
  const elRead = verzoegerterElRead(numbers.map((eintrag) => eintrag.providerAgentPhoneNumberId));
  const { logger, laeuft } = lauf({ store: fakeStore(numbers), elRead });
  const ausserDerLetztenFreigeben = () => {
    for (const eintrag of elRead.zurueckgehalten.filter((kandidat) => !kandidat.freigegeben)) {
      if (eintrag.phoneNumberId === letzteId) continue;
      eintrag.freigegeben = true;
      eintrag.freigeben();
    }
  };

  await warteBis(t, { quellen: [elRead.ereignisse] }, () => elRead.zurueckgehalten.length >= beleg.SWEEP_PARALLEL);
  await warteBis(t, { quellen: [elRead.ereignisse] }, () => {
    ausserDerLetztenFreigeben();
    return elRead.zurueckgehalten.length >= ZEIT_ANZAHL;
  });
  assert.equal(elRead.offen.max, beleg.SWEEP_PARALLEL, "Positiv-Kontrolle: die Grenze wird ausgeschoepft, nie ueberschritten");
  assert.equal(elRead.zurueckgehalten.length, ZEIT_ANZAHL);
  assert.equal(logger.text().includes("sweep fertig"), false, "vor dem letzten GET keine Ergebniszeile");

  elRead.zurueckgehalten.find((eintrag) => eintrag.phoneNumberId === letzteId).freigeben();
  await laeuft;
  const fertigZeilen = logger.zeilen.filter((eintrag) => eintrag.zeile.includes("sweep fertig"));
  assert.equal(fertigZeilen.length, 1);
});

test("IEX-A8-13: Hindernis -> genau die Uebersprungen-Zeile, kein GET, keine Store-Mutation", async () => {
  const store = fakeStore([nummer({ index: 1 })]);
  const elRead = fakeElRead({ phnum_a8_1: () => passendeRegistrierung(didFuer(1)) });
  const { logger, laeuft } = lauf({ store, elRead, config: sweepConfig({ sipPassword: "kurz" }) });
  await laeuft;
  assert.deepEqual(logger.zeilen, [{ stufe: "log", zeile: "[el-trunk] sweep uebersprungen grund=zugang_unvollstaendig" }]);
  assert.equal(elRead.abrufe.length, 0);
  assert.deepEqual(store.aufrufe, { setzen: 0, loeschen: 0 });
});

function wirftGeheim() {
  throw new Error(GEHEIMER_FEHLERTEXT);
}

test("IEX-A8-14: scheitert das Lesen der aktiven Nummern -> der Lauf gilt als gescheitert, kein Fehlertext im Protokoll, kein Abruf", async () => {
  const store = fakeStore([nummer({ index: 1 })], { aktiveNummern: async () => wirftGeheim() });
  const elRead = fakeElRead({ phnum_a8_1: () => passendeRegistrierung(didFuer(1)) });
  const { logger, laeuft } = lauf({ store, elRead });
  await assert.rejects(laeuft);
  assert.deepEqual(logger.zeilen, []);
  assert.deepEqual(elRead.abrufe, []);
});

test("IEX-A8-15: Log-Hygiene ueber einen Voll-Lauf - kein sipUser, kein Fingerabdruck, keine Nummer, keine Id", async () => {
  const { numbers, elRead } = mischfall();
  const { logger, laeuft } = lauf({ store: fakeStore(numbers), elRead });
  await laeuft;
  const text = logger.text();
  assert.ok(text.includes("sweep fertig"), "Positiv-Kontrolle: der Lauf hat geloggt");
  assert.equal(text.includes(SIP_USER), false);
  assert.equal(text.includes(pfad.zugangsFingerabdruck(SIP_USER)), false);
  for (const eintrag of numbers) assert.equal(text.includes(eintrag.e164), false, "keine volle e164");
  assert.equal(text.includes("phnum_"), false);
  assert.equal(text.includes("num_"), false);
});

async function startFakeEl(body) {
  const zurueckgehalten = [];
  const empfangen = { anzahl: 0 };
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/convai/phone-numbers") {
      empfangen.anzahl += 1;
      zurueckgehalten.push(res);
      ereignisse.emit("aenderung");
      return;
    }
    res.writeHead(HTTP_NOT_FOUND).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    basis: `http://127.0.0.1:${server.address().port}`,
    empfangen,
    ereignisse,
    freigeben() {
      for (const res of zurueckgehalten.splice(0)) {
        res.writeHead(HTTP_OK, { "content-type": "application/json" }).end(JSON.stringify(body));
      }
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("IEX-A8-19: Spawn E2E - Dienst antwortet, waehrend der stuendliche Lauf auf den GET wartet, Ergebniszeile und Beleg danach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const sipUser = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INBOUND_SIP_USER;
  const fakeEl = await startFakeEl([
    {
      phone_number_id: "phnum_a8",
      phone_number: TELNYX_TEST_TENANT_NUMBER,
      assigned_agent: { agent_id: "agent_a8" },
      inbound_trunk: { has_auth_credentials: true, username: sipUser, allowed_numbers: [TELNYX_TEST_TENANT_NUMBER] },
    },
  ]);
  const seed = seedWithTelnyxNumber();
  seed.numbers[0].providerAgentPhoneNumberId = "phnum_a8";
  let srv;
  try {
    srv = await starteHermesAufTestdatenbank({
      env: {
        ELEVENLABS_INBOUND_ENABLED: "true",
        ELEVENLABS_INBOUND_TENANT_IDS: BOOTSTRAP,
        ...EL_INBOUND_ACCESS_BOOT_ENV,
        ELEVENLABS_API_KEY: "test",
        ELEVENLABS_API_BASE: fakeEl.basis,
        ELEVENLABS_AGENT_ID: "agent_a8",
      },
      seed,
    });
    const nummernpruefung = srv.hintergrund.starte("nummern-elevenlabs");
    nummernpruefung.catch(() => {});
    await srv.warteBis(t, () => fakeEl.empfangen.anzahl > 0, [fakeEl.ereignisse]);
    const health = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(health.status, HTTP_OK, "Dienst antwortet, waehrend der Anbieter-GET haengt");
    assert.equal(srv.stdout.includes("sweep fertig"), false);

    fakeEl.freigeben();
    await nummernpruefung;
    await srv.warteBis(t, () =>
      /\[el-trunk\] sweep fertig aktiv=1 belegt=1 repariert=0 abweichung=0 unbekannt=0 ohne_registrierung=0/.test(srv.stdout),
    );
    const fp = pfad.zugangsFingerabdruck(sipUser);
    const belegGespeichert = async () => {
      const { rows: [gespeichert] } = await srv.sql("SELECT el_inbound_trunk_zugang_fp FROM number WHERE id = $1", ["num_telnyx"]);
      return gespeichert.el_inbound_trunk_zugang_fp;
    };
    assert.equal(await belegGespeichert(), fp);
    assert.equal(srv.stdout.includes(sipUser), false);
    assert.equal(srv.stdout.includes(fp), false);
    assert.equal(srv.stdout.includes(TELNYX_TEST_TENANT_NUMBER), false);
  } finally {
    fakeEl.freigeben();
    await srv?.stop();
    await fakeEl.stop();
  }
});

const SCHREIB_FAELLE = [
  ["gesetzter Beleg", "trunkBelegSetzen", {}, () => passendeRegistrierung(didFuer(1))],
  [
    "geleerter Beleg",
    "trunkBelegLoeschen",
    { elInboundTrunkBelegtAt: T0_ISO, elInboundTrunkZugangFp: "fp_alt" },
    () => ({ phone_number: didFuer(1), inbound_trunk: null }),
  ],
];

for (const [label, methode, beleg_, antwort] of SCHREIB_FAELLE) {
  test(`IEX-A8-20: ${label} - der Sweep wartet auf das Schreiben des Speichers, bevor er fertig ist`, async () => {
    let geschrieben = false;
    const schreiben = new Promise((resolve) => setImmediate(resolve)).then(() => {
      geschrieben = true;
    });
    const store = fakeStore([nummer({ index: 1, ...beleg_ })], { [methode]: () => schreiben });
    const { laeuft } = lauf({ store, elRead: fakeElRead({ phnum_a8_1: antwort }) });
    await laeuft;
    assert.equal(geschrieben, true);
  });

  test(`IEX-A8-20: ${label} - scheitert das Schreiben des Speichers, gilt der Lauf als gescheitert, und der Fehlertext steht nicht im Protokoll`, async () => {
    const store = fakeStore([nummer({ index: 1, ...beleg_ })], { [methode]: async () => wirftGeheim() });
    const { logger, laeuft } = lauf({ store, elRead: fakeElRead({ phnum_a8_1: antwort }) });
    await assert.rejects(laeuft);
    assert.equal(logger.text().includes(GEHEIMER_FEHLERTEXT), false);
  });
}

test("IEX-A8-20: scheitert ein Schreiben, waehrend ein anderer Abruf noch laeuft, wird die andere Nummer trotzdem geprueft und beschrieben", async () => {
  const geschrieben = [];
  const store = fakeStore([nummer({ index: 1 }), nummer({ index: 2 })], {
    trunkBelegSetzen: async ({ tenantId, numberId }) => {
      if (numberId === "num_a8_1") wirftGeheim();
      geschrieben.push({ tenantId, numberId });
    },
  });
  const elRead = fakeElRead({
    phnum_a8_1: () => passendeRegistrierung(didFuer(1)),
    phnum_a8_2: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return passendeRegistrierung(didFuer(ZWEITE_NUMMER));
    },
  }, { listeOhneAngaben: true });
  await assert.rejects(lauf({ store, elRead }).laeuft);
  assert.deepEqual(geschrieben, [{ tenantId: "tenant_a8", numberId: "num_a8_2" }]);
});

const SWEEP_KUNDE = "tenant_a8";
const SWEEP_ANDERER = "tenant_a8_anderer";

async function sweepDatenbank() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  const instanzStarten = async () => {
    const store = makePgStore(runner);
    await store.init();
    return store;
  };
  await instanzStarten();
  const imMandanten = (mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  const mandant = async (id) => {
    await imMandanten(id);
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  };
  const aktiveNummer = async ({ id, tenantId, e164, registrierung }) => {
    await imMandanten(tenantId);
    await db.query(
      "INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)",
      [id, tenantId, e164, registrierung],
    );
  };
  const freigeben = async ({ id, tenantId }) => {
    await imMandanten(tenantId);
    await db.query("UPDATE number SET status = 'released', e164 = NULL WHERE id = $1", [id]);
  };
  return { instanzStarten, mandant, aktiveNummer, freigeben };
}

test("IEX-A8-16: der Sweep prueft die laut Datenbank aktiven Nummern, auch die einer anderen Instanz nach dem Start, und keine dort freigegebene", async () => {
  const db = await sweepDatenbank();
  await db.mandant(SWEEP_KUNDE);
  await db.mandant(SWEEP_ANDERER);
  await db.aktiveNummer({ id: "num_a8_alt", tenantId: SWEEP_KUNDE, e164: didFuer(1), registrierung: "phnum_a8_alt" });
  const b = await db.instanzStarten();

  await db.freigeben({ id: "num_a8_alt", tenantId: SWEEP_KUNDE });
  await db.aktiveNummer({ id: "num_a8_neu", tenantId: SWEEP_ANDERER, e164: didFuer(ZWEITE_NUMMER), registrierung: "phnum_a8_neu" });

  const elRead = fakeElRead({ phnum_a8_alt: () => passendeRegistrierung(didFuer(1)), phnum_a8_neu: () => passendeRegistrierung(didFuer(ZWEITE_NUMMER)) }, { listeOhneAngaben: true });
  const { laeuft } = lauf({ store: speicherBereiche(b).nummern, elRead });
  await laeuft;
  assert.deepEqual(elRead.abrufe, [LISTE, "phnum_a8_neu"], "geprueft wird genau die Nummer, die laut Datenbank aktiv ist");
});
