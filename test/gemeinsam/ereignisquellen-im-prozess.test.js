import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { beendeSchleifen, leererZustand, makeAnbieter, okAntwort } from "../_iel-inbound-harness.js";
import { aussenweltAbfangen, poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { starteJsonAttrappe } from "../anrufe/attrappen-server.js";
import * as helfer from "../helpers.js";
import { neueHermesDatenbank, warteBis } from "../pg-helpers.js";
import { neuePglite } from "../pglite-helfer.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { startEmpfaenger, warteAufExport, wert } from "./otlp-empfaenger.js";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";
import { pgliteAenderungen } from "./pglite-instanz.js";

const ZEITGRENZE_MS = 120_000;
const AENDERUNG = "aenderung";
const NOCH_OFFEN = Symbol("noch offen");
const BREVO_VERSAND = "https://api.brevo.com/v3/smtp/email";
const VORFALL_EINGANG = "https://eingang.kv2.betterstack.com/hook";
const SPEICHER_DATENBANK = "postgres://ereignisquellen-im-prozess.invalid/hermes";
const MESSWERT = "hermes_ereignisquelle_test";
const GEMELDETER_WERT = 7;

function zaehleMeldungen(t, quelle) {
  const zaehler = { meldungen: 0 };
  const mitzaehlen = () => {
    zaehler.meldungen += 1;
  };
  quelle.on(AENDERUNG, mitzaehlen);
  t.after(() => quelle.off(AENDERUNG, mitzaehlen));
  return zaehler;
}

const nochOffen = async (versprechen) => (await Promise.race([versprechen, Promise.resolve(NOCH_OFFEN)])) === NOCH_OFFEN;

test("pglite: Lesen und SELECT … FOR UPDATE melden nichts, ein INSERT meldet genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await neuePglite();
  await db.exec("CREATE TABLE eintrag (id INT PRIMARY KEY, wert TEXT)");
  const zaehler = zaehleMeldungen(t, pgliteAenderungen);

  await db.query("SELECT * FROM eintrag");
  await db.query("SELECT * FROM eintrag FOR UPDATE");
  assert.equal(zaehler.meldungen, 0, "eine lesende Anfrage, auch mit Zeilensperre, meldet keine Änderung");

  await db.query("INSERT INTO eintrag (id, wert) VALUES (1, 'eins')");
  assert.equal(zaehler.meldungen, 1, "ein INSERT meldet genau einmal, sobald es abgeschlossen ist");
});

test("pglite: eine Transaktion mit einem INSERT meldet genau einmal, eine lesende Transaktion danach nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await neuePglite();
  await db.exec("CREATE TABLE eintrag (id INT PRIMARY KEY, wert TEXT)");
  const zaehler = zaehleMeldungen(t, pgliteAenderungen);

  await db.transaction(async (transaktion) => {
    await transaktion.query("INSERT INTO eintrag (id, wert) VALUES (1, 'eins')");
  });
  await warteBis(t, { quellen: [pgliteAenderungen] }, () => zaehler.meldungen > 0);
  assert.equal(zaehler.meldungen, 1, "die Transaktion mit Schreiben meldet genau einmal");

  await db.transaction((transaktion) => transaktion.query("SELECT * FROM eintrag"));
  await db.query("INSERT INTO eintrag (id, wert) VALUES (2, 'zwei')");
  assert.equal(zaehler.meldungen, 2, "die lesende Transaktion meldet nichts, nur das folgende INSERT meldet einmal");
});

test("pglite: eine lesende Transaktion mit SELECT … FOR UPDATE meldet nichts, auch als erste Transaktion", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await neuePglite();
  await db.exec("CREATE TABLE eintrag (id INT PRIMARY KEY, wert TEXT)");
  const zaehler = zaehleMeldungen(t, pgliteAenderungen);

  await db.transaction((transaktion) => transaktion.query("SELECT * FROM eintrag FOR UPDATE"));
  await db.query("INSERT INTO eintrag (id, wert) VALUES (1, 'eins')");
  await warteBis(t, { quellen: [pgliteAenderungen] }, () => zaehler.meldungen > 0);
  assert.equal(zaehler.meldungen, 1, "die erste Transaktion mit nur SELECT … FOR UPDATE meldet nichts, nur das folgende INSERT meldet einmal");
});

test("pglite: Hermes' Speicher über poolAufPglite schließt einen Anruf ab, und warteBis endet über die Meldung der Hülle", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { config } = await import("../../src/config.ts");
  const vorher = { ...config.store };
  t.after(() => Object.assign(config.store, vorher));
  Object.assign(config.store, pgSpeicherKonfiguration(SPEICHER_DATENBANK));
  const db = await neueHermesDatenbank();
  poolAufPglite(db);
  const speicher = await import("../../src/store.js?ereignisquellen-im-prozess").then(oeffneSpeicherAn);
  const [mandant] = speicher.load().tenants;
  const anruf = speicher.createCall({ direction: "outbound", from: "+4930123456", to: "+4930654321", tenantId: mandant.id });
  const statusDerZeile = async () => {
    const { rows } = await db.query("SELECT status FROM call WHERE id = $1", [anruf.id]);
    return rows[0]?.status;
  };
  const ende = speicher.endCallRecord(anruf.id, "completed");

  await Promise.all([ende, warteBis(t, { quellen: [pgliteAenderungen] }, async () => (await statusDerZeile()) === "completed")]);
  await speicher.drainFlushes();
  assert.equal(await statusDerZeile(), "completed", "die Anrufzeile in der Datenbank zeigt den abgeschlossenen Anruf");
});

test("aussenweltAbfangen: eine Mail an Brevo und ein Vorfall melden je genau einmal und legen je einen Eintrag ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const echtesFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = echtesFetch;
  });
  const postfach = [];
  const vorfaelle = [];
  const { EventEmitter } = await import("node:events");
  const quelle = new EventEmitter();
  const zaehler = zaehleMeldungen(t, quelle);
  aussenweltAbfangen(postfach, vorfaelle, quelle);

  await abrufMitFrist(BREVO_VERSAND, { method: "POST", body: JSON.stringify({ subject: "Test" }) });
  assert.equal(zaehler.meldungen, 1, "die Mail an Brevo meldet genau einmal");
  assert.equal(postfach.length, 1, "die Mail liegt genau einmal im Postfach");

  await abrufMitFrist(VORFALL_EINGANG, { method: "POST", body: JSON.stringify({ title: "Vorfall" }) });
  assert.equal(zaehler.meldungen, 2, "der Vorfall meldet genau einmal");
  assert.equal(vorfaelle.length, 1, "der Vorfall liegt genau einmal bei den Vorfällen");
});

test("Attrappe: eine beantwortete Anfrage meldet genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await starteJsonAttrappe({ ok: true });
  t.after(() => attrappe.close());
  const zaehler = zaehleMeldungen(t, attrappe.ereignisse);

  const antwort = await abrufMitFrist(attrappe.url);
  await antwort.json();
  await warteBis(t, { quellen: [attrappe.ereignisse] }, () => zaehler.meldungen > 0);
  assert.equal(zaehler.meldungen, 1, "die Attrappe meldet nach der beantworteten Anfrage genau einmal");
});

test("OTLP-Empfänger: ein Export meldet genau einmal, und warteAufExport mit Kontext endet mit dem passenden Messwert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const zaehler = zaehleMeldungen(t, empfaenger.ereignisse);
  const warten = warteAufExport(empfaenger, (messung) => messung[MESSWERT], { ab: 0, t });

  const exportKoerper = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: MESSWERT, unit: "1", gauge: { dataPoints: [{ asInt: GEMELDETER_WERT }] } }] }] }] };
  const antwort = await abrufMitFrist(empfaenger.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(exportKoerper) });
  await antwort.arrayBuffer();

  const messung = await warten;
  assert.equal(wert(messung[MESSWERT].punkte), GEMELDETER_WERT, "warteAufExport endet mit dem Messwert des Exports");
  assert.equal(zaehler.meldungen, 1, "der Export meldet genau einmal");
});

test("beendeSchleifen mit Kontext: bei einer offenen Anfrage endet es erst, nachdem diese beantwortet ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwortSteuerung = {};
  const offeneAntwort = new Promise((erfuellen) => {
    antwortSteuerung.beantworten = () => erfuellen(okAntwort({}));
  });
  const anbieter = makeAnbieter(() => offeneAntwort);
  const anfrage = anbieter.fetch("https://el.test/v1/convai/conversations/conv_offen", { method: "GET" });
  assert.equal(anbieter.offen, 1);

  const ablauf = { beantwortet: false, beantwortetBeimEnde: null };
  const beenden = beendeSchleifen(leererZustand(), anbieter, t).then(() => {
    ablauf.beantwortetBeimEnde = ablauf.beantwortet;
  });
  assert.ok(await nochOffen(beenden), "solange die Anfrage offen ist, wartet beendeSchleifen");

  ablauf.beantwortet = true;
  antwortSteuerung.beantworten();
  await anfrage;
  await beenden;
  assert.equal(ablauf.beantwortetBeimEnde, true, "beendeSchleifen endet erst nach der Antwort auf die offene Anfrage");
});

test("Speicherdatei im Datenordner: ein Schreiben von store.json meldet über die Dateiwache, und warteBis endet mit dem geschriebenen Inhalt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const datenordner = fs.mkdtempSync(path.join(os.tmpdir(), "ereignisquelle-speicher-"));
  t.after(() => fs.rmSync(datenordner, { recursive: true, force: true }));
  const quelle = helfer.speicherAenderungen(datenordner);
  t.after(() => quelle.schliessen());
  const kennung = "ereignisquelle-speicher-mandant";
  const speicherdatei = path.join(datenordner, "store.json");
  const zwischendatei = path.join(datenordner, "store.json.neu");
  const haeltProzessWach = fs.watch(datenordner, { persistent: true });
  t.after(() => haeltProzessWach.close());

  const warten = warteBis(t, { quellen: [quelle] }, () => {
    if (!fs.existsSync(speicherdatei)) return undefined;
    const inhalt = JSON.parse(fs.readFileSync(speicherdatei, "utf8"));
    return inhalt.tenants.find((mandant) => mandant.id === kennung);
  });
  fs.writeFileSync(zwischendatei, JSON.stringify({ tenants: [{ id: kennung, status: "active" }] }));
  fs.renameSync(zwischendatei, speicherdatei);

  const gespeichert = await warten.finally(() => haeltProzessWach.close());
  assert.equal(gespeichert.id, kennung, "warteBis endet mit dem Eintrag, der in store.json geschrieben wurde");
});
