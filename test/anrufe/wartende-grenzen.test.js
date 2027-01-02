import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { schalteNebenkanaeleAb, EL_OUTBOUND_CONFIG } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, makePgTestStore, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { beendeAnrufOhneLeitung } from "./laufender-anruf.js";
import { ANBIETER, LEITUNGSPLATZ_ENTSCHEIDUNG } from "../../src/anrufe/eingang.ts";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_TOO_MANY = 429;
const WARTENDE_JE_KUNDE = 2;
const WARTENDE_GESAMT = 10;
const FUENF_KUNDEN = ["kunde_0", "kunde_1", "kunde_2", "kunde_3", "kunde_4"];
const FREMDE_KUNDEN = ["fremd_0", "fremd_1", "fremd_2"];
const EINGEHENDE_JE_FREMDEM = 2;
const MAX_DAUER_S = 300;
const WARTE_ABLAUF_S = 150;
const ANRUFE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE direction = 'outbound'";
const WARTEPLATZ_DEFEKT_SQL = `CREATE OR REPLACE FUNCTION warteplatz_defekt() RETURNS trigger AS $$ BEGIN
  IF NEW.richtung = 'wartend' THEN RAISE EXCEPTION 'Zaehlung nicht lesbar'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER warteplatz_defekt BEFORE INSERT ON leitungsplatz FOR EACH ROW EXECUTE FUNCTION warteplatz_defekt()`;
const WARTEPLATZ_HEIL_SQL = "DROP TRIGGER warteplatz_defekt ON leitungsplatz; DROP FUNCTION warteplatz_defekt()";
const PLATZ_DEFEKT_SQL = `CREATE OR REPLACE FUNCTION platz_defekt() RETURNS trigger AS $$ BEGIN
  IF NEW.richtung = 'ausgehend' THEN RAISE EXCEPTION 'Platz nicht belegbar'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER platz_defekt BEFORE INSERT ON leitungsplatz FOR EACH ROW EXECUTE FUNCTION platz_defekt()`;
const PLATZ_HEIL_SQL = "DROP TRIGGER platz_defekt ON leitungsplatz; DROP FUNCTION platz_defekt()";
const LEEREN_SQL = "TRUNCATE call, leitungsplatz CASCADE";

schalteNebenkanaeleAb();
await oeffneFassadeAufTestdatenbank();
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");
const gemeinsam = await baueStore();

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
  const { store: echt, db } = await makePgTestStore();
  for (const kunde of ["kunde_a", "kunde_b", "kunde_neu", ...FREMDE_KUNDEN, ...FUENF_KUNDEN]) await legeMandantAn(echt, kunde);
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
    activeCallsForSql: async () => [],
    releaseOutboundReserveCents: () => true,
    recordCostProfile: () => {},
    anrufpauseAktiv: () => false,
    recordFailureReason: () => {},
    endCallRecord: () => {},
  };
  return { store: mitSperreGelesen(Object.assign(echt, basis)), db };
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
    ...vorspannKonfig(["T"], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
  });
}

async function mitRoute({ wandle = (plaetze) => plaetze, lauf }) {
  const protokoll = { angerufen: [], eingereiht: [] };
  const attrappe = vorspannDiAttrappe();
  const { store, db } = gemeinsam;
  await db.exec(LEEREN_SQL);
  const plaetze = store.leitungsplaetze;
  const sql = (text, werte) => db.query(text, werte);
  await fuelleAnbieter(store);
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

test("SG-37 Wartende sind je Kunde begrenzt, der naechste wird abgewiesen statt eingereiht: ab zwei Wartenden lehnt die Route den naechsten sofort mit 429 ab, ohne Anruf, Einreihen und Wahl", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, attrappe, plaetze, angelegt }) => {
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      const abgelehnt = await rufe("kunde_a");
      assert.equal(abgelehnt.status, HTTP_TOO_MANY);
      assert.equal(abgelehnt.body.reason, "gleichzeitig_limit");
      assert.equal(await angelegt(), WARTENDE_JE_KUNDE);
      assert.equal(protokoll.eingereiht.length, WARTENDE_JE_KUNDE);
      assert.deepEqual(attrappe.gewaehlt, []);
      assert.deepEqual([...(await plaetze.belegteAnrufe(protokoll.angerufen))], []);
    },
  });
});

test("Je Kunde: ein anderer Kunde wartet weiter, auch wenn der erste voll ist", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll }) => {
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) await rufe("kunde_a");
      const anderer = await rufe("kunde_b");
      assert.equal(anderer.status, HTTP_OK);
      assert.equal(protokoll.eingereiht.length, WARTENDE_JE_KUNDE + 1);
    },
  });
});

test("Gesamt: sind zehn Anrufe eingereiht, lehnt die Route den naechsten Kunden sofort mit 503 ab, ohne Anruf und Einreihen", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, attrappe, angelegt }) => {
      for (const kunde of FUENF_KUNDEN) for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) assert.equal((await rufe(kunde)).status, HTTP_OK);
      const abgelehnt = await rufe("kunde_neu");
      assert.equal(abgelehnt.status, HTTP_SERVICE_UNAVAILABLE);
      assert.equal(abgelehnt.body.reason, "ausgelastet");
      assert.equal(abgelehnt.body.error, "ausgelastet", "error ist die Kennung, kein Satz");
      assert.equal(await angelegt(), WARTENDE_GESAMT);
      assert.equal(protokoll.eingereiht.length, WARTENDE_GESAMT);
      assert.deepEqual(attrappe.gewaehlt, []);
    },
  });
});

test("Ein beendeter Wartender gibt seinen Warteplatz frei, der naechste Anruf desselben Kunden wird wieder eingereiht", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, sql }) => {
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) await rufe("kunde_a");
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      await beendeAnrufOhneLeitung(sql, protokoll.angerufen[0]);
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
    },
  });
});

test("Ein Wartender, der einen Platz bekommt, zaehlt nicht mehr als wartend", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, store, plaetze, sql }) => {
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) await rufe("kunde_a");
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

test("Sind die Wartenden nicht zaehlbar, lehnt die Route mit 503 ab, legt keinen Anruf an, reiht nichts ein und waehlt nicht", async (t) => {
  t.mock.method(console, "error", () => {});
  await mitRoute({
    lauf: async ({ rufe, protokoll, attrappe, angelegt, db }) => {
      await db.exec(WARTEPLATZ_DEFEKT_SQL);
      t.after(() => db.exec(WARTEPLATZ_HEIL_SQL));
      assert.equal((await rufe("kunde_a")).status, HTTP_SERVICE_UNAVAILABLE);
      assert.equal(await angelegt(), 0);
      assert.deepEqual(protokoll.eingereiht, []);
      assert.deepEqual(attrappe.gewaehlt, []);
    },
  });
});

test("Kann die Datenbank einem ausgehenden Anruf keinen Platz eintragen, obwohl Plaetze frei sind, bleibt er gespeichert und wartet, statt gewaehlt zu werden", async (t) => {
  t.mock.method(console, "error", () => {});
  await mitRoute({
    lauf: async ({ rufe, protokoll, attrappe, angelegt, db, sql }) => {
      await leereAnbieter(sql);
      await db.exec(PLATZ_DEFEKT_SQL);
      t.after(() => db.exec(PLATZ_HEIL_SQL));
      const antwort = await rufe("kunde_a");
      assert.equal(antwort.status, HTTP_OK);
      assert.equal(await angelegt(), 1);
      assert.deepEqual(protokoll.eingereiht, [antwort.body.callId]);
      assert.deepEqual(attrappe.gewaehlt, []);
      const { rows } = await db.query("SELECT call_id, richtung FROM leitungsplatz");
      assert.deepEqual(rows, [{ call_id: antwort.body.callId, richtung: "wartend" }]);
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
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      assert.equal(await angelegt(), WARTENDE_JE_KUNDE);
      assert.deepEqual(attrappe.gewaehlt, []);
    },
  });
});

const WARTEPLAETZE_SQL = `SELECT call_id, tenant_id, extract(epoch FROM ablauf_um - now())::float AS rest_s
  FROM leitungsplatz WHERE richtung = 'wartend' ORDER BY call_id`;
const WARTEPLAETZE_ABGELAUFEN_SQL = `UPDATE leitungsplatz SET ablauf_um = now() - interval '1 second' WHERE richtung = 'wartend'`;

test("Ein Warteplatz aus der Route laeuft nach 150 Sekunden ab, damit ein vergessener Wartender den Kunden nicht dauerhaft sperrt", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, db }) => {
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      const { rows } = await db.query(WARTEPLAETZE_SQL);
      assert.deepEqual(rows.map((zeile) => [zeile.call_id, zeile.tenant_id]), [[protokoll.angerufen[0], "kunde_a"]]);
      assert.ok(Math.abs(rows[0].rest_s - WARTE_ABLAUF_S) < 2, `Ablauf in ${rows[0].rest_s} s statt ${WARTE_ABLAUF_S} s`);
      for (let index = 1; index < WARTENDE_JE_KUNDE; index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      assert.equal((await rufe("kunde_a")).status, HTTP_TOO_MANY);
      await db.query(WARTEPLAETZE_ABGELAUFEN_SQL);
      assert.equal((await rufe("kunde_a")).status, HTTP_OK);
    },
  });
});

test("Wartende aus der Route halten keinen Leitungsplatz und zaehlen weder gegen die Anbieter noch gegen laufende Anrufe des Kunden", async () => {
  await mitRoute({
    lauf: async ({ rufe, protokoll, plaetze, sql }) => {
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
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
      for (let index = 0; index < WARTENDE_JE_KUNDE; index += 1) assert.equal((await rufe("kunde_a")).status, HTTP_OK);
      const belegt = await plaetze.belegenAusgehend(platzAnfrage(protokoll.angerufen[0], "kunde_a"));
      assert.equal(belegt.entscheidung, LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL);
      const abgelehnt = await rufe("kunde_a");
      assert.equal(abgelehnt.status, HTTP_TOO_MANY);
      assert.equal(abgelehnt.body.reason, "gleichzeitig_limit");
    },
  });
});
