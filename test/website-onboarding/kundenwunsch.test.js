import assert from "node:assert/strict";
import { after, test } from "node:test";

import { neuerAnschluss, starteHermesAmNachbau, starteHermesMitUhr, UNSERE_ADRESSE } from "../abrechnung/widerruf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { anmeldenAls } from "../helpers/handy-verbinden.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";

const WEBSITE = "https://sundartha.com";
const MINUTEN_14_MS = 840_000;
const MINUTEN_2_MS = 120_000;
const STUNDEN_25_MS = 90_000_000;
const VERSUCHE_JE_ANSCHLUSS = 5;
const WUENSCHE_AM_TAG = 60;
const WUENSCHE_JE_SEITE = 50;
const BETREIBER_PFAD = "/api/admin/wuensche";
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

const ZWEI_BETREIBER = Object.freeze({ ADMIN_EMAILS: "t_betreiber@handy.invalid,t_betreiber_ohne_abo@handy.invalid" });

const { srv, mails, lehneMailAb, nachbau } = await starteHermesAmNachbau({ after }, [], ZWEI_BETREIBER);

async function wuensche(felder, { von = neuerAnschluss(), origin = WEBSITE, bei = srv } = {}) {
  const antwort = await abrufMitFrist(`${bei.localUrl}/api/wunsch`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": von, origin },
    body: new URLSearchParams(felder).toString(),
  });
  return { status: antwort.status, text: await antwort.text(), kopf: (name) => antwort.headers.get(name) };
}

async function anmeldung(tenantId, { rolle = "user", status = "active", bei = srv } = {}) {
  await bei.sql("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, $2, 'card', 'DE')", [tenantId, status]);
  const cookie = await anmeldenAls(bei.sql, tenantId);
  await bei.sql("UPDATE account SET role = $2 WHERE tenant_id = $1", [tenantId, rolle]);
  return cookie;
}

const betreiber = await anmeldung("t_betreiber");
const betreiberOhneAbo = await anmeldung("t_betreiber_ohne_abo", { status: "suspended" });
const kunde = await anmeldung("t_kunde");
const kundeOhneAbo = await anmeldung("t_kunde_ohne_abo", { status: "suspended" });
const nurInDatenbankAdmin = await anmeldung("t_nur_rolle", { rolle: "admin" });

async function frage(pfad, { cookie = betreiber, method = "GET", bei = srv } = {}) {
  const antwort = await abrufMitFrist(`${bei.localUrl}${pfad}`, { method, headers: cookie ? { cookie } : {} });
  const text = await antwort.text();
  return { status: antwort.status, inhalt: text && JSON.parse(text) };
}

const loesche = (id, angaben) => frage(`${BETREIBER_PFAD}/${id}/loeschen`, { method: "POST", ...angaben });

async function gespeichertMit(inhalt, angaben) {
  const { inhalt: seite } = await frage(BETREIBER_PFAD, angaben);
  return seite.wuensche.filter(({ wunsch }) => wunsch.includes(inhalt));
}

test("Ein Besucher schickt einen Wunsch mit E-Mail-Adresse: Der Betreiber liest ihn mit Eingangszeit und Sprache und kann antworten", async () => {
  const antwort = await wuensche({ wunsch: "  Hermes soll auch\r\nSMS schreiben.  ", email: "erika@kunde.example", sprache: "en" });

  assert.equal(antwort.status, 204);
  assert.equal(antwort.kopf("access-control-allow-origin"), WEBSITE, "die Webseite darf lesen, dass es geklappt hat");
  const [{ id, eingegangenAt, ...wunsch }] = await gespeichertMit("SMS schreiben");
  assert.match(id, /^\d+$/);
  assert.equal(eingegangenAt.slice(0, 16), "2026-12-23T14:10");
  assert.deepEqual(wunsch, { wunsch: "Hermes soll auch\nSMS schreiben.", email: "erika@kunde.example", sprache: "en", herkunft: "startseite" });
});

test("Zu jedem Wunsch bekommen wir eine Mail mit dem Link zur Ansicht; Text und Adresse stehen weder in der Mail noch im Log", async (t) => {
  const vorher = (await mails()).length;
  assert.equal((await wuensche({ wunsch: "Vertraulicher Wunsch", email: "vertraulich@kunde.example" })).status, 204);
  await nachbau.warteAufAnfragen(t, MAILVERSAND, vorher + 1);

  const neue = (await mails()).slice(vorher);
  assert.deepEqual(neue.map(({ an, betreff }) => ({ an, betreff })), [{ an: UNSERE_ADRESSE, betreff: "Neuer Kundenwunsch" }]);
  assert.match(neue[0].text, /^Über „Was wünschst du dir\?“ auf der Startseite ist ein neuer Wunsch eingegangen\.\n\nHier könnt ihr ihn lesen:\nhttps?:\/\/[^\s/]+\/app\/wuensche$/);
  for (const angabe of ["Vertraulicher Wunsch", "vertraulich@kunde.example"]) {
    assert.ok(!JSON.stringify(neue).includes(angabe), `„${angabe}“ steht nicht in der Mail`);
    assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);
  }
});

test("Ohne E-Mail-Adresse und ohne Sprache geschickt: Der Wunsch gilt als deutsch und hat keine Adresse", async () => {
  assert.equal((await wuensche({ wunsch: "Ohne alles geschickt" })).status, 204);

  const [{ email, sprache }] = await gespeichertMit("Ohne alles geschickt");
  assert.deepEqual({ email, sprache }, { email: null, sprache: "de" });
});

for (const { fall, felder } of [
  { fall: "ohne Text", felder: { wunsch: " \n ", email: "leer@kunde.example" } },
  { fall: "mit mehr als 2000 Zeichen", felder: { wunsch: "x".repeat(2001), email: "lang@kunde.example" } },
  { fall: "mit einer Adresse ohne @", felder: { wunsch: "Adresse kaputt", email: "ohne-at" } },
  { fall: "in einer unbekannten Sprache", felder: { wunsch: "Sprache kaputt", sprache: "fr" } },
]) {
  test(`Ein Wunsch ${fall} wird mit 400 abgelehnt und nicht gespeichert`, async () => {
    const vorher = await gespeichertMit("");
    const antwort = await wuensche(felder);
    assert.equal(antwort.status, 400);
    assert.deepEqual(JSON.parse(antwort.text), { error: "invalid_body" });
    assert.deepEqual(await gespeichertMit(""), vorher);
  });
}

test("Ein Wunsch mit genau 2000 Zeichen wird vollständig gespeichert", async () => {
  const wunsch = `Lang${"x".repeat(1996)}`;
  assert.equal((await wuensche({ wunsch })).status, 204);
  assert.deepEqual((await gespeichertMit("Langx")).map((zeile) => zeile.wunsch), [wunsch]);
});

test("Ein Programm füllt das unsichtbare Feld aus: Es erfährt nichts davon, gespeichert wird nichts", async () => {
  assert.equal((await wuensche({ wunsch: "Billige Uhren kaufen", website: "https://werbung.example" })).status, 204);
  assert.deepEqual(await gespeichertMit("Billige Uhren"), []);
});

test("Eine fremde Webseite darf die Antwort nicht lesen", async () => {
  const antwort = await wuensche({ wunsch: "Von woanders" }, { origin: "https://fremd.example" });
  assert.equal(antwort.kopf("access-control-allow-origin"), null);
});

test("Der Mailversand fällt aus: Der Wunsch ist trotzdem gespeichert, und der Besucher erfährt, dass er ankam", async () => {
  const stoerung = await lehneMailAb(UNSERE_ADRESSE);
  assert.equal((await wuensche({ wunsch: "Trotz Mailausfall" })).status, 204);
  assert.equal((await gespeichertMit("Trotz Mailausfall")).length, 1);
  await nachbau.nimmZurueck(stoerung);
});

test("Ist kein Mailversand eingerichtet, ist der Wunsch trotzdem gespeichert", async (t) => {
  const ohneMail = await starteHermesMitUhr(ZWEI_BETREIBER);
  t.after(() => ohneMail.stop());
  const cookie = await anmeldung("t_betreiber", { bei: ohneMail });

  assert.equal((await wuensche({ wunsch: "Ohne Mailversand" }, { bei: ohneMail })).status, 204);
  assert.equal((await gespeichertMit("Ohne Mailversand", { cookie, bei: ohneMail })).length, 1);
});

test("Die Datenbank fällt aus: Der Besucher erfährt, dass sein Wunsch nicht ankam, und nichts davon steht im Log; danach klappt es wieder", async (t) => {
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "kundenwunsch", bei: "INSERT" });
  const antwort = await wuensche({ wunsch: "Geheimer Wunsch", email: "ausfall@kunde.example" });

  assert.equal(antwort.status, 503);
  assert.deepEqual(JSON.parse(antwort.text), { error: "not_saved" });
  for (const angabe of ["Geheimer Wunsch", "ausfall@kunde.example"]) assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);

  await stoerung.beheben();
  assert.equal((await wuensche({ wunsch: "Zweiter Versuch" })).status, 204);
});

for (const { wer, status, fehler, cookie } of [
  { wer: "Wer nicht angemeldet ist", status: 401, fehler: "unauthorized", cookie: null },
  { wer: "Ein angemeldeter Kunde", status: 403, fehler: "forbidden", cookie: kunde },
  { wer: "Ein angemeldeter Kunde ohne laufendes Abo", status: 403, fehler: "forbidden", cookie: kundeOhneAbo },
  { wer: "Ein Konto, das nur in der Datenbank als Admin markiert ist,", status: 403, fehler: "forbidden", cookie: nurInDatenbankAdmin },
]) {
  test(`${wer} kann die Wünsche weder lesen noch löschen`, async () => {
    assert.equal((await wuensche({ wunsch: `Nicht für: ${wer}` })).status, 204);
    const [{ id }] = await gespeichertMit(`Nicht für: ${wer}`);

    assert.deepEqual(await frage(BETREIBER_PFAD, { cookie }), { status, inhalt: { error: fehler } });
    assert.deepEqual(await loesche(id, { cookie }), { status, inhalt: { error: fehler } });
    assert.equal((await gespeichertMit(`Nicht für: ${wer}`)).length, 1);
  });
}

test("Ein Betreiber, dessen eigenes Abo beendet ist, liest und löscht die Wünsche trotzdem", async () => {
  await wuensche({ wunsch: "Auch ohne Abo lesbar" });
  const [{ id }] = await gespeichertMit("Auch ohne Abo lesbar", { cookie: betreiberOhneAbo });

  assert.deepEqual(await loesche(id, { cookie: betreiberOhneAbo }), { status: 204, inhalt: "" });
  assert.deepEqual(await gespeichertMit("Auch ohne Abo lesbar"), []);
});

test("Kundenkonten verwaltet ein Betreiber ohne laufendes Abo weiterhin nicht", async () => {
  assert.deepEqual(await frage("/api/admin/tenants", { cookie: betreiberOhneAbo }), { status: 403, inhalt: { error: "forbidden" } });
});

test("Der Betreiber löscht einen Wunsch: Er ist weg, die anderen bleiben; ein zweites Löschen findet ihn nicht mehr", async () => {
  await wuensche({ wunsch: "Bitte löschen A" });
  await wuensche({ wunsch: "Bitte löschen B" });
  const [{ id }] = await gespeichertMit("Bitte löschen A");

  assert.deepEqual(await loesche(id), { status: 204, inhalt: "" });
  assert.deepEqual((await gespeichertMit("Bitte löschen")).map(({ wunsch }) => wunsch), ["Bitte löschen B"]);
  assert.deepEqual(await loesche(id), { status: 404, inhalt: { error: "not_found" } });
});

for (const nummer of ["1abc", "abc1", "0", "1234567890123456789"]) {
  test(`„${nummer}“ ist keine Nummer eines Wunsches: Löschen findet nichts, Blättern wird abgelehnt`, async () => {
    assert.deepEqual(await loesche(nummer), { status: 404, inhalt: { error: "not_found" } });
    assert.deepEqual(await frage(`${BETREIBER_PFAD}?vor=${nummer}`), { status: 400, inhalt: { error: "invalid_body" } });
  });
}

test("Vor dem ersten Wunsch gibt es keinen älteren", async () => {
  assert.deepEqual(await frage(`${BETREIBER_PFAD}?vor=1`), { status: 200, inhalt: { wuensche: [], weitere: false } });
});

test("Die Datenbank fällt beim Löschen aus: Der Betreiber bekommt 500 und weiß, dass der Wunsch noch da ist", async (t) => {
  assert.equal((await wuensche({ wunsch: "Bleibt trotz Ausfall" })).status, 204);
  const [{ id }] = await gespeichertMit("Bleibt trotz Ausfall");
  await stoereDatenbank(t, srv.sql, { tabelle: "kundenwunsch", bei: "DELETE" });
  assert.deepEqual(await loesche(id), { status: 500, inhalt: { error: "internal_error" } });
  assert.equal((await gespeichertMit("Bleibt trotz Ausfall")).length, 1);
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

test("Mehr als 60 Wünsche am Tag werden nicht angenommen; am nächsten Tag geht es wieder. Der Betreiber blättert vom neuesten zum ältesten durch alle", async () => {
  await srv.sql("DELETE FROM kundenwunsch");
  await uhrVorstellen(srv, STUNDEN_25_MS);
  for (let nummer = 1; nummer <= WUENSCHE_AM_TAG; nummer += 1) assert.equal((await wuensche({ wunsch: `Flut ${nummer}` })).status, 204, `Wunsch ${nummer}`);
  assert.equal((await wuensche({ wunsch: "Einer zu viel" })).status, 429);

  const { inhalt: erste } = await frage(BETREIBER_PFAD);
  assert.deepEqual(erste.wuensche.map(({ wunsch }) => wunsch), Array.from({ length: WUENSCHE_JE_SEITE }, (_, stelle) => `Flut ${WUENSCHE_AM_TAG - stelle}`));
  assert.equal(erste.weitere, true);
  const { inhalt: zweite } = await frage(`${BETREIBER_PFAD}?vor=${erste.wuensche.at(-1).id}`);
  assert.deepEqual(zweite.wuensche.map(({ wunsch }) => wunsch), ["Flut 10", "Flut 9", "Flut 8", "Flut 7", "Flut 6", "Flut 5", "Flut 4", "Flut 3", "Flut 2", "Flut 1"]);
  assert.equal(zweite.weitere, false);
  const mitGenau50Aelteren = erste.wuensche.find(({ wunsch }) => wunsch === "Flut 51");
  const { inhalt: genauEineSeite } = await frage(`${BETREIBER_PFAD}?vor=${mitGenau50Aelteren.id}`);
  assert.deepEqual({ anzahl: genauEineSeite.wuensche.length, weitere: genauEineSeite.weitere }, { anzahl: WUENSCHE_JE_SEITE, weitere: false });

  await uhrVorstellen(srv, STUNDEN_25_MS);
  assert.equal((await wuensche({ wunsch: "Neuer Tag" })).status, 204);
});
