import { AUSGEHEND_JE_KUNDE, LEITUNGSPLATZ_ENTSCHEIDUNG, makePostgresLeitungsplaetze } from "../../src/store/eingang.js";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, seedState, EL_OUTBOUND_CONFIG } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, makePgTestStore, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const TENANT = "T";
const VALID_TO = "+491711234567";
const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_TOO_MANY = 429;
const FREMD = "t_fremd";
const ANRUFE_SQL = "SELECT id FROM call ORDER BY started_at, id";
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  VALUES ($1, 'elevenlabs', $2, now() + interval '1 hour', 'ausgehend')`;
const ALLE_LEITUNGEN_FREI_SQL = "DELETE FROM leitungsplatz WHERE richtung = 'ausgehend'";

let makeCallRoutes;

schalteNebenkanaeleAb();
const { db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(db, seedState({}));

before(async () => {
  ({ makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts"));
});

async function baueStore(protokoll) {
  const { store: echt, db: datenbank, runner } = await makePgTestStore();
  await legeMandantAn(echt, TENANT);
  const beendeInDatenbank = echt.beendeAnrufEinmal;
  const basis = {
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({
      numbers: [vorspannSeedNummer({ tenantId: TENANT, nummer: "+491700000000", registrierung: "phnum_einr" })],
    }),
    numberRecordByE164: async (e164) => ({ e164, tenantId: TENANT, providerAgentPhoneNumberId: "phnum_einr" }),
    kycReached: () => true,
    tenantContext: () => ({ ownerName: "Alice", settings: { allowResearch: false } }),
    resolveProfile: () => ({
      unrestricted: true,
      allowedCountryCodes: null,
      maxCallsPerHour: null,
      allowedNumbers: [],
      allowConsult: false,
    }),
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
    activeCallsForSql: async () => [],
    releaseOutboundReserveCents: () => true,
    recordCostProfile: () => {},
    recordCallControlId: (callId, callControlId) => {
      const call = protokoll.angelegt.find((eintrag) => eintrag.id === callId);
      if (call) call.callControlId = callControlId;
    },
    leseCall: async (callId) => protokoll.angelegt.find((call) => call.id === callId) ?? null,
    getCall: (callId) => protokoll.angelegt.find((call) => call.id === callId) ?? null,
    anrufpauseGelesen: async () => protokoll.pause,
    recordFailureReason: (callId, grund) => protokoll.gruende.push([callId, grund]),
    endCallRecord: (callId, status) => protokoll.enden.push([callId, status]),
    beendeAnrufEinmal: async (callId, ende) => {
      if (ende.grund) protokoll.gruende.push([callId, ende.grund]);
      protokoll.enden.push([callId, ende.status]);
      return beendeInDatenbank(callId, ende);
    },
    save: () => {},
  };
  return { store: mitSperreGelesen(Object.assign(echt, basis)), datenbank, leitungsplaetze: makePostgresLeitungsplaetze(runner) };
}

const TABELLE_BEI = {
  [LEITUNGSPLATZ_ENTSCHEIDUNG.FREI]: [],
  [LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL]: Array.from({ length: 6 }, (_, index) => [`${FREMD}_${index}`, FREMD]),
  [LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL]: Array.from({ length: AUSGEHEND_JE_KUNDE }, (_, index) => [`laufend_${index}`, TENANT]),
};

async function belegeTabelle(datenbank, entscheidung) {
  for (const zeile of TABELLE_BEI[entscheidung]) await datenbank.query(PLATZ_SQL, zeile);
}

async function angelegteAnrufe(store, datenbank) {
  const { rows } = await datenbank.query(ANRUFE_SQL);
  return Promise.all(rows.map((zeile) => store.leseCallUngebunden(zeile.id)));
}

function konfig() {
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
  });
}

const KONTEXT = Object.freeze({
  tenantId: TENANT,
  requestedBy: "owner",
  fromNumber: "+491700000000",
  outboundProvider: "telnyx",
  numberRecord: { e164: "+491700000000", tenantId: TENANT, providerAgentPhoneNumberId: "phnum_einr" },
  maxDur: 300,
  reserveCents: 100,
  context: null,
});

async function postBeiVollerPlattform({
  anrufstart,
  vorbereitung = () => {},
  entscheidung = LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL,
  belegenEntscheidung = entscheidung,
  gates = [],
  attrappe = vorspannDiAttrappe(),
  arm = { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
}) {
  const protokoll = { angelegt: [], gruende: [], enden: [], abgerechnet: [], pause: false };
  const { store, datenbank, leitungsplaetze } = await baueStore(protokoll);
  await belegeTabelle(datenbank, belegenEntscheidung);
  const config = konfig();
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze: { ...leitungsplaetze, pruefenAusgehend: async () => entscheidung },
      config,
      audit: () => {},
      outboundGates: [{ name: "kontext", run: (ctx) => Object.assign(ctx, KONTEXT) && null }, ...gates],
      callQuotaDenial: async () => null,
      voiceControl: () => ({}),
      terminateAndBillCall: async ({ persistEnd, bill }) => {
        await persistEnd();
        await bill();
      },
      hangUpAction: () => null,
      billThunk: (_finish, _store, callId) => () => protokoll.abgerechnet.push(callId),
      finishCall: () => {},
      arm,
      anrufstart,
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
      body: JSON.stringify({ to: VALID_TO, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") }),
    });
    const body = await res.json();
    protokoll.angelegt.push(...(await angelegteAnrufe(store, datenbank)));
    const ergebnis = { status: res.status, body, wahlversuche: attrappe.gewaehlt.length, gewaehlt: attrappe.gewaehlt, protokoll, config, store, datenbank };
    await vorbereitung(ergebnis);
    return ergebnis;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const FEHLSCHLAEGE = [
  { name: "keine Verdrahtung", anrufstart: undefined },
  { name: "einreihen liefert false", anrufstart: { einreihen: async () => false } },
  {
    name: "einreihen wirft",
    anrufstart: {
      einreihen: async () => {
        throw new Error("Warteschlange kaputt");
      },
    },
  },
];

for (const fall of FEHLSCHLAEGE)
  test(`Wartender Anruf: ${fall.name}, der Anruf endet mit 503, ohne Wahl und mit Grund not-placed:warteschlange`, async (t) => {
    t.mock.method(console, "error", () => {});
    const ergebnis = await postBeiVollerPlattform({ anrufstart: fall.anrufstart });
    const [angelegt] = ergebnis.protokoll.angelegt;
    const anrufId = angelegt.id;
    assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE);
    assert.equal(ergebnis.body.error, "queue_unavailable");
    assert.equal(ergebnis.wahlversuche, 0);
    assert.deepEqual(ergebnis.protokoll.gruende, [[anrufId, "not-placed:warteschlange"]]);
    assert.deepEqual(ergebnis.protokoll.enden, [[anrufId, "failed"]]);
    assert.deepEqual(ergebnis.protokoll.abgerechnet, [anrufId]);
  });

test("Wartender Anruf: bricht der Start ab (keine Call-Control-App), endet er mit not-placed:<Grund>, ohne Wahl, und der Auftrag meldet den Abbruch", async (t) => {
  t.mock.method(console, "log", () => {});
  let auftrag;
  const ergebnis = await postBeiVollerPlattform({
    anrufstart: {
      einreihen: async () => true,
      macheAuftrag: (abhaengigkeiten) => abhaengigkeiten,
      verdrahtung: { setzeHandler: (abhaengigkeiten) => (auftrag = abhaengigkeiten) },
    },
    vorbereitung: async ({ config }) => Object.assign(config.telephony, { telnyxCallControlAppId: "" }),
  });
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.body.status, "dialing");
  const [angelegt] = ergebnis.protokoll.angelegt;
  const anrufId = angelegt.id;
  await assert.rejects(auftrag.starte(ergebnis.protokoll.angelegt[0]), new RegExp(`\\[anrufstart\\] nicht gewaehlt \\(call=${anrufId}\\)`));
  assert.equal(ergebnis.wahlversuche, 0);
  assert.deepEqual(ergebnis.protokoll.gruende, [[anrufId, "not-placed:keine_call_control_app"]]);
});

test("Platz im Rennen verloren: war die Vorpruefung frei und ist die Plattform beim Belegen voll, wird der Anruf eingereiht statt mit 503 abgelehnt", async () => {
  const eingereiht = [];
  const ergebnis = await postBeiVollerPlattform({
    anrufstart: {
      einreihen: async (anrufId) => {
        eingereiht.push(anrufId);
        return true;
      },
    },
    entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.FREI,
    belegenEntscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL,
  });
  const [angelegt] = ergebnis.protokoll.angelegt;
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.body.status, "dialing");
  assert.deepEqual(eingereiht, [angelegt.id]);
  assert.equal(ergebnis.wahlversuche, 0);
  assert.deepEqual(ergebnis.protokoll.gruende, []);
});

test("Platz im Rennen verloren: ist der Kunde beim Belegen voll, bleibt es bei 429 ohne Anlegen und Einreihen", async () => {
  let eingereiht = 0;
  const ergebnis = await postBeiVollerPlattform({
    anrufstart: { einreihen: async () => ++eingereiht > 0 },
    entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.FREI,
    belegenEntscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL,
  });
  assert.equal(ergebnis.status, HTTP_TOO_MANY);
  assert.equal(eingereiht, 0);
  assert.deepEqual(ergebnis.protokoll.angelegt, []);
});

test("Kunde voll: bleibt die sofortige Ablehnung 429, nichts wird angelegt oder eingereiht", async () => {
  let eingereiht = 0;
  const ergebnis = await postBeiVollerPlattform({
    anrufstart: { einreihen: async () => ++eingereiht > 0 },
    entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL,
  });
  assert.equal(ergebnis.status, HTTP_TOO_MANY);
  assert.equal(eingereiht, 0);
  assert.deepEqual(ergebnis.protokoll.angelegt, []);
  assert.equal(ergebnis.wahlversuche, 0);
});

test("Volle Plattform: ein Gate der Route lehnt weiter vor dem Anlegen und Einreihen ab", async () => {
  let eingereiht = 0;
  const ergebnis = await postBeiVollerPlattform({
    anrufstart: { einreihen: async () => ++eingereiht > 0 },
    gates: [{ name: "sperre", run: () => ({ status: 403, body: { error: "gesperrt" }, audit: null }) }],
  });
  assert.equal(ergebnis.status, 403);
  assert.equal(ergebnis.body.error, "gesperrt");
  assert.equal(eingereiht, 0);
  assert.deepEqual(ergebnis.protokoll.angelegt, []);
});

async function wartenderAuftrag({ attrappe } = {}) {
  const verbindungen = [];
  const arm = { gestellt: [], armMaxDurationTimer: (...args) => arm.gestellt.push(["max", ...args]), armReserveReleaseTimer: (...args) => arm.gestellt.push(["reserve", ...args]) };
  const ergebnis = await postBeiVollerPlattform({
    anrufstart: {
      einreihen: async () => true,
      macheAuftrag: (verbindung) => verbindung,
      verdrahtung: { setzeHandler: (verbindung) => verbindungen.push(verbindung) },
    },
    arm,
    attrappe,
  });
  return { ergebnis, arm, verbindung: verbindungen[0], anruf: ergebnis.protokoll.angelegt[0] };
}

test("Wartender Anruf: ist der Anruf nach der Wahl nicht mehr gespeichert, endet der Auftrag ohne Fehler", async (t) => {
  t.mock.method(console, "log", () => {});
  const { ergebnis, verbindung, anruf } = await wartenderAuftrag();
  ergebnis.protokoll.angelegt.splice(0);
  await verbindung.starte(anruf);
  assert.deepEqual(ergebnis.gewaehlt, [anruf.id]);
  assert.equal(anruf.callControlId, null);
});

test("Wartender Anruf: ein Wahlfehler beendet den Anruf als gescheitert, rechnet ab und wird weitergereicht", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  const attrappe = vorspannDiAttrappe();
  attrappe.vorspannAblauf.waehle = async () => {
    throw new Error("Wahl kaputt");
  };
  const { ergebnis, verbindung, anruf } = await wartenderAuftrag({ attrappe });
  await assert.rejects(verbindung.starte(anruf), /Wahl kaputt/);
  assert.equal((await ergebnis.store.leseCallUngebunden(anruf.id)).status, "failed");
  assert.deepEqual(ergebnis.protokoll.abgerechnet, [anruf.id]);
  assert.equal(anruf.callControlId, null);
});

test("Wartender Anruf: bricht der Kunde kurz vor der Wahl ab, wird nicht gewaehlt, der Anruf bleibt abgebrochen und der Auftrag meldet den Abbruch", async (t) => {
  t.mock.method(console, "log", () => {});
  const attrappe = vorspannDiAttrappe();
  const { ergebnis, verbindung, anruf } = await wartenderAuftrag({ attrappe });
  attrappe.vorspannAblauf.pruefe = async ({ call }) => {
    await ergebnis.store.beendeAnrufEinmal(call.id, { status: "cancelled" });
    return { grund: "abgebrochen_vor_wahl" };
  };
  await assert.rejects(verbindung.starte(anruf), new RegExp(`\\[anrufstart\\] nicht gewaehlt \\(call=${anruf.id}\\)`));
  assert.deepEqual(ergebnis.gewaehlt, [], "niemand wird angerufen");
  const { status, failureReason } = await ergebnis.store.leseCallUngebunden(anruf.id);
  assert.deepEqual({ status, failureReason }, { status: "cancelled", failureReason: null });
});

test("Wartender Anruf: ab der Wahl wird nur die Hoechstdauer mit Anruf und Sitzungs-ID gestellt, keine Reserve-Frist", async () => {
  const { arm, verbindung, anruf } = await wartenderAuftrag();
  anruf.twilioSid = "sid_wartend";
  verbindung.armeTimer(anruf);
  assert.deepEqual(arm.gestellt, [["max", anruf, "sid_wartend"]], "ohne Budget-Reserve gibt es keine Frist zur Reserve-Freigabe");
});

const LEITUNG_FUER_WARTENDEN = [
  { name: "Führt der Kunde einen Anruf, bekommt sein wartender Anruf die freie Leitung", laufende: ["laufend_1"], bekommtLeitung: true },
  { name: "Führt der Kunde schon zwei Anrufe, bekommt sein wartender Anruf keine Leitung, auch wenn eine frei ist", laufende: ["laufend_1", "laufend_2"], bekommtLeitung: false },
];

for (const { name, laufende, bekommtLeitung } of LEITUNG_FUER_WARTENDEN)
  test(`Wartender Anruf: ${name}`, async () => {
    const { ergebnis, verbindung, anruf } = await wartenderAuftrag();
    await ergebnis.datenbank.query(ALLE_LEITUNGEN_FREI_SQL);
    for (const callId of laufende) await ergebnis.datenbank.query(PLATZ_SQL, [callId, TENANT]);
    assert.equal(await verbindung.platz.belege(anruf), bekommtLeitung);
  });

const NICHT_GEWAEHLT = (anruf) => new RegExp(`\\[anrufstart\\] nicht gewaehlt \\(call=${anruf.id}\\)`);

test("Wartender Anruf: ist das Einfrieren beim Entnehmen aktiv, wird nicht gewaehlt und der Anruf endet mit dem Grund", async (t) => {
  t.mock.method(console, "log", () => {});
  const { ergebnis, verbindung, anruf } = await wartenderAuftrag();
  ergebnis.config.safety.outboundFrozen = true;
  await assert.rejects(verbindung.starte(anruf), NICHT_GEWAEHLT(anruf));
  assert.equal(ergebnis.wahlversuche, 0);
  assert.deepEqual(ergebnis.gewaehlt, []);
  assert.deepEqual(ergebnis.protokoll.gruende, [[anruf.id, "not-placed:outbound-frozen"]]);
  assert.deepEqual(ergebnis.protokoll.enden, [[anruf.id, "failed"]]);
});

test("Wartender Anruf: scheitert das Lesen der Pause, gilt sie als aktiv, es wird nicht gewaehlt und der Anruf endet mit anrufpause", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const { ergebnis, verbindung, anruf } = await wartenderAuftrag();
  Object.defineProperty(ergebnis.protokoll, "pause", {
    get: () => {
      throw new Error("Pause nicht lesbar");
    },
  });
  await assert.rejects(verbindung.starte(anruf), NICHT_GEWAEHLT(anruf));
  assert.deepEqual(ergebnis.gewaehlt, []);
  assert.deepEqual(ergebnis.protokoll.gruende, [[anruf.id, "not-placed:anrufpause"]]);
});

test("Wartender Anruf: ist nicht lesbar, ob Hermes eingefroren ist, wird nicht gewaehlt und der Anruf endet mit tor-fehler", async (t) => {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const { ergebnis, verbindung, anruf } = await wartenderAuftrag();
  Object.defineProperty(ergebnis.config, "outboundFrozen", {
    get: () => {
      throw new Error("Einfrieren nicht lesbar");
    },
  });
  await assert.rejects(verbindung.starte(anruf), NICHT_GEWAEHLT(anruf));
  assert.deepEqual(ergebnis.gewaehlt, [], "niemand wird angerufen");
  assert.deepEqual(ergebnis.protokoll.gruende, [[anruf.id, "not-placed:tor-fehler"]]);
});
