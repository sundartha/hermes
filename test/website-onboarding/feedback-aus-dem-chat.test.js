import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteHermesAmNachbau, UNSERE_ADRESSE } from "../abrechnung/widerruf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { anmeldenAls } from "../helpers/handy-verbinden.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { mcpPost, readToolResult } from "../helpers.js";

const FEEDBACK_JE_KUNDE_AM_TAG = 10;
const FEEDBACK_AM_TAG = 60;
const STUNDEN_25_MS = 90_000_000;
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

const { srv, mails, nachbau } = await starteHermesAmNachbau({ after });

async function kunde(tenantId, rolle = "user") {
  await srv.sql("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'DE')", [tenantId]);
  const cookie = await anmeldenAls(srv.sql, tenantId);
  await srv.sql("UPDATE account SET role = $2 WHERE tenant_id = $1", [tenantId, rolle]);
  return cookie;
}

const betreiber = await kunde("t_feedback_betreiber", "admin");
await kunde("t_feedback_erika");

async function schicke(felder, { von = "t_feedback_erika", kopf = {} } = {}) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(von && { "x-internal-tenant": von }), ...kopf },
    body: JSON.stringify({ language: "de", ...felder }),
  });
  return { status: antwort.status, inhalt: await antwort.json() };
}

async function schickeUeberWerkzeug(feedback) {
  const aufruf = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_feedback", arguments: { feedback, language: "de" } } };
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, aufruf));
}

async function gelesenMit(inhalt) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/admin/wuensche`, { headers: { cookie: betreiber } });
  assert.equal(antwort.status, 200);
  const { wuensche } = await antwort.json();
  return wuensche.filter(({ wunsch }) => wunsch.includes(inhalt));
}

test("Ein Kunde schickt Feedback aus dem Chat: Der Betreiber liest es bei den Kundenwünschen, erkennt den Chat als Herkunft und sieht kein Konto dazu", async () => {
  assert.deepEqual(await schicke({ feedback: "  Bitte auch\r\nSMS schreiben. ", language: "fr" }), { status: 200, inhalt: { received: true, reply_by_email: false } });

  const [{ id, eingegangenAt, ...feedback }] = await gelesenMit("SMS schreiben");
  assert.match(id, /^\d+$/);
  assert.equal(eingegangenAt.slice(0, 16), "2026-12-23T14:10");
  assert.deepEqual(feedback, { wunsch: "Bitte auch\nSMS schreiben.", email: null, sprache: "fr", herkunft: "chat" });
});

test("Der Kunde erlaubt eine Antwort: Der Betreiber sieht die E-Mail-Adresse seines Kontos, die Antwort an den Chat nennt sie nicht", async () => {
  const antwort = await schicke({ feedback: "Antwortet mir gern", reply_by_email: true });

  assert.deepEqual(antwort, { status: 200, inhalt: { received: true, reply_by_email: true } });
  assert.equal((await gelesenMit("Antwortet mir gern"))[0].email, "t_feedback_erika@handy.invalid");
});

test("Zum Konto gibt es keine E-Mail-Adresse: Das Feedback kommt an, und der Kunde erfährt, dass keine Antwort möglich ist", async () => {
  await srv.sql("INSERT INTO tenant (id, status, kyc_level, country) VALUES ('t_feedback_ohne_adresse', 'active', 'card', 'DE')");
  const antwort = await schicke({ feedback: "Ohne Adresse", reply_by_email: true }, { von: "t_feedback_ohne_adresse" });

  assert.deepEqual(antwort, { status: 200, inhalt: { received: true, reply_by_email: false } });
  assert.equal((await gelesenMit("Ohne Adresse"))[0].email, null);
});

test("Zu jedem Feedback bekommen wir eine Mail mit dem Link zur Ansicht; der Text steht weder in der Mail noch im Log", async (t) => {
  const vorher = (await mails()).length;
  await schicke({ feedback: "Vertrauliches Feedback" });
  await nachbau.warteAufAnfragen(t, MAILVERSAND, vorher + 1);

  const neue = (await mails()).slice(vorher);
  assert.deepEqual(neue.map(({ an, betreff }) => ({ an, betreff })), [{ an: UNSERE_ADRESSE, betreff: "Neues Feedback aus dem Chat" }]);
  assert.match(neue[0].text, /^Ein Kunde hat aus dem Chat Feedback geschickt\.\n\nHier könnt ihr es lesen:\nhttps?:\/\/[^\s/]+\/app\/wuensche$/);
  assert.ok(!JSON.stringify(neue).includes("Vertrauliches Feedback"), "der Text steht nicht in der Mail");
  assert.ok(!srv.stdout.includes("Vertrauliches Feedback"), "der Text steht nicht im Log");
});

for (const { fall, felder } of [
  { fall: "ohne Text", felder: { feedback: " \n " } },
  { fall: "mit mehr als 2000 Zeichen", felder: { feedback: "x".repeat(2001) } },
  { fall: "ohne gültige Sprache", felder: { feedback: "Sprache kaputt", language: "??" } },
]) {
  test(`Feedback ${fall} wird mit 400 abgelehnt und nicht gespeichert`, async () => {
    const vorher = await gelesenMit("");
    assert.deepEqual(await schicke(felder), { status: 400, inhalt: { error: "invalid_body" } });
    assert.deepEqual(await gelesenMit(""), vorher);
  });
}

test("Von außerhalb des Servers lässt sich kein Feedback im Namen eines Kunden schicken", async () => {
  assert.deepEqual(await schicke({ feedback: "Untergeschoben" }, { kopf: { "x-forwarded-for": "203.0.113.9" } }), { status: 403, inhalt: { error: "forbidden" } });
  assert.deepEqual(await gelesenMit("Untergeschoben"), []);
});

test("Die Datenbank fällt aus: Der Kunde erfährt, dass sein Feedback nicht ankam; danach klappt es wieder", async (t) => {
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "kundenwunsch", bei: "INSERT" });
  assert.deepEqual(await schicke({ feedback: "Geheimes Feedback" }), { status: 503, inhalt: { error: "not_saved" } });
  assert.ok(!srv.stdout.includes("Geheimes Feedback"), "der Text steht nicht im Log");

  await stoerung.beheben();
  assert.equal((await schicke({ feedback: "Zweiter Versuch" })).status, 200);
});

test("Der Assistent schickt Feedback über das Werkzeug send_feedback: Es kommt beim Betreiber an", async () => {
  const ergebnis = await schickeUeberWerkzeug("Über das Werkzeug");

  assert.deepEqual(ergebnis.structuredContent, { received: true, reply_by_email: false });
  assert.deepEqual((await gelesenMit("Über das Werkzeug")).map(({ herkunft }) => herkunft), ["chat"]);
});

test("Steht im Feedback eine Kartennummer, nimmt das Werkzeug es nicht an, und niemand speichert sie", async () => {
  const ergebnis = await schickeUeberWerkzeug("Meine Karte 4242 4242 4242 4242 ging nicht");

  assert.equal(ergebnis.isError, true);
  assert.match(ergebnis.content[0].text, /card/i);
  assert.deepEqual(await gelesenMit("Meine Karte"), []);
});

test("Ist die Tagesgrenze erreicht, erfährt der Assistent, dass das Feedback nicht ankam und wann es wieder geht", async () => {
  await uhrVorstellen(srv, STUNDEN_25_MS);
  for (let nummer = 1; nummer <= FEEDBACK_JE_KUNDE_AM_TAG; nummer += 1) assert.notEqual((await schickeUeberWerkzeug(`Werkzeug ${nummer}`)).isError, true, `Feedback ${nummer}`);

  const ergebnis = await schickeUeberWerkzeug("Eins zu viel");
  assert.equal(ergebnis.isError, true);
  assert.match(ergebnis.content[0].text, /^Not sent: a lot of feedback has already arrived today\. Please try again tomorrow\./);
});

test("Abgelehnte Eingaben zählen nicht zur Tagesgrenze: Nach 10-mal nur Leerzeichen kommt das nächste richtige Feedback an", async () => {
  await uhrVorstellen(srv, STUNDEN_25_MS);
  for (let nummer = 1; nummer <= FEEDBACK_JE_KUNDE_AM_TAG; nummer += 1) assert.equal((await schicke({ feedback: "   " })).status, 400, `Eingabe ${nummer}`);

  assert.equal((await schicke({ feedback: "Jetzt mit Text" })).status, 200);
});

test("Ein Kunde schickt höchstens 10-mal am Tag Feedback, andere sind nicht betroffen; am nächsten Tag geht es wieder", async () => {
  await uhrVorstellen(srv, STUNDEN_25_MS);
  for (let nummer = 1; nummer <= FEEDBACK_JE_KUNDE_AM_TAG; nummer += 1) assert.equal((await schicke({ feedback: `Nummer ${nummer}` })).status, 200, `Feedback ${nummer}`);

  assert.equal((await schicke({ feedback: "Eins zu viel" })).status, 429);
  assert.equal((await schicke({ feedback: "Von nebenan" }, { von: "t_feedback_betreiber" })).status, 200);
  await uhrVorstellen(srv, STUNDEN_25_MS);
  assert.equal((await schicke({ feedback: "Neuer Tag" })).status, 200);
});

test("Von allen Kunden zusammen kommen höchstens 60-mal am Tag Feedback und Hinweis-Mail; Wünsche von der Startseite gehen dann noch durch", async () => {
  await uhrVorstellen(srv, STUNDEN_25_MS);
  for (let nummer = 0; nummer < FEEDBACK_AM_TAG; nummer += 1) assert.equal((await schicke({ feedback: "Flut" }, { von: `t_flut_${nummer % 6}` })).status, 200, `Feedback ${nummer + 1}`);

  assert.equal((await schicke({ feedback: "Eins zu viel" })).status, 429);
  const wunsch = await abrufMitFrist(`${srv.localUrl}/api/wunsch`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "10.99.0.1" }, body: "wunsch=Von+der+Startseite" });
  assert.equal(wunsch.status, 204);
});
