import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, EL_OUTBOUND_CONFIG, seedState } from "../helpers.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, liestNur, speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { EL_BEIN_SQL } from "./vorspann-zwei-instanzen-hilfen.js";
import { ZEITGRENZE_MS, auflegenJeBein, mitLaufenderElWahl } from "./waehrend-el-wahl-hilfen.js";

const TENANT = "T";
const OBJECTIVE = "Termin vereinbaren";
const OPENING_SENTENCE = "Es geht um Folgendes: Termin vereinbaren.";
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_FORBIDDEN = 403;
const WURF_MARKER = "interner-datenquellen-defekt";

const NUMMERN_BEREICH = 10_000_000;

schalteNebenkanaeleAb();
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(db, seedState({ tenants: [{ id: TENANT, status: "active" }] }));
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");
const { makeOutboundGates, GATE_ERROR_GRUND } = await import("../../src/anrufe/eingang.ts");

let nummernZaehler = 0;
const naechstesZiel = () => `+49171${String((nummernZaehler += 1) % NUMMERN_BEREICH).padStart(7, "0")}`;

const OFFENES_PROFIL = Object.freeze({
  unrestricted: true,
  allowedCountryCodes: null,
  maxCallsPerHour: null,
  allowedNumbers: [],
  allowConsult: false,
});

function kettenStore(overrides = {}) {
  return {
    kunde: async () => ({ ownerName: "Alice", firstName: "Alice", country: "DE", privateNumber: null, profile: OFFENES_PROFIL }),
    anrufpauseGelesen: async () => false,
    aktiveNummerVon: async (tenantId) => vorspannSeedNummer({ tenantId, nummer: "+491700000000", registrierung: "phnum_secp6" }),
    kycReached: () => true,
    ...overrides,
  };
}

function testConfig() {
  return withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    multiTenant: false,
    ...vorspannKonfig([TENANT], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
    minutenJeTarif: KONTINGENT_JE_TARIF,
  });
}

async function postCall({ store, audit }) {
  const config = testConfig();
  const attrappe = vorspannDiAttrappe();
  const voiceControl = () => ({});
  const to = naechstesZiel();
  const { gates: outboundGates, callQuotaDenial } = makeOutboundGates({
    store,
    config,
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    meldePreislisteAusfall: () => {},
    audit,
  });
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze: speicher.leitungsplaetze,
      config,
      audit,
      outboundGates,
      callQuotaDenial,
      voiceControl,
      auflegen: auflegenUeber(voiceControl),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: {
        requestTenant: () => TENANT,
        requireTenant: () => TENANT,
        tenantOwnsCall: () => true,
      },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: OPENING_SENTENCE }),
    });
    return { status: res.status, body: await res.json(), wahlversuche: attrappe.gewaehlt.length };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("SEC-P6-5: wirft audit() selbst, wird die Ablehnung trotzdem zugestellt", async () => {
  const store = mitSperreGelesen(kettenStore({ kycReached: () => false }));
  const { status, body, wahlversuche } = await postCall({
    store,
    audit: () => {
      throw new Error(WURF_MARKER);
    },
  });
  assert.equal(status, HTTP_FORBIDDEN, "die Ablehnung des kyc-Gates bleibt eine 403");
  assert.ok(body.error);
  assert.equal(wahlversuche, 0);
});

test("SEC-P6-6: der Fehlerpfad ist als gate_error auditiert und nennt kein Innenleben", async () => {
  const zeilen = [];
  const store = mitSperreGelesen(
    kettenStore({
      kunde: async () => {
        throw new Error(`${WURF_MARKER} quelle=kunde`);
      },
    }),
  );
  const { status, body } = await postCall({
    store,
    audit: (event, _req, detail) => zeilen.push(`${event} ${detail}`),
  });
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
  const zeile = zeilen.find((kandidat) => kandidat.includes(`grund=${GATE_ERROR_GRUND}`));
  assert.ok(zeile, `keine Audit-Zeile mit grund=${GATE_ERROR_GRUND}: ${zeilen.join(" | ")}`);
  assert.ok(zeile.includes("gate=kunde_lesen"), `die Zeile nennt das gescheiterte Gate nicht: ${zeile}`);
  const antwort = JSON.stringify(body);
  assert.ok(!antwort.includes(WURF_MARKER), "die Antwort traegt die Meldung des Wurfs");
  assert.ok(!antwort.includes("kunde"), "die Antwort traegt einen internen Namen");
});

const ANBIETERFEHLER = { status: 502, koerper: { error: "provider_rejected", providerStatus: 500 } };

test("8909: scheitert die Wahl und laesst sich das Ende des Anrufs nicht speichern, werden trotzdem beide offenen Leitungen genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitLaufenderElWahl(t, { angerufenerBekannt: false }, async ({ sql, callId, elAntwort, startScheitert, warten, pfade }) => {
    elAntwort.oeffne();
    await warten(t, async () => (await sql(EL_BEIN_SQL, [callId])).rows[0].el_call_control_id === elVon(callId));
    const stoerung = await stoereDatenbank(t, sql, speichernDesEndes(callId));

    await startScheitert();
    await warten(t, () => auflegenJeBein(pfade)[calleeVon(callId)] && auflegenJeBein(pfade)[elVon(callId)]);
    await stoerung.beheben();

    assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1, [elVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
  });
});

test("8909: scheitert die Wahl und laesst sich der Anruf danach einmal nicht lesen, wird die Leitung des Angerufenen trotzdem genau einmal aufgelegt und der Kunde erfaehrt den Anbieterfehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitLaufenderElWahl(t, { angerufenerBekannt: false }, async ({ sql, callId, startScheitert, warten, pfade }) => {
    const lesen = lesenDesAnrufs(callId);
    const stoerung = await stoereDatenbank(t, sql, { ...lesen, wenn: `${lesen.wenn} AND ${liestNur("call")}`, hoechstens: 1 });

    const antwort = await startScheitert();
    await warten(t, () => auflegenJeBein(pfade)[calleeVon(callId)]);
    await stoerung.beheben();

    assert.deepEqual(auflegenJeBein(pfade), { [calleeVon(callId)]: 1 }, "Auflegebefehle an den Anbieter je Leitung");
    assert.deepEqual(antwort, ANBIETERFEHLER);
  });
});

test("8909: scheitert nach der Wahl auch das Auflegen, erfaehrt der Kunde den Anbieterfehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitLaufenderElWahl(t, { angerufenerBekannt: false }, async ({ callId, attrappe, startScheitert, warten, pfade }) => {
    attrappe.lehneAuflegenAb(calleeVon(callId));

    const antwort = await startScheitert();
    await warten(t, () => auflegenJeBein(pfade)[calleeVon(callId)]);

    assert.deepEqual(antwort, ANBIETERFEHLER);
  });
});
