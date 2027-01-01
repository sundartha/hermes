import { test } from "node:test";
import assert from "node:assert/strict";
import { makeBrevoMailer, verifyBrevoAccount } from "../../src/betrieb/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { pruefeNaht } from "./naht-frist.mjs";

const API_KEY = "xkeysib-should-never-leak-9f8a7b6c5d4e";
const BREVO = "https://api.brevo.com";
const FROM = "kuendigung@sundartha.example";
const TO = "kunde@example.test";

function mailConfig(over = {}) {
  return withConfigNamespaces({ brevoApiBase: BREVO, brevoApiKey: API_KEY, mailFrom: FROM, ...over });
}

function fakeFetch(responses) {
  const calls = [];
  let i = 0;
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return r;
  };
  fn.calls = calls;
  return fn;
}

function okResponse() {
  return Response.json({ messageId: "<1@smtp-relay.mailin.fr>" }, { status: 201 });
}

test("Pflichttest 1: sendMail ruft POST /v3/smtp/email mit Empfaenger/Absender/Betreff/Text auf", async () => {
  const _fetch = fakeFetch([okResponse()]);
  const mailer = makeBrevoMailer(mailConfig(), { _fetch });

  await mailer.sendMail({ to: TO, subject: "Bestätigung Ihrer Kündigung", text: "Hallo,\n\ninhalt" });

  assert.equal(_fetch.calls.length, 1, "genau EIN HTTP-Aufruf");
  const { url, opts } = _fetch.calls[0];
  assert.equal(url, "https://api.brevo.com/v3/smtp/email");
  assert.equal(opts.method, "POST");
  assert.equal(opts.headers["api-key"], API_KEY);
  assert.equal(opts.headers["content-type"], "application/json");

  const body = JSON.parse(opts.body);
  assert.deepEqual(body.sender, { email: FROM });
  assert.deepEqual(body.to, [{ email: TO }]);
  assert.equal(body.subject, "Bestätigung Ihrer Kündigung");
  assert.equal(body.textContent, "Hallo,\n\ninhalt");
});

test("Brevo-Mail mit HTML-Fassung: Text und HTML kommen beide bei Brevo an", async () => {
  const _fetch = fakeFetch([okResponse()]);
  await makeBrevoMailer(mailConfig(), { _fetch }).sendMail({ to: TO, subject: "s", text: "Hallo", html: "<p>Hallo</p>" });

  const [{ opts }] = _fetch.calls;
  const { textContent, htmlContent } = JSON.parse(opts.body);
  assert.deepEqual({ textContent, htmlContent }, { textContent: "Hallo", htmlContent: "<p>Hallo</p>" });
});

test("Brevo-Mail ohne HTML-Fassung: das Feld für HTML fehlt ganz", async () => {
  const _fetch = fakeFetch([okResponse()]);
  await makeBrevoMailer(mailConfig(), { _fetch }).sendMail({ to: TO, subject: "s", text: "Hallo" });

  const [{ opts }] = _fetch.calls;
  const body = JSON.parse(opts.body);
  assert.equal(body.textContent, "Hallo");
  assert.ok(!("htmlContent" in body), `htmlContent: ${body.htmlContent}`);
});

test("Brevo-Mail mit PDF: Brevo bekommt den Anhang mit Dateiname und Inhalt in Base64", async () => {
  const _fetch = fakeFetch([okResponse()]);
  await makeBrevoMailer(mailConfig(), { _fetch }).sendMail({ to: TO, subject: "s", text: "Hallo", anhang: { name: "AGB.pdf", inhalt: "JVBERi0=" } });

  const [{ opts }] = _fetch.calls;
  assert.deepEqual(JSON.parse(opts.body).attachment, [{ name: "AGB.pdf", content: "JVBERi0=" }]);
});

test("Brevo-Mail ohne Anhang: das Feld für Anhänge fehlt ganz", async () => {
  const _fetch = fakeFetch([okResponse()]);
  await makeBrevoMailer(mailConfig(), { _fetch }).sendMail({ to: TO, subject: "s", text: "Hallo", anhang: null });

  const [{ opts }] = _fetch.calls;
  assert.ok(!("attachment" in JSON.parse(opts.body)), opts.body);
});

for (const { fall, antwort, messageId } of [
  { fall: "Nennt Brevo eine Kennung, gibt der Versand sie als Nachweis zurück", antwort: '{"messageId":"<1@smtp-relay.mailin.fr>"}', messageId: "<1@smtp-relay.mailin.fr>" },
  { fall: "Nimmt Brevo die Mail ohne Kennung an, gilt sie als verschickt, ohne Nachweis", antwort: "{}", messageId: null },
  { fall: "Nennt Brevo eine Zahl statt einer Kennung, gilt die Mail als verschickt, ohne Nachweis", antwort: '{"messageId":1}', messageId: null },
  { fall: "Nimmt Brevo die Mail mit dem Inhalt null an, gilt sie als verschickt, ohne Nachweis", antwort: "null", messageId: null },
  { fall: "Ist Brevos Zusage kein JSON, gilt die Mail als verschickt, ohne Nachweis", antwort: "<html>", messageId: null },
]) {
  test(fall, async () => {
    const _fetch = async () => new Response(antwort, { status: 201 });
    assert.deepEqual(await makeBrevoMailer(mailConfig(), { _fetch }).sendMail({ to: TO, subject: "s", text: "t" }), { messageId });
  });
}

test("Lehnt Brevo eine Mail ab, nennt der Fehler nur den Statuscode, weder die Empfaengeradresse aus der Antwort noch den API-Schluessel", async () => {
  const _fetch = async () => Response.json({ code: "unauthorized", message: `invalid recipient ${TO}` }, { status: 401 });

  await assert.rejects(makeBrevoMailer(mailConfig(), { _fetch }).sendMail({ to: TO, subject: "s", text: "t" }), (fehler) => {
    assert.equal(fehler.code, "http_401");
    assert.equal(fehler.message.includes(TO), false, `die Meldung nennt die Adresse: ${fehler.message}`);
    assert.equal(fehler.message.includes(API_KEY), false, "die Meldung nennt den API-Schluessel");
    return true;
  });
});

test("verifyBrevoAccount: ruft GET /v3/account mit api-key-Header auf, wirft NICHT bei Erfolg", async () => {
  const _fetch = fakeFetch([{ ok: true, status: 200 }]);

  await assert.doesNotReject(verifyBrevoAccount(mailConfig(), { _fetch }));

  assert.equal(_fetch.calls.length, 1);
  const { url, opts } = _fetch.calls[0];
  assert.equal(url, "https://api.brevo.com/v3/account");
  assert.equal(opts.headers["api-key"], API_KEY);
});

test("verifyBrevoAccount: Provider-Fehler -> wirft mit http_<status>-Code, keine Mail verschickt", async () => {
  const _fetch = fakeFetch([{ ok: false, status: 401 }]);

  await assert.rejects(verifyBrevoAccount(mailConfig(), { _fetch }), (err) => {
    assert.equal(err.code, "http_401");
    return true;
  });
  assert.equal(_fetch.calls.length, 1);
  assert.equal(_fetch.calls[0].url, "https://api.brevo.com/v3/account");
});

const MAIL_SENDEN_FRIST_MS = 10_000;
const KONTO_PRUEFEN_FRIST_MS = 5_000;

test("Brevo-Fristen: antwortet Brevo auf die Mail nicht, bricht sendMail nach 10 Sekunden ab", async () => {
  const mailer = makeBrevoMailer(mailConfig(), { _fetch: antwortetNie });

  const fristen = await mitKurzerFrist(() =>
    assert.rejects(mailer.sendMail({ to: TO, subject: "s", text: "t" }), { name: "TimeoutError" }),
  );

  assert.deepEqual(fristen, [MAIL_SENDEN_FRIST_MS]);
});

test("Brevo-Fristen: antwortet Brevo auf die Kontoprüfung nicht, bricht verifyBrevoAccount nach 5 Sekunden ab", async () => {
  const fristen = await mitKurzerFrist(() =>
    assert.rejects(verifyBrevoAccount(mailConfig(), { _fetch: antwortetNie }), { name: "TimeoutError" }),
  );

  assert.deepEqual(fristen, [KONTO_PRUEFEN_FRIST_MS]);
});

test("Brevo-Kontoprüfung: ohne eingereichtes fetch geht die Anfrage mit Frist hinaus", () =>
  pruefeNaht(() => verifyBrevoAccount(mailConfig()), [KONTO_PRUEFEN_FRIST_MS]));

for (const { fall, basis, to, anfragen } of [
  { fall: "Das echte Brevo bekommt keine Mail an einen erfundenen Kunden aus dem Lasttest", basis: "https://api.brevo.com", to: "k6-1-kunde-27@last.invalid", anfragen: 0 },
  { fall: "Das echte Brevo bekommt die Mail an einen Kunden", basis: "https://api.brevo.com", to: "kunde@example.test", anfragen: 1 },
  { fall: "Der Nachbau im Lasttest bekommt die Mail an den erfundenen Kunden", basis: "http://127.0.0.1:4010", to: "k6-1-kunde-27@last.invalid", anfragen: 1 },
]) {
  test(fall, async () => {
    const _fetch = fakeFetch([okResponse()]);
    const mailer = makeBrevoMailer(mailConfig({ brevoApiBase: basis }), { _fetch });

    await mailer.sendMail({ to, subject: "Betreff", text: "Text" }).catch(() => {});

    assert.equal(_fetch.calls.length, anfragen, "Anfragen an Brevo");
  });
}
