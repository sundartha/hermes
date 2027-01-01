import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import {
  BOOTSTRAP_TENANT_ID,
  makePgStore,
  starteHermesAufTestdatenbank,
  testdatenbankAlsRolleOhneSuperuser,
} from "../pg-helpers.js";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitAntwortHalt } from "../gemeinsam/antwort-halt.js";
import { halteDatenbankAn, hermesImSelbenProzess, liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { ohneZuWarten } from "../gemeinsam/speicher-mit-haltestellen.js";
import { postTelnyxIncoming, seedWithTelnyxNumber } from "../helpers.js";
import { EINSTELLUNGEN_NACHLADEN_FRIST_MS } from "../../src/begriffe/speicher.ts";

const ZEITGRENZE_MS = 60_000;
const SECRET = "einstellungen-lesen-secret-0123456789";
const SUB = "sub-einstellungen-lesen";
const TENANT_ID = "t_sub-einstellungen-lesen";
const HTTP_OK = 200;
const ANRUFER = "+4915112345678";

function runnerFuer(db) {
  const { query } = mitAntwortHalt((text, werte, onNotice) => db.query(text, werte, { onNotice }));
  const client = { query, exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner, optionen) {
  const store = makePgStore(runner, optionen);
  await store.init();
  return store;
}

const RECHTE = ["allowCalendar", "allowBooking", "allowSummaries", "allowCallMemory", "allowBankData", "allowPersonalData", "allowResearch"];
const RECHTE_AUS = Object.fromEntries(RECHTE.map((recht) => [recht, false]));
const rechteIn = (settings) => Object.fromEntries(RECHTE.map((recht) => [recht, settings[recht]]));
const nurKundeLesen = { tabelle: "settings", bei: "lesen", wenn: liestNur("settings") };

const zeile = async (db, tenantId) => {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  return (await db.query(`SELECT * FROM settings WHERE tenant_id = $1`, [tenantId])).rows[0];
};

async function mitMandant(db, runner) {
  await instanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_ID]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [
    TENANT_ID,
    SUB,
  ]);
  return instanz(runner);
}

async function startApp(store, runner, audit = () => {}) {
  return starteSelfServiceApp({
    store,
    runner,
    secret: SECRET,
    sub: SUB,
    tenantId: TENANT_ID,
    email: `${SUB}@kunde.de`,
    aktiv: true,
    audit,
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });
}

const zustand = async (app) =>
  (await abrufMitFrist(`${app.base}/api/self-service/state`, { headers: { Cookie: app.cookie } })).json();

const speichern = (app, body) =>
  abrufMitFrist(`${app.base}/api/self-service/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: app.cookie },
    body: JSON.stringify(body),
  });

test("Kriterium 7: GET /api/state auf B liefert nach einer Aenderung auf A die neuen Werte", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { agentName: "Alt" });
  const b = await instanz(runner);
  assert.equal((await b.kundeMitAbo(TENANT_ID)).settings.agentName, "Alt", "Vorbedingung: B hat den alten Stand schon gelesen");
  await a.updateSettings(TENANT_ID, { agentName: "Neu" });

  const tenant = { requestTenant: () => TENANT_ID, requireTenant: () => TENANT_ID, tenantOwnsCall: () => true };
  const config = withConfigNamespaces({ multiTenant: false, llmModel: "m", voiceEngine: "budget" });
  const app = express();
  app.use(makeReadRoutes({ store: b, config, audit: () => {}, tenant }));
  const server = await new Promise((fertig) => {
    const s = app.listen(0, "127.0.0.1", () => fertig(s));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/state`);
    assert.equal(res.status, HTTP_OK);
    const antwort = await res.json();
    assert.equal(antwort.settings.agentName, "Neu");
    assert.ok(!("stand" in antwort.settings));
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
});

test("Kriterium 9: Scheitert das Lesen des Kunden, sind alle Rechte aus und kein alter Stand gilt, der nächste Leser bekommt wieder die richtigen Werte", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, {
    agentName: "Alt",
    allowCallMemory: true,
    allowBankData: true,
    allowPersonalData: true,
    allowResearch: true,
  });
  await a.setTenantGeo(BOOTSTRAP_TENANT_ID, { timezone: "Europe/Vienna" });
  await eigeneNummerVerbinden(a, BOOTSTRAP_TENANT_ID, ANRUFER);
  const b = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { agentName: "Neu" });

  const stoerung = await stoereDatenbank(t, db.query, nurKundeLesen);
  const kontext = await b.tenantContext(BOOTSTRAP_TENANT_ID);
  const eigeneNummer = await b.tenantPrivateNumber(BOOTSTRAP_TENANT_ID);
  await stoerung.beheben();

  assert.deepEqual(rechteIn(kontext.settings), RECHTE_AUS);
  assert.notEqual(kontext.settings.agentName, "Alt", "kein alter Stand aus einer Kopie");
  assert.equal(kontext.ownerName, "", "kein alter Name aus einer Kopie");
  assert.equal(kontext.timezone, null, "keine Zeitzone, die niemand gelesen hat");
  assert.equal(eigeneNummer, null, "keine eigene Nummer, die niemand gelesen hat");

  const danach = await b.tenantContext(BOOTSTRAP_TENANT_ID);
  assert.equal(danach.settings.agentName, "Neu", "der nächste Leser bekommt den Stand der Datenbank");
  assert.equal(danach.settings.allowBankData, true);
  assert.equal(danach.timezone, "Europe/Vienna");
  assert.equal(await b.tenantPrivateNumber(BOOTSTRAP_TENANT_ID), ANRUFER);
});

test("Kriterium 9: Hängt das Lesen des Kunden, sind nach der Frist alle Rechte aus, der nächste Leser bekommt wieder die richtigen Werte", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await instanz(runner);
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { agentName: "Alt", allowBankData: true, allowCallMemory: true });
  const b = await instanz(runner);
  assert.equal((await b.tenantContext(BOOTSTRAP_TENANT_ID)).settings.allowCallMemory, true, "Vorbedingung: B kennt das Anrufgedächtnis als eingeschaltet");

  const lesen = await halteDatenbankAn(t, hermesImSelbenProzess(db.query), nurKundeLesen);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gelesen = b.tenantContext(BOOTSTRAP_TENANT_ID);
  await lesen.erreicht(t);
  t.mock.timers.tick(EINSTELLUNGEN_NACHLADEN_FRIST_MS);
  t.mock.timers.reset();
  const { settings } = await ohneZuWarten(gelesen, `Nach ${EINSTELLUNGEN_NACHLADEN_FRIST_MS} ms Lesefrist wartet der Leser noch auf die Datenbank`);
  await lesen.beheben();

  assert.deepEqual(rechteIn(settings), RECHTE_AUS);
  assert.notEqual(settings.agentName, "Alt", "kein alter Stand aus einer Kopie");
  const danach = (await b.tenantContext(BOOTSTRAP_TENANT_ID)).settings;
  assert.equal(danach.allowBankData, true, "der nächste Leser bekommt den Stand der Datenbank");
  assert.equal(danach.allowCallMemory, true, "auch das Anrufgedächtnis gilt wieder");
});

test("Kriterium 11: POST /api/self-service/settings prueft die Nur-Abschalten-Felder gegen den Stand der Datenbank", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { allowBankData: true });
  const b = await instanz(runner);
  await a.updateSettings(TENANT_ID, { allowBankData: false });
  const audits = [];
  const app = await startApp(b, runner, (...teile) => audits.push(teile.join(" ")));
  try {
    const res = await speichern(app, { allowBankData: true });

    assert.equal(res.status, HTTP_OK);
    assert.equal((await res.json()).allowBankData, false);
    assert.equal((await zeile(db, TENANT_ID)).allow_bank_data, false);
    assert.ok(audits.some((m) => m.includes("rejected=allowBankData")), audits.join("|"));
  } finally {
    await app.close();
  }
});

async function speichernBeiLesefehler(t, aenderung) {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const a = await mitMandant(db, runner);
  await a.updateSettings(TENANT_ID, { allowBankData: true, allowPersonalData: true });
  const audits = [];
  const app = await startApp(await instanz(runner), runner, (_name, _req, text) => audits.push(text));
  t.after(app.close);
  const stoerung = await stoereDatenbank(t, db.query, nurKundeLesen);
  const res = await speichern(app, aenderung);
  await stoerung.beheben();
  assert.equal(res.status, HTTP_OK);
  const { allow_bank_data: bank, allow_personal_data: persoenlich, agent_name: name } = await zeile(db, TENANT_ID);
  return { audits, gespeichert: { bank, persoenlich, name } };
}

test("Kriterium 11: Ist der Stand nicht lesbar, wird das Einschalten der Freigabe von Bank- und persönlichen Daten abgelehnt, freie Felder werden gespeichert", async (t) => {
  const { audits, gespeichert } = await speichernBeiLesefehler(t, { allowBankData: true, allowPersonalData: true, agentName: "Frieda" });
  assert.deepEqual(audits, ["keys=agentName rejected=allowBankData,allowPersonalData"]);
  assert.deepEqual(gespeichert, { bank: true, persoenlich: true, name: "Frieda" }, "die Freigaben behalten den Wert der Datenbank");
});

test("Kriterium 11: Ist der Stand nicht lesbar, wird das Abschalten der Freigabe von Bankdaten trotzdem gespeichert", async (t) => {
  const { gespeichert } = await speichernBeiLesefehler(t, { allowBankData: false });
  assert.deepEqual(gespeichert, { bank: false, persoenlich: true, name: "Hermes" }, "nicht gesendete Felder bleiben unberührt");
});

test("Kunde ohne hinterlegten Namen: GET /api/self-service/state nennt als Inhaber des Agenten einen leeren Text", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const store = await mitMandant(db, runner);
  const app = await startApp(store, runner);
  try {
    const antwort = await zustand(app);
    assert.equal(antwort.agent.owner, "");
  } finally {
    await app.close();
  }
});

test("Einstellungen speichern: das Audit nennt geaenderte und abgelehnte Felder, ein Strich steht fuer keine, und eine schon erteilte Freigabe gilt nicht als abgelehnt", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const store = await mitMandant(db, runner);
  await store.updateSettings(TENANT_ID, { allowBankData: true });
  const audits = [];
  const app = await startApp(store, runner, (name, _req, text) => audits.push([name, text]));
  try {
    for (const aenderung of [
      { agentName: "Frieda", agentStyle: "warm-persoenlich" },
      { agentName: "Karl", allowSummaries: false },
      { agentName: "Karl" },
      { allowBankData: true },
    ]) {
      const res = await speichern(app, aenderung);
      assert.equal(res.status, HTTP_OK);
    }

    assert.deepEqual(audits, [
      ["self_service_settings", "keys=agentName,agentStyle rejected=-"],
      ["self_service_settings", "keys=agentName rejected=allowSummaries"],
      ["self_service_settings", "keys=- rejected=-"],
      ["self_service_settings", "keys=- rejected=-"],
    ]);
  } finally {
    await app.close();
  }
});

test("Dauert das Lesen der Kundendaten bei einem eingehenden Anruf zu lange, verbindet Hermes den Anrufer nach der Lesefrist trotzdem, und den nächsten auch; beide Gespräche beginnen auf Englisch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ seed: seedWithTelnyxNumber() });
  try {
    await srv.uhr.anhalten();
    const lesen = await halteDatenbankAn(t, srv, { tabelle: "settings", bei: "lesen" });
    const anruf = postTelnyxIncoming(srv, { callSid: "CAlesen_haengt", from: ANRUFER });
    await lesen.erreicht(t);
    await srv.uhr.vorstellen(EINSTELLUNGEN_NACHLADEN_FRIST_MS);
    const waehrenddessen = await anruf;
    await lesen.beheben();
    const danach = await postTelnyxIncoming(srv, { callSid: "CAlesen_danach", from: ANRUFER });

    assert.equal(waehrenddessen.status, HTTP_OK);
    assert.match(await waehrenddessen.text(), /<Dial\b/, "der Anrufer wird verbunden, obwohl die Kundendaten nicht rechtzeitig kamen");
    assert.equal(danach.status, HTTP_OK);
    assert.match(await danach.text(), /<Dial\b/, "der nächste Anrufer wird verbunden");
    const { rows } = await srv.sql("SELECT twilio_sid, language FROM call ORDER BY seq");
    assert.deepEqual(rows, [
      { twilio_sid: "CAlesen_haengt", language: "en" },
      { twilio_sid: "CAlesen_danach", language: "en" },
    ]);
  } finally {
    await srv.stop();
  }
});
