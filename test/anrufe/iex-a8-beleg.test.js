import { test, before } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import {
  EL_INBOUND_ACCESS_BOOT_ENV,
  TELNYX_TEST_TENANT_NUMBER,
  seedWithTelnyxNumber,
} from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { testdatenbankAlsRolleOhneSuperuser, speicherMitNummern, starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { ohne as ohneFeld } from "../gemeinsam/umgebung.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";

let beleg, ops, findNumber, makePgStore, speicherBereiche, NUMBER_STATUS, BOOTSTRAP, pfad;

before(async () => {
  beleg = await import("../../src/nummern/eingang.ts");
  pfad = await import("../../src/begriffe/inbound-path-decision.ts");
  ops = await import("../../src/store/state-ops.js");
  ({ findNumber } = await import("../../src/begriffe/eingang.ts"));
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
const ZAHL_STATT_STRING = 42;
const ZEIT_ANZAHL = 6;
const ZEITGRENZE_MS = 120_000;
const FREMDE_DID = "+493000009999";
const ZWEITE_NUMMER = 2;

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

function fakeStore(numbers) {
  const state = { ...ops.makeDefaultState(), numbers, numberAssignments: [], provisioningJobs: [] };
  return {
    aktiveNummern: async () => state.numbers.filter(({ status }) => status === NUMBER_STATUS.ACTIVE),
    async trunkBelegSetzen({ numberId, nowIso, zugangFp }) {
      const nummer = findNumber(state, numberId);
      const schonBelegt = nummer?.elInboundTrunkBelegtAt && nummer.elInboundTrunkZugangFp === zugangFp;
      if (nummer?.status === NUMBER_STATUS.ACTIVE && !schonBelegt)
        Object.assign(nummer, { elInboundTrunkBelegtAt: nowIso, elInboundTrunkZugangFp: zugangFp });
    },
    async trunkBelegLoeschen({ numberId }) {
      const nummer = findNumber(state, numberId);
      delete nummer.elInboundTrunkBelegtAt;
      delete nummer.elInboundTrunkZugangFp;
    },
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

test("IEX-A8-1: der Fingerabdruck eines Zugangs bleibt gleich, verraet den Zugang nicht und unterscheidet Zugaenge; ohne Zugang gibt es keinen", () => {
  const fp = pfad.zugangsFingerabdruck(SIP_USER);
  assert.equal(pfad.zugangsFingerabdruck(SIP_USER), fp);
  assert.notEqual(pfad.zugangsFingerabdruck(SIP_USER_ANDERS), fp);
  assert.equal(fp.includes(SIP_USER), false, `der Fingerabdruck enthaelt den Zugang: ${fp}`);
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

const FREMDER_ZUGANG_BELEGT = { belegtAt: T1_ISO, zugangFp: "fp_alt" };
const OHNE_BELEG = { belegtAt: null, zugangFp: null };

async function sweepSpeicher(nummern) {
  const { store, db } = await speicherMitNummern({
    numbers: nummern.map(({ id, index, beleg: vorhandener = OHNE_BELEG, ...rest }) => ({
      ...nummer({ index, ...rest }),
      id,
      tenantId: `tenant_${id}`,
      providerNumberId: `ext_${id}`,
      ...(vorhandener.belegtAt ? { elInboundTrunkBelegtAt: vorhandener.belegtAt, elInboundTrunkZugangFp: vorhandener.zugangFp } : {}),
    })),
  });
  const belege = async () => {
    const { rows } = await db.query("SELECT id, el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp FROM number ORDER BY id");
    return Object.fromEntries(rows.map((zeile) => [zeile.id, {
      belegtAt: zeile.el_inbound_trunk_belegt_at && new Date(zeile.el_inbound_trunk_belegt_at).toISOString(),
      zugangFp: zeile.el_inbound_trunk_zugang_fp,
    }]));
  };
  return { nummern: speicherBereiche(store).nummern, belege, sql: (text, werte) => db.query(text, werte) };
}

test("IEX-A8-11: der Lauf belegt eine passende Leitung, entfernt den Beleg einer beim Anbieter fehlenden und laesst ihn stehen, wenn der Anbieter nicht antwortet", async () => {
  const { nummern, belege } = await sweepSpeicher([
    { id: "passt", index: 1 },
    { id: "fehlt_beim_anbieter", index: 2, beleg: FREMDER_ZUGANG_BELEGT },
    { id: "anbieter_drosselt", index: 3, beleg: FREMDER_ZUGANG_BELEGT },
    { id: "ohne_registrierung", index: 4, registrierungsId: null },
    { id: "in_einrichtung", index: 5, status: NUMBER_STATUS.PROVISIONING },
  ]);
  const elRead = fakeElRead({
    phnum_a8_1: () => passendeRegistrierung(didFuer(1)),
    phnum_a8_2: () => Promise.reject(anbieterFehler(HTTP_NOT_FOUND)),
    phnum_a8_3: () => Promise.reject(anbieterFehler(HTTP_TOO_MANY)),
    phnum_a8_5: () => passendeRegistrierung(didFuer(5)),
  });

  await lauf({ store: nummern, elRead }).laeuft;

  assert.deepEqual(await belege(), {
    passt: { belegtAt: T0_ISO, zugangFp: pfad.zugangsFingerabdruck(SIP_USER) },
    fehlt_beim_anbieter: OHNE_BELEG,
    anbieter_drosselt: FREMDER_ZUGANG_BELEGT,
    ohne_registrierung: OHNE_BELEG,
    in_einrichtung: OHNE_BELEG,
  });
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

test("IEX-A8-13: ohne vollstaendigen Zugang fragt der Lauf den Anbieter nicht und laesst vorhandene Belege stehen", async () => {
  const { nummern, belege } = await sweepSpeicher([{ id: "belegt", index: 1, beleg: FREMDER_ZUGANG_BELEGT }]);
  const elRead = fakeElRead({ phnum_a8_1: () => Promise.reject(anbieterFehler(HTTP_NOT_FOUND)) });
  await lauf({ store: nummern, elRead, config: sweepConfig({ sipPassword: "kurz" }) }).laeuft;
  assert.deepEqual(elRead.abrufe, []);
  assert.deepEqual(await belege(), { belegt: FREMDER_ZUGANG_BELEGT });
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

test("IEX-A8-19: der Dienst antwortet, waehrend der stuendliche Lauf auf ElevenLabs wartet; danach steht der Beleg, und das Protokoll nennt weder Zugang noch Nummer", { timeout: ZEITGRENZE_MS }, async (t) => {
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
    const belegGespeichert = async () => {
      const { rows: [gespeichert] } = await srv.sql("SELECT el_inbound_trunk_zugang_fp FROM number WHERE id = $1", ["num_telnyx"]);
      return gespeichert.el_inbound_trunk_zugang_fp;
    };
    const nummernpruefung = srv.hintergrund.starte("nummern-elevenlabs");
    nummernpruefung.catch(() => {});
    await srv.warteBis(t, () => fakeEl.empfangen.anzahl > 0, [fakeEl.ereignisse]);
    const health = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(health.status, HTTP_OK, "Dienst antwortet, waehrend der Anbieter-GET haengt");
    assert.equal(await belegGespeichert(), null, "vor der Antwort von ElevenLabs gibt es keinen Beleg");

    fakeEl.freigeben();
    await nummernpruefung;
    const fp = pfad.zugangsFingerabdruck(sipUser);
    assert.equal(await belegGespeichert(), fp);
    await srv.stop();
    assert.equal(srv.stdout.includes(sipUser), false);
    assert.equal(srv.stdout.includes(fp), false);
    assert.equal(srv.stdout.includes(TELNYX_TEST_TENANT_NUMBER), false);
  } finally {
    fakeEl.freigeben();
    await srv?.stop();
    await fakeEl.stop();
  }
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
  return { instanzStarten, mandant, aktiveNummer, freigeben, sql: (text, werte) => db.query(text, werte) };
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

test("IEX-A8-14: scheitert das Lesen der aktiven Nummern, gilt der Lauf als gescheitert, fragt den Anbieter nicht und schreibt den Fehlertext nicht ins Protokoll", async (t) => {
  const db = await sweepDatenbank();
  await db.mandant(SWEEP_KUNDE);
  await db.aktiveNummer({ id: "num_a8_unlesbar", tenantId: SWEEP_KUNDE, e164: didFuer(1), registrierung: "phnum_a8_1" });
  const store = await db.instanzStarten();
  const stoerung = await stoereDatenbank(t, db.sql, { tabelle: "number", bei: "lesen" });
  const elRead = fakeElRead({ phnum_a8_1: () => passendeRegistrierung(didFuer(1)) });
  const { logger, laeuft } = lauf({ store: speicherBereiche(store).nummern, elRead });
  await assert.rejects(laeuft);
  await stoerung.beheben();
  assert.deepEqual(elRead.abrufe, []);
  assert.equal(logger.text().includes(stoerung.meldung), false, logger.text());
});

test("IEX-A8-20: laesst sich ein Beleg nicht entfernen, gilt der Lauf als gescheitert, und der Fehlertext steht nicht im Protokoll", async (t) => {
  const { nummern, belege, sql } = await sweepSpeicher([{ id: "nicht_zu_leeren", index: 1, beleg: FREMDER_ZUGANG_BELEGT }]);
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "number", bei: "UPDATE", wenn: "NEW.el_inbound_trunk_belegt_at IS NULL" });
  const elRead = fakeElRead({ phnum_a8_1: () => ({ phone_number: didFuer(1), inbound_trunk: null }) });
  const { logger, laeuft } = lauf({ store: nummern, elRead });
  await assert.rejects(laeuft);
  await stoerung.beheben();
  assert.deepEqual(await belege(), { nicht_zu_leeren: FREMDER_ZUGANG_BELEGT });
  assert.equal(logger.text().includes(stoerung.meldung), false, logger.text());
});

test("IEX-A8-20: scheitert der Beleg der ersten Nummer, bekommen alle uebrigen Nummern ihren Beleg", async (t) => {
  const { nummern, belege, sql } = await sweepSpeicher([
    { id: "a_gestoert", index: 1 },
    { id: "b_gleichzeitig", index: 2 },
    { id: "c_danach", index: 3 },
    { id: "d_danach", index: 4 },
  ]);
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "number", bei: "UPDATE", wenn: "NEW.id = 'a_gestoert'" });
  const elRead = fakeElRead({
    phnum_a8_1: () => passendeRegistrierung(didFuer(1)),
    phnum_a8_2: () => passendeRegistrierung(didFuer(2)),
    phnum_a8_3: () => passendeRegistrierung(didFuer(3)),
    phnum_a8_4: () => passendeRegistrierung(didFuer(4)),
  });
  await assert.rejects(lauf({ store: nummern, elRead }).laeuft);
  await stoerung.beheben();
  const belegt = { belegtAt: T0_ISO, zugangFp: pfad.zugangsFingerabdruck(SIP_USER) };
  assert.deepEqual(await belege(), { a_gestoert: OHNE_BELEG, b_gleichzeitig: belegt, c_danach: belegt, d_danach: belegt });
});
