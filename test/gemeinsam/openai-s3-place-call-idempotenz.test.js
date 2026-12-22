import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { DOMESTIC_TEST_NUMBER, EL_OUTBOUND_BOOT_ENV, EL_OUTBOUND_CONFIG, seedState } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannMandantenUmgebung, vorspannSeedNummer } from "./vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, oeffneFassadeAufPglite, starteHermesAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "./pglite-bestand.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { makeTelnyxSigner, vorspannUmgebung } from "../anrufe/el-bein-attrappe.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { KONTINGENT_JE_TARIF, aboMitFreienMinuten, nutzungsereignisseNachgeladen } from "../helpers/freie-minuten.js";

const TARGET_A = "+4915112340001";
const TARGET_B = "+4915112340002";
const HTTP_OK = 200;
const HTTP_INTERNAL_ERROR = 500;
const HTTP_SERVICE_UNAVAILABLE = 503;
const EIN_DATENSATZ = 1;
const ZWEI_DATENSAETZE = 2;
const TENANT = "T";
const MANDANT_WURF_BEIM_ANLEGEN = "T_wurf_beim_anlegen";
const MANDANT_WURF_VOR_ANLEGEN = "T_wurf_vor_anlegen";
const MANDANTEN_TEIL_B = [TENANT, MANDANT_WURF_BEIM_ANLEGEN, MANDANT_WURF_VOR_ANLEGEN];
const VALID_TO = "+491711234567";
const OBJECTIVE = "Termin vereinbaren";
const WURF_MARKER = "e3-idempotenz-defekt";
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const VORSPANN_ENV = Object.freeze({
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
});

const post = (url, to) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE) }),
  });

test("A1: zwei gleichzeitige place_call auf dasselbe Ziel -> genau EIN Datensatz", async () => {
  const srv = await starteHermesAufPglite({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: VORSPANN_ENV,
  });
  try {
    const [r1, r2] = await Promise.all([post(srv.localUrl, TARGET_A), post(srv.localUrl, TARGET_A)]);
    assert.equal(r1.status, HTTP_OK);
    assert.equal(r2.status, HTTP_OK);
    const [b1, b2] = await Promise.all([r1.json(), r2.json()]);
    assert.equal(b1.callId, b2.callId, "beide Antworten nennen denselben Call");
    const dedupFlags = [b1.deduplicated, b2.deduplicated].sort();
    assert.deepEqual(dedupFlags, [false, true], "genau eine Antwort dedupliziert, genau eine nicht");
    assert.equal((await srv.leseSpeicher()).calls.length, 1, "es entstand genau EIN Anruf-Datensatz");
  } finally {
    await srv.stop();
  }
});

test("A2: sequenziell auf dasselbe Ziel WAEHREND der erste laeuft -> dedupliziert, kein zweiter Datensatz", async () => {
  const srv = await starteHermesAufPglite({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: VORSPANN_ENV,
  });
  try {
    const r1 = await post(srv.localUrl, TARGET_A);
    assert.equal(r1.status, HTTP_OK);
    const b1 = await r1.json();
    assert.equal(b1.deduplicated, false);

    const r2 = await post(srv.localUrl, TARGET_A);
    assert.equal(r2.status, HTTP_OK);
    const b2 = await r2.json();
    assert.equal(b2.deduplicated, true, "der zweite Aufruf ist dedupliziert");
    assert.equal(b2.callId, b1.callId, "derselbe callId wie der erste");
    assert.equal((await srv.leseSpeicher()).calls.length, 1);
  } finally {
    await srv.stop();
  }
});

test("A3: zwei gleichzeitige place_call auf VERSCHIEDENE Ziele -> zwei Datensaetze, kein Dedup", async () => {
  const srv = await starteHermesAufPglite({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: VORSPANN_ENV,
  });
  try {
    const [r1, r2] = await Promise.all([post(srv.localUrl, TARGET_A), post(srv.localUrl, TARGET_B)]);
    assert.equal(r1.status, HTTP_OK);
    assert.equal(r2.status, HTTP_OK);
    const [b1, b2] = await Promise.all([r1.json(), r2.json()]);
    assert.notEqual(b1.callId, b2.callId, "verschiedene Ziele erzeugen verschiedene Anrufe");
    assert.equal(b1.deduplicated, false);
    assert.equal(b2.deduplicated, false);
    assert.equal((await srv.leseSpeicher()).calls.length, ZWEI_DATENSAETZE, "Ziel-Isolation: beide Datensaetze entstehen");
  } finally {
    await srv.stop();
  }
});

test("A4: ein beendeter (nicht mehr aktiver) Anruf sperrt das Ziel NICHT - Positiv-Kontrolle des Fensters", async () => {
  const anbieter = await starteAttrappe((req, res) => {
    req.resume();
    if (!req.url.startsWith(TTS_PFAD)) return req.socket.destroy();
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    res.end(Buffer.alloc(AUDIO_BYTES, 1));
  });
  const srv = await starteHermesAufPglite({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "s3" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ALLOWED_COUNTRY_CODES: "*",
    },
  });
  try {
    const r1 = await post(srv.localUrl, TARGET_A);
    assert.equal(r1.status, HTTP_INTERNAL_ERROR, "Offline-Originate scheitert -> 500, Datensatz wird 'failed'");
    assert.equal((await srv.leseSpeicher()).calls.length, EIN_DATENSATZ, "der erste Datensatz entsteht");
    const [ersterAnruf] = (await srv.leseSpeicher()).calls;
    assert.equal(ersterAnruf.status, "failed", "der Offline-Originate beendet ihn sofort");

    const r2 = await post(srv.localUrl, TARGET_A);
    assert.equal(r2.status, HTTP_INTERNAL_ERROR);
    assert.equal((await srv.leseSpeicher()).calls.length, ZWEI_DATENSAETZE, "ein zweiter, eigener Datensatz entsteht");
  } finally {
    await srv.stop();
    await anbieter.close();
  }
});

const { speicher: speicherTeilB, db: datenbankTeilB } = await oeffneFassadeAufPglite();
await saeeBestand(datenbankTeilB, seedState({ tenants: MANDANTEN_TEIL_B.map((id) => ({ id, status: "active" })) }));
await speicherTeilB.zustandNachladen();

function kettenStoreTeilB(speicher, tenant, overrides = {}) {
  return mitSperreGelesen({
    ...speicher,
    countOutboundCallsSince: () => 0,
    kunde: async () => ({
      ownerName: "Alice",
      firstName: "Alice",
      country: "DE",
      privateNumber: null,
      profile: { unrestricted: true, allowedCountryCodes: null, maxCallsPerHour: null, allowedNumbers: [], allowConsult: false, allowLookup: false },
      settings: { allowResearch: false },
    }),
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({
      numbers: [vorspannSeedNummer({ tenantId: tenant, nummer: "+491700000000", registrierung: "phnum_s3" })],
      usageEvents: [],
    }),
    aktiveNummerVon: async (tenantId) =>
      tenantId === tenant ? vorspannSeedNummer({ tenantId, nummer: "+491700000000", registrierung: "phnum_s3" }) : null,
    numberRecordByE164: async (e164) => ({ e164, tenantId: tenant, providerAgentPhoneNumberId: "phnum_s3" }),
    kycReached: () => true,
    tenantContext: () => ({ ownerName: "Alice", settings: { allowResearch: false } }),
    resolveProfile: () => ({
      unrestricted: true,
      allowedCountryCodes: null,
      maxCallsPerHour: null,
      allowedNumbers: [],
      allowConsult: false,
      allowLookup: false,
    }),
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => aboMitFreienMinuten(),
    nutzungsereignisseNachladen: nutzungsereignisseNachgeladen,
    budgetExceeded: () => false,
    tenantBudgetSnapshot: () => ({ capCents: 1000000, spentCents: 0, remainingCents: 1000000 }),
    reserveExceedsBudget: () => false,
    claimPlatformSpendWarning: () => null,
    ...overrides,
  });
}

function zaehlenderStore(basis, werfendeQuelle = null) {
  const aufrufe = new Map();
  const store = {};
  for (const [name, fn] of Object.entries(basis)) {
    if (typeof fn !== "function") {
      store[name] = fn;
      continue;
    }
    store[name] = (...args) => {
      aufrufe.set(name, (aufrufe.get(name) || 0) + 1);
      if (name === werfendeQuelle) throw new Error(`${WURF_MARKER} quelle=${name}`);
      return fn.apply(basis, args);
    };
  }
  return { store, aufrufe };
}

function testConfig(overrides = {}) {
  return withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    minutenJeTarif: KONTINGENT_JE_TARIF,
    multiTenant: false,
    diagnosticRetentionDays: 0,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    ...vorspannKonfig(MANDANTEN_TEIL_B, EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
    ...overrides,
  });
}

async function postCallTeilB({ store, config, tenant = TENANT, audit = () => {} }) {
  let wahlversuche = 0;
  const { makeOutboundGates } = await import("../../src/telephony/outbound-gates.ts");
  const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");
  const { gates: outboundGates, callQuotaDenial } = makeOutboundGates({
    store,
    config,
    requestTenant: () => tenant,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    audit,
  });
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store,
      leitungsplaetze: store.makeLeitungsplaetze(),
      config,
      audit,
      outboundGates,
      callQuotaDenial,
      voiceControl: () => ({
        originateCall: async () => {
          wahlversuche += 1;
          return { sid: "sid_idempotenz" };
        },
      }),
      originateElevenLabsCall: async () => {
        wahlversuche += 1;
      },
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: {
        requestTenant: () => tenant,
        requireTenant: () => tenant,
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
      body: JSON.stringify({ to: VALID_TO, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE) }),
    });
    return { status: res.status, body: await res.json(), wahlversuche };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function mitWurfBeimAnlegen(tenant, run) {
  await datenbankTeilB.exec(`
    CREATE FUNCTION anlegen_wirft() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION '${WURF_MARKER} quelle=call'; END $$;
    CREATE TRIGGER anlegen_wirft BEFORE INSERT ON call FOR EACH ROW
      WHEN (NEW.tenant_id = '${tenant}') EXECUTE FUNCTION anlegen_wirft();
  `);
  try {
    return await run();
  } finally {
    await datenbankTeilB.exec("DROP TRIGGER anlegen_wirft ON call; DROP FUNCTION anlegen_wirft();");
  }
}

test("B2: das Schreiben des Anrufs wirft (Wurf NACH der Gate-Kette) -> 503, kein Wahlversuch, kein Leak", async () => {
  process.env.PRECALL_BRIEFING_ENABLED = "false";
  process.env.ASSISTANT_CONTEXT_ENABLED = "false";
  process.env.IN_CALL_CONSULT_ENABLED = "false";
  process.env.CONSULT_ENABLED = "false";
  process.env.METRICS_ENABLED = "false";

  const rejectionListener = (err) => {
    throw new Error(`unhandledRejection waehrend B2: ${err?.message}`);
  };
  process.on("unhandledRejection", rejectionListener);
  try {
    const store = kettenStoreTeilB(speicherTeilB, MANDANT_WURF_BEIM_ANLEGEN);
    const ergebnis = await mitWurfBeimAnlegen(MANDANT_WURF_BEIM_ANLEGEN, () =>
      postCallTeilB({ store, config: testConfig(), tenant: MANDANT_WURF_BEIM_ANLEGEN }),
    );

    assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(ergebnis.body, { error: "call_not_created" }, "die Antwort nennt das gescheiterte Anlegen");
    assert.equal(ergebnis.wahlversuche, 0, "es wurde nicht gewaehlt");
    assert.ok(
      !JSON.stringify(ergebnis.body).includes(WURF_MARKER),
      "die Antwort traegt kein Innenleben des Wurfs",
    );
    const { rows } = await datenbankTeilB.query("SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1", [MANDANT_WURF_BEIM_ANLEGEN]);
    assert.equal(rows[0].anzahl, 0, "es blieb kein Anruf-Datensatz stehen");
  } finally {
    process.off("unhandledRejection", rejectionListener);
  }
});

test("B3: ein Werfer VOR createCall (der Kunde ist nicht lesbar) -> 503", async () => {
  process.env.PRECALL_BRIEFING_ENABLED = "false";
  process.env.ASSISTANT_CONTEXT_ENABLED = "false";
  process.env.IN_CALL_CONSULT_ENABLED = "false";
  process.env.CONSULT_ENABLED = "false";
  process.env.METRICS_ENABLED = "false";

  const speicher = speicherTeilB;
  const basis = kettenStoreTeilB(speicher, MANDANT_WURF_VOR_ANLEGEN);
  const { store } = zaehlenderStore(basis, "kunde");
  const ergebnis = await postCallTeilB({ store, config: testConfig(), tenant: MANDANT_WURF_VOR_ANLEGEN });

  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(ergebnis.wahlversuche, 0);
});
