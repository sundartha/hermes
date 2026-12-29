import assert from "node:assert/strict";
import { after, test } from "node:test";

import { neuerAnschluss, starteHermesAmNachbau, starteHermesMitUhr, UNSERE_ADRESSE } from "../abrechnung/widerruf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";

const WEBSITE = "https://sundartha.com";
const MINUTEN_14_MS = 840_000;
const MINUTEN_2_MS = 120_000;
const STUNDEN_25_MS = 90_000_000;
const VERSUCHE_JE_ANSCHLUSS = 5;
const MAILS_AM_TAG = 60;

const { srv, mails, lehneMailAb, nachbau } = await starteHermesAmNachbau({ after });

async function wuensche(felder, { von = neuerAnschluss(), origin = WEBSITE, bei = srv } = {}) {
  const antwort = await abrufMitFrist(`${bei.localUrl}/api/wunsch`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": von, origin },
    body: new URLSearchParams(felder).toString(),
  });
  return { status: antwort.status, text: await antwort.text(), kopf: (name) => antwort.headers.get(name) };
}

async function mailsMit(inhalt) {
  return (await mails()).filter(({ text }) => text.includes(inhalt)).map(({ an, betreff, text }) => ({ an, betreff, text }));
}

test("Ein Besucher schickt einen Wunsch mit E-Mail-Adresse: Wir bekommen ihn als Mail und können antworten, der Besucher bekommt keine Mail", async () => {
  const antwort = await wuensche({ wunsch: "  Hermes soll auch\r\nSMS schreiben.  ", email: "erika@kunde.example", sprache: "de" });

  assert.equal(antwort.status, 204);
  assert.equal(antwort.kopf("access-control-allow-origin"), WEBSITE, "die Webseite darf lesen, dass es geklappt hat");
  assert.deepEqual(await mailsMit("SMS schreiben"), [
    {
      an: UNSERE_ADRESSE,
      betreff: "Kundenwunsch: Hermes soll auch SMS schreiben.",
      text: "Über „Was wünschst du dir?“ auf der Startseite kam dieser Wunsch:\n\nHermes soll auch\nSMS schreiben.\n\nAntwort an: erika@kunde.example (selbst eingetragen, nicht geprüft)\nSprache der Seite: Deutsch",
    },
  ]);
  assert.ok(!srv.stdout.includes("erika@kunde.example"), "die Adresse steht nicht im Log");
});

test("Ein langer Wunsch ohne E-Mail-Adresse kommt vollständig an, im Betreff steht nur sein Anfang", async () => {
  const wunsch = `Please add a calendar that ${"really ".repeat(20)}works`;
  assert.equal((await wuensche({ wunsch, email: "", sprache: "en" })).status, 204);

  const [mail] = await mailsMit("Please add a calendar");
  assert.equal(mail.betreff, "Kundenwunsch: Please add a calendar that really really really really");
  assert.ok(mail.text.includes(wunsch));
  assert.ok(mail.text.endsWith("Ohne E-Mail-Adresse geschickt, eine Antwort ist nicht möglich.\nSprache der Seite: Englisch"));
});

test("Fehlt die Sprache der Seite, gilt der Wunsch als deutsch", async () => {
  assert.equal((await wuensche({ wunsch: "Ohne Sprache geschickt" })).status, 204);

  const [mail] = await mailsMit("Ohne Sprache geschickt");
  assert.ok(mail.text.endsWith("\nSprache der Seite: Deutsch"), mail.text);
});

test("Ein Wunsch mit Absätzen steht im Betreff in einer Zeile mit einfachen Leerzeichen", async () => {
  assert.equal((await wuensche({ wunsch: "Trag Termine ein.\n\n\tUnd erinnere mich.", email: "", sprache: "de" })).status, 204);

  const [mail] = await mailsMit("Trag Termine ein.");
  assert.equal(mail.betreff, "Kundenwunsch: Trag Termine ein. Und erinnere mich.");
});

for (const { fall, felder } of [
  { fall: "ohne Text", felder: { wunsch: " \n ", email: "leer@kunde.example" } },
  { fall: "mit mehr als 2000 Zeichen", felder: { wunsch: "x".repeat(2001), email: "lang@kunde.example" } },
  { fall: "mit einer Adresse ohne @", felder: { wunsch: "Adresse kaputt", email: "ohne-at" } },
]) {
  test(`Ein Wunsch ${fall} wird mit 400 abgelehnt, keine Mail geht raus`, async () => {
    const vorher = (await mails()).length;
    const antwort = await wuensche(felder);
    assert.equal(antwort.status, 400);
    assert.deepEqual(JSON.parse(antwort.text), { error: "invalid_body" });
    assert.equal((await mails()).length, vorher);
  });
}

test("Ein Programm füllt das unsichtbare Feld aus: Es erfährt nichts davon, bei uns kommt keine Mail an", async () => {
  assert.equal((await wuensche({ wunsch: "Billige Uhren kaufen", website: "https://werbung.example" })).status, 204);
  assert.deepEqual(await mailsMit("Billige Uhren"), []);
});

test("Eine fremde Webseite darf die Antwort nicht lesen", async () => {
  const antwort = await wuensche({ wunsch: "Von woanders" }, { origin: "https://fremd.example" });
  assert.equal(antwort.kopf("access-control-allow-origin"), null);
});

test("Der Mailversand fällt aus: Der Besucher erfährt, dass sein Wunsch nicht ankam, und nichts davon steht im Log; danach klappt es wieder", async () => {
  const stoerung = await lehneMailAb(UNSERE_ADRESSE);
  const antwort = await wuensche({ wunsch: "Geheimer Wunsch", email: "ausfall@kunde.example" });

  assert.equal(antwort.status, 503);
  assert.deepEqual(JSON.parse(antwort.text), { error: "not_sent" });
  for (const angabe of ["Geheimer Wunsch", "ausfall@kunde.example"]) assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);

  await nachbau.nimmZurueck(stoerung);
  assert.equal((await wuensche({ wunsch: "Zweiter Versuch" })).status, 204);
});

test("Ist kein Mailversand eingerichtet, erfährt der Besucher, dass sein Wunsch nicht ankam, und der Betreiber sieht an der Antwort den Grund", async (t) => {
  const ohneMail = await starteHermesMitUhr({});
  t.after(() => ohneMail.stop());

  const antwort = await wuensche({ wunsch: "Kommt nicht an" }, { bei: ohneMail });
  assert.equal(antwort.status, 503);
  assert.deepEqual(JSON.parse(antwort.text), { error: "mail_not_configured" });
});

test("Der 6. Wunsch desselben Anschlusses in 15 Minuten bekommt 429, andere sind nicht betroffen; danach geht es wieder", async () => {
  const von = neuerAnschluss();
  for (let nummer = 1; nummer <= VERSUCHE_JE_ANSCHLUSS; nummer += 1) assert.equal((await wuensche({ wunsch: " " }, { von })).status, 400, `Versuch ${nummer}`);

  assert.equal((await wuensche({ wunsch: "Noch einer" }, { von })).status, 429);
  assert.equal((await wuensche({ wunsch: "Vom Nachbarn" })).status, 204);
  await uhrVorstellen(srv, MINUTEN_14_MS);
  assert.equal((await wuensche({ wunsch: "Zu früh" }, { von })).status, 429, "nach 14 Minuten noch gesperrt");
  await uhrVorstellen(srv, MINUTEN_2_MS);
  assert.equal((await wuensche({ wunsch: "Wieder da" }, { von })).status, 204);
});

test("Mehr als 60 Wünsche am Tag kommen nicht durch, damit genug Mails für Kunden übrig bleiben; am nächsten Tag geht es wieder", async () => {
  await uhrVorstellen(srv, STUNDEN_25_MS);
  for (let nummer = 1; nummer <= MAILS_AM_TAG; nummer += 1) assert.equal((await wuensche({ wunsch: `Flut ${nummer}` })).status, 204, `Wunsch ${nummer}`);

  assert.equal((await wuensche({ wunsch: "Einer zu viel" })).status, 429);
  assert.deepEqual(await mailsMit("Einer zu viel"), []);
  await uhrVorstellen(srv, STUNDEN_25_MS);
  assert.equal((await wuensche({ wunsch: "Neuer Tag" })).status, 204);
});
