import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { LOCALES } from "../../src/i18n/locales.ts";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { makeLeitungsplaetze, speicherBereiche } from "../../src/store/eingang.js";
import { webhookEvents } from "../../src/telephony/registry.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitAntwortHalt } from "../gemeinsam/antwort-halt.js";
import { liestUeber, mitschreibenderRunner, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { ABSENDER as EIGENE_NUMMER, MANDANT as ANRUFER, starteAnrufRoute } from "../gemeinsam/anrufstart-route.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { halteDatenbankAn, hermesImSelbenProzess, stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { inAusleihe, sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { legeNummernAn, makePgStore, neueHermesDatenbank, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "t_eingang_a";
const FREMD = "t_eingang_fremd";
const E164 = "+12025550191";
const UNBEKANNT = "+12025550199";
const ABSENDER = "+4930555000330";
const UNERREICHBAR = LOCALES.en.nummerNichtErreichbar;
const istUnerreichbar = (text) => text.includes(UNERREICHBAR);
const istStoerungsansage = (text) => text.includes(LOCALES.en.turnErrorSpeech);
const KURZE_FRIST_MS = 5_000;
const GROSSZUEGIGE_FRIST_MS = 60_000;
const SUCHFRIST_MS = 13_500;

const ausleihenJeDatenbank = new WeakMap();

function ausleihenVon(db) {
  if (!ausleihenJeDatenbank.has(db)) ausleihenJeDatenbank.set(db, sitzungsSperre());
  return ausleihenJeDatenbank.get(db);
}

function runnerFuer(db) {
  const { query } = mitAntwortHalt((text, werte, onNotice) => db.query(text, werte, { onNotice }));
  return { withClient: (arbeit) => inAusleihe(ausleihenVon(db), () => arbeit({ query, exec: (sql) => db.exec(sql) })) };
}

const sqlInEigenerAusleihe = (db) => (text) => runnerFuer(db).withClient((client) => client.query(text));

const kontext = (db, mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);

async function instanz(db, optionen = {}) {
  const store = makePgStore(runnerFuer(db), { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS, ...optionen });
  await store.init();
  return store;
}

async function mandantAnlegen(db, id) {
  await kontext(db, id);
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await db.query(
    "INSERT INTO tenant (id, status, idp_subject, country, abo_zustand, stripe_plan_slug, stripe_current_period_start) VALUES ($1, 'active', $1, 'US', 'aktiv', $2, $3)",
    [id, stripePlanSlug, stripeCurrentPeriodStart],
  );
}

async function aufbau() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanz(db);
  await mandantAnlegen(db, MANDANT);
  return db;
}

async function nummerKaufenAufA(db, { id = "num_eingang", e164 = E164, status = "active", mandant = MANDANT } = {}) {
  await kontext(db, mandant);
  await legeNummernAn(db, { numbers: [{ id, tenantId: mandant, e164, provider: "telnyx", status, country: "US" }] });
}

function appMit(store, audits) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({
        skipTwilioSignatureCheck: true,
        machineDetection: { enabled: false, timeoutS: 25 },
        publicUrl: "https://hermes.test",
        minutenJeTarif: KONTINGENT_JE_TARIF,
        elevenLabsInbound: { sipUser: "u", sipPassword: "p".repeat(32), begruessungslautEnabled: false },
      }),
      audit: (art) => audits.push(art),
      voiceRender: { render: (direktiven) => JSON.stringify(direktiven), turnDirectives: () => [], sayInCallVoice: () => [], followupTurnDirectives: () => [] },
      directiveSynth: { synthesizeDirectiveAudio: async (_call, directives) => directives },
      ttsStore: { takeOnce: async () => null },
      lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: false }), armMaxDurationTimer: () => {} },
      finishCall: () => {},
      webhookEvents,
      providerFromHeaders: () => null,
      inboundSignatureVerifier: () => ({ verifyInboundSignature: () => false }),
      terminateAndBillCall: async () => {},
      billThunk: () => () => {},
      startInboundNachlauf: () => {},
      inboundBridges: { armBindingDeadline: () => {} },
      vorspannAblauf: { behandle: async () => {} },
    }),
  );
  return app;
}

let anrufNummer = 0;

async function anrufAn(store, nummer) {
  anrufNummer += 1;
  const audits = [];
  const server = await new Promise((resolve) => {
    const srv = appMit(store, audits).listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/incoming`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ CallSid: `CA_${nummer}_${anrufNummer}`, From: ABSENDER, To: nummer }).toString(),
    });
    return { text: await antwort.text(), audits };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function ohneLog(arbeit) {
  const original = { error: console.error, log: console.log };
  const zeilen = [];
  console.error = (...teile) => zeilen.push(teile.join(" "));
  console.log = (...teile) => zeilen.push(teile.join(" "));
  try {
    await arbeit();
  } finally {
    console.error = original.error;
    console.log = original.log;
  }
  return zeilen;
}

const angenommen = (ergebnis) => !istUnerreichbar(ergebnis.text) && !ergebnis.audits.includes("inbound_unrouted");

test("28a: ist der Mandant erst nach dem Start von B entstanden, nimmt B den Anruf auf seine Nummer an und speichert ihn unter diesem Mandanten", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const b = await instanz(db);
  await mandantAnlegen(db, MANDANT);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, E164);
  assert.equal(angenommen(ergebnis), true, ergebnis.text);
  assert.deepEqual((await b.exportTenantDataGelesen(MANDANT)).calls.map((anruf) => anruf.to), [E164]);
});

test("28c: eine unbekannte Nummer bekommt weiter die Ansage und den Audit-Vermerk", async () => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  const ergebnis = await anrufAn(b, UNBEKANNT);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine unbekannte Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28c: scheitert die Suche nach der Nummer an der Datenbank, hoert der Anrufer die Stoerungsansage, und die Nummer gilt nicht als unbekannt", async (t) => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  const { beheben } = await stoereDatenbank(t, sqlInEigenerAusleihe(db), sucheUeberAlleKunden("number"));
  let ergebnis;
  await ohneLog(async () => {
    ergebnis = await anrufAn(b, E164);
  });
  await beheben();
  assert.ok(istStoerungsansage(ergebnis.text), `englische Stoerungsansage: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, []);
});

test("28c: antwortet die Suche nach der Nummer 13,5 s lang nicht, hoert der Anrufer die Stoerungsansage, und die Nummer gilt nicht als unbekannt", async (t) => {
  const db = await aufbau();
  const b = await instanz(db);
  await nummerKaufenAufA(db);
  const suche = await halteDatenbankAn(t, hermesImSelbenProzess(sqlInEigenerAusleihe(db)), sucheUeberAlleKunden("number"));
  steuereTestUhr({ art: "anhalten" });
  let ergebnis;
  await ohneLog(async () => {
    const anruf = anrufAn(b, E164);
    await suche.erreicht(t);
    steuereTestUhr({ art: "vorstellen", ms: SUCHFRIST_MS });
    ergebnis = await anruf;
  });
  await suche.beheben();
  assert.ok(istStoerungsansage(ergebnis.text), `englische Stoerungsansage: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, []);
});

test("SG-38 Unter der App-Rolle ist keine Nummer eines fremden Mandanten lesbar", async () => {
  const db = await aufbau();
  await mandantAnlegen(db, FREMD);
  await nummerKaufenAufA(db);
  await kontext(db, FREMD);
  assert.deepEqual((await db.query("SELECT id FROM number")).rows, []);
});

test("28a: steht die Nummer in der Datenbank nicht mehr auf aktiv, wird sie auf B nicht angenommen, auch wenn sie dort als aktiv bekannt ist", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  assert.equal(angenommen(await anrufAn(b, E164)), true, "Ausgangslage: B nimmt den Anruf auf die aktive Nummer an");
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET status = 'released' WHERE id = 'num_eingang'");
  const ergebnis = await anrufAn(b, E164);
  assert.ok(istUnerreichbar(ergebnis.text), `englische Ansage fuer eine freigegebene Nummer: ${ergebnis.text}`);
  assert.deepEqual(ergebnis.audits, ["inbound_unrouted"]);
});

test("28a: traegt A die Registrierung der Nummer nach dem Start von B ein, liefert die Nummernsuche fuer place_call auf B diese Registrierung", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  await kontext(db, MANDANT);
  await db.query("UPDATE number SET provider_agent_phone_number_id = 'phnum_von_a' WHERE id = 'num_eingang'");
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.providerAgentPhoneNumberId, "phnum_von_a");
});

const GESPEICHERTE_NUMMERN = [
  {
    fall: "nur die Pflichtangaben",
    sql: "INSERT INTO number (id, tenant_id, e164, status) VALUES ('num_karg', $1, $2, 'active')",
    erwartet: {
      id: "num_karg",
      tenantId: MANDANT,
      e164: E164,
      status: "active",
      provider: null,
      country: null,
      providerNumberId: null,
      providerAgentPhoneNumberId: null,
    },
  },
  {
    fall: "alle Angaben, mit einer Monatsmiete von 0 Cent",
    sql: `INSERT INTO number (id, tenant_id, e164, status, provider, country, provider_number_id, provider_agent_phone_number_id,
        monthly_cost_cents, el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp, kauf_aufgegeben_at)
      VALUES ('num_voll', $1, $2, 'active', 'telnyx', 'US', 'tel_voll', 'phnum_voll',
        0, '2026-11-02T10:00:00+01:00', 'fp_voll', '2026-11-01T08:30:00Z')`,
    erwartet: {
      id: "num_voll",
      tenantId: MANDANT,
      e164: E164,
      status: "active",
      provider: "telnyx",
      country: "US",
      providerNumberId: "tel_voll",
      providerAgentPhoneNumberId: "phnum_voll",
      monthlyCostCents: 0,
      elInboundTrunkBelegtAt: "2026-11-02T09:00:00.000Z",
      elInboundTrunkZugangFp: "fp_voll",
      kaufAufgegebenAt: "2026-11-01T08:30:00.000Z",
    },
  },
];

for (const { fall, sql, erwartet } of GESPEICHERTE_NUMMERN) {
  test(`Die Suche nach einer angerufenen Nummer liefert alles, was gespeichert ist: ${fall}`, async () => {
    const db = await aufbau();
    await kontext(db, MANDANT);
    await db.query(sql, [MANDANT, E164]);
    const store = await instanz(db);
    assert.deepEqual(await store.numberRecordByE164(E164), erwartet);
  });
}

test("28a: sperrt A den Mandanten, sieht B den gesperrten Status, sobald es fuer einen Anruf die Nummer sucht", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const b = await instanz(db);
  const statusAufB = async () => (await b.mandantSperreGelesen(MANDANT)).felder.status;
  assert.equal(await statusAufB(), "active");
  await kontext(db, MANDANT);
  await db.query("UPDATE tenant SET status = 'suspended' WHERE id = $1", [MANDANT]);
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.equal(await statusAufB(), "suspended");
});

test("28c: die Nummernsuche laesst die Zeitgrenze der Verbindung danach unveraendert", async () => {
  const db = await aufbau();
  await nummerKaufenAufA(db);
  const grenzeDerVerbindung = async () => {
    const { rows } = await db.query("SHOW statement_timeout");
    return rows[0].statement_timeout;
  };
  const b = await instanz(db, { einstellungenFristMs: KURZE_FRIST_MS });
  const vorher = await grenzeDerVerbindung();
  const treffer = await speicherBereiche(b).anrufe.numberRecordByE164(E164);
  assert.equal(treffer?.tenantId, MANDANT);
  assert.equal(await grenzeDerVerbindung(), vorher);
});

test("Startet ein Kunde einen Anruf, findet Hermes die Absendernummer nur unter dem Kunden, dem sie gehoert, und ohne Kunden gar nicht", async () => {
  const db = await aufbau();
  await mandantAnlegen(db, FREMD);
  await nummerKaufenAufA(db);
  const store = await instanz(db);
  const gefundenUnter = async (mandant) => (await store.numberRecordByE164(E164, { mandant }))?.e164 ?? null;

  assert.deepEqual(
    {
      eigener: await gefundenUnter(MANDANT),
      fremder: await gefundenUnter(FREMD),
      undefiniert: await gefundenUnter(undefined),
      keiner: await gefundenUnter(null),
      leer: await gefundenUnter(""),
    },
    { eigener: E164, fremder: null, undefiniert: null, keiner: null, leer: null },
  );
});

test("Startet ein Kunde einen Anruf, waehlt Hermes von seiner eigenen Nummer auch, waehrend die Suche ueber alle Kunden gestoert ist", async (t) => {
  const db = await aufbau();
  await mandantAnlegen(db, ANRUFER);
  await nummerKaufenAufA(db, { id: "num_absender", e164: EIGENE_NUMMER, mandant: ANRUFER });
  await db.query("UPDATE number SET provider_agent_phone_number_id = 'phnum_absender' WHERE id = 'num_absender'");
  const store = await instanz(db);
  const route = await starteAnrufRoute({
    makeCallRoutes,
    speicher: { ...store, makeLeitungsplaetze },
    jetztMs: () => 0,
    numberRecordByE164: store.numberRecordByE164,
  });
  t.after(route.schliesse);
  const { meldung, beheben } = await stoereDatenbank(t, sqlInEigenerAusleihe(db), sucheUeberAlleKunden("number"));
  const antwort = await route.anlegen("Termin verschieben");
  await assert.rejects(store.numberRecordByE164(EIGENE_NUMMER), { message: meldung }, "ohne Angabe des Kunden scheitert die gestoerte Suche");
  await beheben();
  assert.equal(antwort.status, 200, `Antwort auf den Anrufstart: ${JSON.stringify(antwort.body)}`);
  assert.equal(antwort.body.status, "dialing");
});

test("Bei 2.000 Nummern findet Hermes den Kunden einer angerufenen Nummer ueber den Index, ohne die ganze Tabelle zu lesen", async () => {
  const db = await neueHermesDatenbank();
  await db.query("INSERT INTO tenant (id, status) SELECT 'k-' || n, 'active' FROM generate_series(1, 200) AS n");
  await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status, country)
    SELECT 'num-' || n, 'k-' || (n % 200 + 1), '+1202' || (5550000 + n), 'telnyx', 'active', 'US' FROM generate_series(1, 2000) AS n`);
  await db.query("ANALYZE number");
  const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
  const store = makePgStore(runner, { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  const { ergebnis, abfragen } = await gesendeteAbfragen(() => store.numberRecordByE164("+12025550007"));
  assert.equal(ergebnis?.tenantId, "k-8");
  liestUeber(await zugriffeDerAbfragen(db, abfragen, "number"), "number_e164_key", "Nummernsuche");
});
