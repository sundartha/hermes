import { test, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, EL_OUTBOUND_CONFIG } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, makePgTestStore, oeffneFassadeAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { beendeAnrufOhneLeitung } from "./laufender-anruf.js";
import * as speicher from "../../src/store/eingang.js";

const { ANBIETER, LEITUNGSPLATZ_ENTSCHEIDUNG } = speicher;
const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_TOO_MANY = 429;
const FREMD = "fremd";
const FREMDE_KUNDEN = [0, 1, 2].map((index) => `${FREMD}_${index}`);
const EINGEHENDE_JE_FREMDEM = 2;
const MAX_DAUER_S = 300;
const WARTE_ABLAUF_S = 150;
const ANRUFE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE direction = 'outbound'";
const WARTEPLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
  VALUES ($1, 'warteschlange', $2, now() + interval '1 hour', 'wartend')`;
const WARTEPLATZ_DEFEKT_SQL = `CREATE OR REPLACE FUNCTION warteplatz_defekt() RETURNS trigger AS $$ BEGIN
  IF NEW.richtung = 'wartend' THEN RAISE EXCEPTION 'Zaehlung nicht lesbar'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER warteplatz_defekt BEFORE INSERT ON leitungsplatz FOR EACH ROW EXECUTE FUNCTION warteplatz_defekt()`;

let makeCallRoutes;

before(async () => {
  schalteNebenkanaeleAb();
  await oeffneFassadeAufPglite();
  ({ makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts"));
});

const jeKunde = () => speicher.WARTENDE_JE_KUNDE;
const gesamt = () => speicher.WARTENDE_GESAMT;
const kunden = (anzahl) => Array.from({ length: anzahl }, (_, index) => `kunde_${index}`);
const platzAnfrage = (callId, tenantId) => ({ callId, tenantId, weg: ANBIETER.ELEVENLABS, hoechstzahlKunde: 2 });

let fremdeAnrufe = [];

async function fuelleAnbieter(store) {
  fremdeAnrufe = [];
  for (const tenantId of FREMDE_KUNDEN)
    for (let nummer = 0; nummer < EINGEHENDE_JE_FREMDEM; nummer += 1) {
      const felder = { direction: "inbound", from: "+4915112340000", to: "+4930555000100", tenantId, provider: "telnyx" };
      fremdeAnrufe.push((await store.beanspruecheEingehend({ felder, tenantId, weg: ANBIETER.ELEVENLABS })).id);
    }
}

async function leereAnbieter(sql) {
  for (const callId of fremdeAnrufe) await beendeAnrufOhneLeitung(sql, callId);
}

async function baueStore() {
  const { store: echt, runner, db } = await makePgTestStore();
  for (const kunde of ["kunde_a", "kunde_b", "kunde_neu", ...FREMDE_KUNDEN, ...kunden(gesamt())]) await legeMandantAn(echt, kunde);
  const basis = {
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    load: () => ({ numbers: [vorspannSeedNummer({ tenantId: "T", nummer: "+491700000000", registrierung: "phnum_w" })] }),
    numberRecordByE164: async (e164) => ({ e164, tenantId: "T", providerAgentPhoneNumberId: "phnum_w" }),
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
    activeCallsFor: () => [],
    activeCallsForSql: async () => [],
    releaseOutboundReserveCents: () => true,
    recordCostProfile: () => {},
    anrufpauseAktiv: () => false,
    recordFailureReason: () => {},
    endCallRecord: () => {},
  };
  return { store: mitSperreGelesen(Object.assign(echt, basis)), runner, db };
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
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    ...vorspannKonfig(["T"], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
  });
}

async function mitRoute({ wandle = (plaetze) => plaetze, vorbereiten = async () => {}, lauf }) {
  const protokoll = { angerufen: [], eingereiht: [] };
  const attrappe = vorspannDiAttrappe();
  const { store, runner, db } = await baueStore();
  const plaetze = speicher.makePostgresLeitungsplaetze(runner);
  const sql = (text, werte) => db.query(text, werte);
  await fuelleAnbieter(store);
  await vorbereiten(db);
  const leitungsplaetze = wandle(plaetze);
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze,
      config: konfig(),
      audit: () => {},
      outboundGates: [
        {
          name: "kontext",
          run: (ctx) =>
            Object.assign(ctx, {
              tenantId: ctx.req.headers["x-kunde"],
              requestedBy: "owner",
              fromNumber: "+491700000000",
              outboundProvider: "telnyx",
              numberRecord: { e164: "+491700000000", tenantId: "T", providerAgentPhoneNumberId: "phnum_w" },
              maxDur: MAX_DAUER_S,
              reserveCents: 100,
              context: null,
            }) && null,
        },
      ],
      callQuotaDenial: async () => null,
      voiceControl: () => ({}),
      terminateAndBillCall: async ({ persistEnd }) => persistEnd(),
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      anrufstart: {
        einreihen: async (callId) => {
          protokoll.eingereiht.push(callId);
          return true;
        },
      },
      tenant: { requestTenant: () => "T", requireTenant: () => "T", tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  let nummer = 0;
  const rufe = async (kunde) => {
    nummer += 1;
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-kunde": kunde },
      body: JSON.stringify({ to: `+4917112345${String(nummer).padStart(2, "0")}`, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
    });
    const antwort = { status: res.status, body: await res.json() };
    if (antwort.body.callId) protokoll.angerufen.push(antwort.body.callId);
    return antwort;
  };
  const angelegt = async () => {
    const { rows } = await db.query(ANRUFE_SQL);
    return rows[0].anzahl;
  };
  try {
    return await lauf({ rufe, protokoll, attrappe, store, plaetze, angelegt, db, sql });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Die Grenzen der Wartenden sind Zahlen, je Kunde kleiner als gesamt", () => {
  assert.equal(typeof jeKunde(), "number");
  assert.equal(typeof gesamt(), "number");
  assert.ok(jeKunde() >= 1 && jeKunde() < gesamt());
});

test("SG-37 Wartende sind je Kunde begrenzt, der naechste wird abgewiesen statt eingereiht: ab WARTENDE_JE_KUNDE Wartenden lehnt die Route den naechsten sofort mit 429 ab, ohne Anruf, Einreihen und Wahl", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, attrappe, plaetze, angelegt }) => {
      for (let index = 0; index < jeKunde(); index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      const abgelehnt = await rufe("kunde_a");
      assert.equal(abgelehnt.status, HTTP_TOO_MANY);
      assert.equal(abgelehnt.body.reason, "gleichzeitig_limit");
      assert.equal(await angelegt(), jeKunde());
      assert.equal(protokoll.eingereiht.length, jeKunde());
      assert.deepEqual(attrappe.gewaehlt, []);
      assert.deepEqual([...(await plaetze.belegteAnrufe(protokoll.angerufen))], []);
    },
  });
});

test("Je Kunde: ein anderer Kunde wartet weiter, auch wenn der erste voll ist", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll }) => {
      for (let index = 0; index < jeKunde(); index += 1) await rufe("kunde_a");
      const anderer = await rufe("kunde_b");
      assert.equal(anderer.status, HTTP_OK);
      assert.equal(protokoll.eingereiht.length, jeKunde() + 1);
    },
  });
});

test("Gesamt: sind WARTENDE_GESAMT Anrufe eingereiht, lehnt die Route den naechsten Kunden sofort mit 503 ab, ohne Anruf und Einreihen", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, attrappe, angelegt }) => {
      const fuellung = kunden(Math.ceil(gesamt() / jeKunde()));
      let angenommen = 0;
      for (const kunde of fuellung)
        for (let index = 0; index < jeKunde() && angenommen < gesamt(); index += 1) {
          assert.equal((await rufe(kunde)).status, HTTP_OK);
          angenommen += 1;
        }
      assert.equal(angenommen, gesamt());
      const abgelehnt = await rufe("kunde_neu");
      assert.equal(abgelehnt.status, HTTP_SERVICE_UNAVAILABLE);
      assert.equal(abgelehnt.body.reason, "ausgelastet");
      assert.equal(await angelegt(), gesamt());
      assert.equal(protokoll.eingereiht.length, gesamt());
      assert.deepEqual(attrappe.gewaehlt, []);
    },
  });
});

test("Ein beendeter Wartender gibt seinen Warteplatz frei, der naechste Anruf desselben Kunden wird wieder eingereiht", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, sql }) => {
      for (let index = 0; index < jeKunde(); index += 1) await rufe("kunde_a");
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      await beendeAnrufOhneLeitung(sql, protokoll.angerufen[0]);
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
    },
  });
});

test("Ein Wartender, der einen Platz bekommt, zaehlt nicht mehr als wartend", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, store, plaetze, sql }) => {
      for (let index = 0; index < jeKunde(); index += 1) await rufe("kunde_a");
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      await leereAnbieter(sql);
      const [erster] = protokoll.angerufen;
      const belegt = await plaetze.belegenAusgehend(platzAnfrage(erster, "kunde_a"));
      assert.equal(belegt.entscheidung, LEITUNGSPLATZ_ENTSCHEIDUNG.FREI);
      await fuelleAnbieter(store);
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
    },
  });
});

async function fremdeWartende(db, anzahl, kunde = (index) => `${FREMD}_kunde_${index}`) {
  for (let index = 0; index < anzahl; index += 1) await db.query(WARTEPLATZ_SQL, [`${FREMD}_wartet_${index}`, kunde(index)]);
}

const ZAEHLUNG_AUSFAELLE = [
  { name: "nicht lesbar", vorbereiten: (db) => db.exec(WARTEPLATZ_DEFEKT_SQL), status: HTTP_SERVICE_UNAVAILABLE },
  { name: "beim Anbieter voll", vorbereiten: (db) => fremdeWartende(db, gesamt()), status: HTTP_SERVICE_UNAVAILABLE },
  { name: "beim Kunden voll", vorbereiten: (db) => fremdeWartende(db, jeKunde(), () => "kunde_a"), status: HTTP_TOO_MANY },
];

for (const fall of ZAEHLUNG_AUSFAELLE)
  test(`Warteplatz ${fall.name}: die Route legt keinen Anruf an, reiht nichts ein und waehlt nicht`, async (t) => {
    t.mock.method(console, "error", () => {});
    await mitRoute({
      vorbereiten: fall.vorbereiten,
      lauf: async ({ rufe, protokoll, attrappe, angelegt }) => {
        const antwort = await rufe("kunde_a");
        assert.equal(antwort.status, fall.status);
        assert.equal(await angelegt(), 0);
        assert.deepEqual(protokoll.eingereiht, []);
        assert.deepEqual(attrappe.gewaehlt, []);
      },
    });
  });

test("Platz im Rennen verloren: ist beim Belegen die Plattform voll und der Kunde voll gewartet, lehnt die Route mit 429 ab", async () => {
  await mitRoute({
    wandle: (plaetze) => ({
      ...plaetze,
      pruefenAusgehend: async () => LEITUNGSPLATZ_ENTSCHEIDUNG.FREI,
      belegenAusgehend: async () => ({ entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.FREI }),
    }),
    lauf: async ({ rufe, angelegt, attrappe }) => {
      for (let index = 0; index < jeKunde(); index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      assert.equal(await angelegt(), jeKunde());
      assert.deepEqual(attrappe.gewaehlt, []);
    },
  });
});

const WARTEPLAETZE_SQL = `SELECT call_id, tenant_id, extract(epoch FROM ablauf_um - now())::float AS rest_s
  FROM leitungsplatz WHERE richtung = 'wartend' ORDER BY call_id`;
const WARTEPLAETZE_ABGELAUFEN_SQL = `UPDATE leitungsplatz SET ablauf_um = now() - interval '1 second' WHERE richtung = 'wartend'`;

test("Ein Warteplatz aus der Route laeuft nach WARTE_ABLAUF_S ab, damit ein vergessener Wartender den Kunden nicht dauerhaft sperrt", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, db }) => {
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      const { rows } = await db.query(WARTEPLAETZE_SQL);
      assert.deepEqual(rows.map((zeile) => [zeile.call_id, zeile.tenant_id]), [[protokoll.angerufen[0], "kunde_a"]]);
      assert.ok(Math.abs(rows[0].rest_s - WARTE_ABLAUF_S) < 2, `Ablauf in ${rows[0].rest_s} s statt ${WARTE_ABLAUF_S} s`);
      for (let index = 1; index < jeKunde(); index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      await db.query(WARTEPLAETZE_ABGELAUFEN_SQL);
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
    },
  });
});

test("Wartende aus der Route halten keinen Leitungsplatz und zaehlen weder gegen die Anbieter noch gegen laufende Anrufe des Kunden", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, plaetze, sql }) => {
      for (let index = 0; index < jeKunde(); index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      await leereAnbieter(sql);
      assert.deepEqual([...(await plaetze.belegteAnrufe(protokoll.angerufen))], []);
      assert.deepEqual(await plaetze.belegung(), [
        { anbieter: ANBIETER.TELNYX, belegt: 0, kapazitaet: 100 },
        { anbieter: ANBIETER.ELEVENLABS, belegt: 0, kapazitaet: 6 },
      ]);
      assert.equal(await plaetze.pruefenAusgehend({ tenantId: "kunde_a", weg: ANBIETER.ELEVENLABS, hoechstzahlKunde: 1 }), LEITUNGSPLATZ_ENTSCHEIDUNG.FREI);
    },
  });
});

test("Ein abgelehntes Belegen (Anbieter voll) laesst den Warteplatz aus der Route stehen, der Kunde bleibt voll gewartet", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, plaetze }) => {
      for (let index = 0; index < jeKunde(); index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      const belegt = await plaetze.belegenAusgehend(platzAnfrage(protokoll.angerufen[0], "kunde_a"));
      assert.equal(belegt.entscheidung, LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL);
      const abgelehnt = await rufe("kunde_a");
      assert.equal(abgelehnt.status, HTTP_TOO_MANY);
      assert.equal(abgelehnt.body.reason, "gleichzeitig_limit");
    },
  });
});
