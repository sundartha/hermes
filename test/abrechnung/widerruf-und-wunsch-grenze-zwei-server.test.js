import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { zweiProzesseAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { uhrStellen } from "../helpers/test-uhr.js";
import { angaben, LOGIN_UMGEBUNG, macheRueckgaengig, neuerAnschluss, widerrufe } from "./widerruf-hilfen.js";

const ZEITGRENZE = { timeout: 180_000 };
const ZEITPUNKT = "2026-03-02T10:00:00.000Z";
const WEBSITE = "https://sundartha.com";
const HTTP_ANGENOMMEN = 204;
const HTTP_UNGUELTIG = 400;
const HTTP_UNBEKANNT = 404;
const WUENSCHE_JE_SERVER = 30;
const UNGUELTIGER_WIDERRUF = angaben({ email: "ohne-at" });
const UNBEKANNTER_SCHLUESSEL = { schluessel: "999999.11111111-2222-4333-8444-555555555555" };
const LEERER_WUNSCH = { wunsch: " " };
const ABGEWIESEN_FUER_15_MINUTEN = { status: 429, koerper: { error: "too_many_requests" }, wartenS: "900" };
const ABGEWIESEN_FUER_EINEN_TAG = { status: 429, koerper: { error: "too_many_requests" }, wartenS: "86400" };
const ZAEHLUNG_AUSGEFALLEN = { status: 503, koerper: { error: "service unavailable" }, wartenS: "5", lesbarFuer: WEBSITE };

async function wuensche(server, wunsch, { von = neuerAnschluss(), origin = WEBSITE } = {}) {
  const antwort = await abrufMitFrist(`${server.localUrl}/api/wunsch`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": von, origin },
    body: JSON.stringify(wunsch),
  });
  const text = await antwort.text();
  return { status: antwort.status, koerper: text === "" ? null : JSON.parse(text), kopf: (name) => antwort.headers.get(name) };
}

const absage = ({ status, koerper, kopf }) => ({ status, koerper, wartenS: kopf("retry-after") });
const absageMitFreigabe = (antwort) => ({ ...absage(antwort), lesbarFuer: antwort.kopf("access-control-allow-origin") });

async function zehnVersucheBeimWiderruf({ a, b }, von) {
  const stati = [];
  for (const server of [a, a, a, b, b]) stati.push((await widerrufe(server, UNGUELTIGER_WIDERRUF, { von })).status);
  for (const server of [a, a, b, b, b]) stati.push((await macheRueckgaengig(server, UNBEKANNTER_SCHLUESSEL, { von })).status);
  return stati;
}

async function starteWelt(t) {
  if (process.env.CI && !process.env[POSTGRES_VARIABLE]) assert.fail(`${POSTGRES_VARIABLE} fehlt in der CI, der Test darf nicht überspringen`);
  const datenbank = await echteDatenbankMitRolle(t);
  if (!datenbank) return null;
  const { a, b } = await zweiProzesseAnAdresse(t, datenbank.adresse, LOGIN_UMGEBUNG);
  for (const server of [a, b]) await uhrStellen(server, ZEITPUNKT);
  const sql = async (text) => (await mitVerbindung(datenbank.adresse, (verbindung) => verbindung.query(text))).rows;
  return { a, b, sql };
}

test("Widerruf und Kundenwunsch an zwei Servern mit gemeinsamer Datenbank", ZEITGRENZE, async (t) => {
  const welt = await starteWelt(t);
  if (!welt) return;
  const { a, b, sql } = welt;

  await t.test("Verteilt ein Kunde 10 Versuche zum Widerrufen und Rückgängigmachen auf beide Server, weisen ihn danach beide für 15 Minuten ab", async () => {
    const von = neuerAnschluss();

    const geprueft = await zehnVersucheBeimWiderruf(welt, von);

    assert.deepEqual(geprueft, [...Array(5).fill(HTTP_UNGUELTIG), ...Array(5).fill(HTTP_UNBEKANNT)], "die ersten 10 Versuche prüft Hermes");
    assert.deepEqual(absage(await widerrufe(a, UNGUELTIGER_WIDERRUF, { von })), ABGEWIESEN_FUER_15_MINUTEN, "Widerrufen am ersten Server");
    assert.deepEqual(absage(await macheRueckgaengig(b, UNBEKANNTER_SCHLUESSEL, { von })), ABGEWIESEN_FUER_15_MINUTEN, "Rückgängigmachen am zweiten Server");
  });

  await t.test("Hat ein Kunde seine 10 Versuche beim Widerruf verbraucht, kann er noch einen Wunsch schicken, und ein anderer Kunde kann widerrufen", async () => {
    const von = neuerAnschluss();
    await zehnVersucheBeimWiderruf(welt, von);

    const eigenerWunsch = await wuensche(b, LEERER_WUNSCH, { von });
    const andererKunde = await widerrufe(b, UNGUELTIGER_WIDERRUF, { von: neuerAnschluss() });

    assert.equal(eigenerWunsch.status, HTTP_UNGUELTIG, "den leeren Wunsch prüft Hermes, statt ihn abzuweisen");
    assert.equal(andererKunde.status, HTTP_UNGUELTIG, "den Widerruf des anderen prüft Hermes, statt ihn abzuweisen");
  });

  await t.test("Schickt ein Besucher 3 Wünsche an einen Server und 2 an den anderen, weisen ihn danach beide für 15 Minuten ab", async () => {
    const von = neuerAnschluss();

    const geprueft = [];
    for (const server of [a, a, a, b, b]) geprueft.push((await wuensche(server, LEERER_WUNSCH, { von })).status);

    assert.deepEqual(geprueft, Array(5).fill(HTTP_UNGUELTIG), "die ersten 5 Wünsche prüft Hermes");
    assert.deepEqual(absage(await wuensche(a, LEERER_WUNSCH, { von })), ABGEWIESEN_FUER_15_MINUTEN, "der nächste Wunsch am ersten Server");
    assert.deepEqual(absage(await wuensche(b, LEERER_WUNSCH, { von })), ABGEWIESEN_FUER_15_MINUTEN, "der nächste Wunsch am zweiten Server");
  });

  await t.test("Beide Server nehmen zusammen 60 Wünsche am Tag an und speichern keinen weiteren; ungültige Wünsche und die von Programmen zählen nicht mit", async () => {
    for (const server of [a, b]) {
      assert.equal((await wuensche(server, LEERER_WUNSCH)).status, HTTP_UNGUELTIG, "ein ungültiger Wunsch");
      assert.equal((await wuensche(server, { wunsch: "Werbung", website: "https://werbung.example" })).status, HTTP_ANGENOMMEN, "ein Programm füllt das unsichtbare Feld aus");
    }

    const angenommen = [];
    for (let nummer = 1; nummer <= WUENSCHE_JE_SERVER; nummer += 1) {
      for (const server of [a, b]) angenommen.push((await wuensche(server, { wunsch: "Tageswunsch" })).status);
    }

    assert.deepEqual(angenommen, Array(60).fill(HTTP_ANGENOMMEN), "die ersten 60 Wünsche nimmt Hermes an");
    assert.deepEqual(absage(await wuensche(a, { wunsch: "Einer zu viel" })), ABGEWIESEN_FUER_EINEN_TAG, "der nächste Wunsch am ersten Server");
    assert.deepEqual(absage(await wuensche(b, { wunsch: "Einer zu viel" })), ABGEWIESEN_FUER_EINEN_TAG, "der nächste Wunsch am zweiten Server");
    assert.deepEqual(await sql("SELECT wunsch, count(*)::int AS anzahl FROM kundenwunsch GROUP BY wunsch"), [{ wunsch: "Tageswunsch", anzahl: 60 }], "gespeicherte Wünsche");
  });

  await t.test("Fällt die Zählung der Versuche in der Datenbank aus, bekommt der Kunde bei Widerruf, Rückgängigmachen und Wunsch 503, und unsere Website kann den Grund lesen", async () => {
    await sql("ALTER TABLE login_bremse RENAME TO login_bremse_weg");
    try {
      assert.deepEqual(absageMitFreigabe(await widerrufe(a, UNGUELTIGER_WIDERRUF, { origin: WEBSITE })), ZAEHLUNG_AUSGEFALLEN, "Widerrufen");
      assert.deepEqual(absageMitFreigabe(await macheRueckgaengig(a, UNBEKANNTER_SCHLUESSEL, { origin: WEBSITE })), ZAEHLUNG_AUSGEFALLEN, "Rückgängigmachen");
      assert.deepEqual(absageMitFreigabe(await wuensche(a, LEERER_WUNSCH)), ZAEHLUNG_AUSGEFALLEN, "Wunsch");
    } finally {
      await sql("ALTER TABLE login_bremse_weg RENAME TO login_bremse");
    }
  });
});
