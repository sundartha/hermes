import { LEITUNGSPLATZ_ENTSCHEIDUNG, WARTENDE_GESAMT } from "../../src/store.js";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, seedState, EL_OUTBOUND_CONFIG } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, makePgTestStore, oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const TENANT = "T";
const HTTP_SERVICE_UNAVAILABLE = 503;
const FROM = "+491700000000";
const ANRUFE_SQL = "SELECT id FROM call ORDER BY started_at, id";
const WARTEPLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  VALUES ($1, 'warteschlange', $2, now() + interval '1 hour', 'wartend')`;

let makeCallRoutes;

schalteNebenkanaeleAb();
const { speicher, db } = await oeffneFassadeAufPglite();
await saeeBestand(db, seedState({}));
await speicher.zustandNachladen();

before(async () => {
  ({ makeCallRoutes } = await import("../../src/routes/api-calls.ts"));
});

async function baueStore(protokoll) {
  const { store: echt, db: datenbank } = await makePgTestStore();
  await legeMandantAn(echt, TENANT);
  const nummer = (e164) => ({ e164, tenantId: TENANT, providerAgentPhoneNumberId: "phnum_einr" });
  const frei = { unrestricted: true, allowedCountryCodes: null, maxCallsPerHour: null, allowedNumbers: [], allowConsult: false, allowLookup: false };
  const basis = {
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({ numbers: [vorspannSeedNummer({ tenantId: TENANT, nummer: FROM, registrierung: "phnum_einr" })] }),
    numberRecordByE164: async (e164) => nummer(e164),
    kycReached: () => true,
    tenantContext: () => ({ ownerName: "Alice", settings: { allowResearch: false } }),
    resolveProfile: () => frei,
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => ({}),
    planMinutesExceeded: () => false,
    budgetExceeded: () => false,
    tryReserveOutboundBudget: () => true,
    tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 350, remainingCents: 650 }),
    reserveExceedsBudget: () => true,
    claimPlatformSpendWarning: () => null,
    activeCallsFor: () => [],
    activeCallsForSql: async () => [],
    releaseOutboundReserveCents: () => true,
    recordCostProfile: () => {},
    leseCall: async (id) => protokoll.angelegt.find((call) => call.id === id) ?? null,
    getCall: (id) => protokoll.angelegt.find((call) => call.id === id) ?? null,
    anrufpauseGelesen: async () => false,
    recordFailureReason: (callId, grund) => protokoll.gruende.push([callId, grund]),
    endCallRecord: () => {},
    save: () => {},
  };
  return { store: mitSperreGelesen(Object.assign(echt, basis)), datenbank };
}

async function belegeWarteplaetze(datenbank, warteplatz) {
  if (warteplatz !== LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL) return;
  for (let index = 0; index < WARTENDE_GESAMT; index += 1) await datenbank.query(WARTEPLATZ_SQL, [`wartet_${index}`, `t_wartet_${index}`]);
}

async function angelegteAnrufe(store, datenbank) {
  const { rows } = await datenbank.query(ANRUFE_SQL);
  return Promise.all(rows.map((zeile) => store.leseCallUngebunden(zeile.id)));
}

async function postBeiVollerPlattformOhneWarteschlange(sprache, warteplatz = LEITUNGSPLATZ_ENTSCHEIDUNG.FREI) {
  const protokoll = { angelegt: [], gruende: [], eingereiht: 0 };
  const attrappe = vorspannDiAttrappe();
  const voll = LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL;
  const { store, datenbank } = await baueStore(protokoll);
  await belegeWarteplaetze(datenbank, warteplatz);
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze: {
        pruefenAusgehend: async () => voll,
        belegenAusgehend: async () => ({ entscheidung: voll }),
        belegenWartend: async () => LEITUNGSPLATZ_ENTSCHEIDUNG.FREI,
        freigeben: () => {},
      },
      config: withConfigNamespaces({
        outboundFrozen: false,
        assistantContextEnabled: false,
        paymentEnabled: false,
        platformSpendCapCents: 800,
        allowedCountryCodes: ["+49"],
        maxCallsPerHour: 100,
        perTargetWindowMs: 3600000,
        perTargetCallCap: 100,
        multiTenant: false,
        diagnosticRetentionDays: 0,
        ownerSelfCallEnabled: false,
        ownerSelfCallTenantIds: [],
        ...vorspannKonfig([TENANT], EL_OUTBOUND_CONFIG),
        telnyxAssistant: { enabled: false },
        telnyxElevenLabs: {},
        voiceEngine: "budget",
        publicUrl: "http://127.0.0.1:1",
      }),
      audit: () => {},
      outboundGates: [
        {
          name: "kontext",
          run: (ctx) =>
            Object.assign(ctx, {
              tenantId: TENANT,
              requestedBy: "owner",
              fromNumber: FROM,
              outboundProvider: "telnyx",
              numberRecord: nummerRecord(),
              maxDur: 300,
              reserveCents: 100,
              context: null,
            }) && null,
        },
      ],
      callQuotaDenial: async () => null,
      voiceControl: () => ({}),
      terminateAndBillCall: async ({ persistEnd, bill }) => {
        await persistEnd();
        await bill();
      },
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      anrufstart: {
        einreihen: async () => {
          protokoll.eingereiht += 1;
          return false;
        },
      },
      tenant: { requestTenant: () => TENANT, requireTenant: () => TENANT, tenantOwnsCall: () => true },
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
      body: JSON.stringify({ to: "+491711234567", objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren", sprache), language: sprache }),
    });
    const body = await res.json();
    protokoll.angelegt.push(...(await angelegteAnrufe(store, datenbank)));
    return { status: res.status, body, wahlversuche: attrappe.gewaehlt.length, protokoll };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function nummerRecord() {
  return { e164: FROM, tenantId: TENANT, providerAgentPhoneNumberId: "phnum_einr" };
}

const WARTESCHLANGE_KENNUNG = "queue_unavailable";
const ERWARTET = [
  ["Warteschlange nicht erreichbar, Tenant en: Kennung queue_unavailable ohne Wahl und ohne Kosten", "en", WARTESCHLANGE_KENNUNG],
  ["Warteschlange nicht erreichbar, Tenant fr: Kennung queue_unavailable ohne Wahl und ohne Kosten", "fr", WARTESCHLANGE_KENNUNG],
  ["Warteschlange nicht erreichbar, Tenant de: Kennung queue_unavailable ohne Wahl und ohne Kosten", "de", WARTESCHLANGE_KENNUNG],
];

for (const [name, sprache, kennung] of ERWARTET)
  test(name, async (t) => {
    t.mock.method(console, "error", () => {});
    const ergebnis = await postBeiVollerPlattformOhneWarteschlange(sprache);
    assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE);
    assert.equal(ergebnis.body.error, kennung, "error ist in jeder Startsprache die Kennung queue_unavailable, kein Satz");
    assert.equal(ergebnis.wahlversuche, 0);
    const [angelegt] = ergebnis.protokoll.angelegt;
    assert.deepEqual(ergebnis.protokoll.gruende, [[angelegt.id, "not-placed:warteschlange"]]);
  });

test("Warteschlange voll, Tenant en: 503 mit der Kennung ausgelastet, ohne Wahl und ohne Einreihen", async (t) => {
  t.mock.method(console, "error", () => {});
  const ergebnis = await postBeiVollerPlattformOhneWarteschlange("en", LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL);
  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(
    ergebnis.body.error,
    "ausgelastet",
    "bei voller Warteschlange ist error die Kennung ausgelastet, kein Satz",
  );
  assert.equal(ergebnis.wahlversuche, 0);
  assert.equal(ergebnis.protokoll.eingereiht, 0);
});
