import assert from "node:assert/strict";
import { after, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { liesHtml } from "../helpers/mail-html.js";
import {
  angaben,
  betreffRueckgaengig,
  macheRueckgaengig,
  macheRueckgaengigAlsFormular,
  neuerAnschluss,
  RUECKGAENGIG_PFAD,
  starteHermesAmNachbau,
  UNSERE_ADRESSE,
  widerrufe,
} from "./widerruf-hilfen.js";

const ZEITGRENZE = Object.freeze({ timeout: 30_000 });
const FREMDE_UUID = "11111111-2222-4333-8444-555555555555";
const LINK_ANFANG = "https://sundartha.com/widerruf/rueckgaengig#schluessel=";
const LABOR = "https://hermes-web-staging.onrender.com";
const FREMDE_SEITE = "https://fremd.example";

const RUECKGAENGIG = Object.freeze({ status: "undone", message: "Der Widerruf ist rückgängig gemacht." });
const RUECKGAENGIG_ENGLISCH = Object.freeze({ status: "undone", message: "The withdrawal has been undone." });
const UNBEKANNT = Object.freeze({ error: "not_found" });

const KUNDEN = [
  { id: "t_rueck_kunde", email: "kunde@rueck.example" },
  { id: "t_rueck_endet_de", email: "endet-de@rueck.example" },
  { id: "t_rueck_endet_en", email: "endet-en@rueck.example" },
  { id: "t_rueck_endet_danach", email: "endet-danach@rueck.example" },
  { id: "t_rueck_kontosuche", email: "kontosuche@rueck.example" },
  { id: "t_rueck_abo_lesen", email: "abo-lesen@rueck.example" },
  { id: "t_rueck_speichern", email: "speichern@rueck.example" },
];
const BESTAND = KUNDEN.flatMap(({ id, email }) => [
  {
    text: `INSERT INTO tenant (id, status, stripe_customer_id, stripe_subscription_id, stripe_plan_slug, abo_zustand)
      VALUES ($1, 'active', $2, $3, 'starter', 'aktiv')`,
    werte: [id, `cus_${id}`, `sub_${id}`],
  },
  { text: "INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", werte: [`login_${id}`, email, id] },
]);

const { srv, mailsAn, gehtEin, mailRueckgaengig, lehneMailAb, halteMailAn } = await starteHermesAmNachbau({ after }, BESTAND);

const setzeAbo = (id, zustand) => srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = $1", [id, zustand]);

async function istRueckgaengig(nummer) {
  const { rows } = await srv.sql("SELECT rueckgaengig_at FROM widerruf WHERE id = $1", [nummer]);
  return rows[0].rueckgaengig_at !== null;
}

function pruefeAntwort(antwort, status, koerper) {
  assert.deepEqual({ status: antwort.status, koerper: antwort.koerper }, { status, koerper });
}

async function gelingt(t, { nummer, schluessel }) {
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel }), 200, RUECKGAENGIG);
  return mailRueckgaengig(t, nummer);
}

function pruefeNichtImLog(...geheim) {
  for (const angabe of geheim) assert.ok(!srv.stdout.includes(angabe), `„${angabe}“ steht nicht im Log`);
}

function schluesselAusKnopf({ html }) {
  const ziele = liesHtml({ html }).links.map(({ ziel }) => ziel);
  const ziel = ziele.find((adresse) => adresse.startsWith(LINK_ANFANG));
  assert.ok(ziel, `die HTML-Mail hat keinen Knopf zum Rückgängigmachen, Links: ${ziele.join(", ")}`);
  return ziel.slice(LINK_ANFANG.length);
}

test("Der Link aus der Mail macht den Widerruf ohne Anmeldung rückgängig, und wir bekommen eine Mail mit Angaben, Konto und Stripe-Abo", ZEITGRENZE, async (t) => {
  const widerruf = await gehtEin(t, { email: "kunde@rueck.example" });
  const { text } = await gelingt(t, widerruf);
  for (const inhalt of ["Erika Beispiel", "Hermes Starter vom 20.12.2026", "kunde@rueck.example", "23.12.2026, 15:10", "t_rueck_kunde", "sub_t_rueck_kunde"]) {
    assert.ok(text.includes(inhalt), `unsere Mail nennt „${inhalt}“:\n${text}`);
  }
});

test("Der Knopf der HTML-Mail macht den Widerruf auch über ein normales HTML-Formular rückgängig, die Antwort kommt auf Englisch", ZEITGRENZE, async (t) => {
  const { nummer, bestaetigung } = await gehtEin(t, { email: "knopf@rueck.example", sprache: "en" });
  pruefeAntwort(await macheRueckgaengigAlsFormular(srv, { schluessel: schluesselAusKnopf(bestaetigung) }), 200, RUECKGAENGIG_ENGLISCH);
  await mailRueckgaengig(t, nummer);
});

test("Ohne Konto zur Adresse gilt das Rückgängigmachen trotzdem, und unsere Mail sagt, dass es kein eindeutiges Konto gibt", ZEITGRENZE, async (t) => {
  const { text } = await gelingt(t, await gehtEin(t, { email: "unbekannt@rueck.example" }));
  assert.match(text, /kein eindeutiges Konto/);
});

test("Zwei Widerrufe derselben Adresse: der Schlüssel des ersten lässt den zweiten bestehen, der zweite hat seinen eigenen", ZEITGRENZE, async (t) => {
  const erster = await gehtEin(t, { email: "zweimal@rueck.example" });
  const zweiter = await gehtEin(t, { email: "zweimal@rueck.example" });
  await gelingt(t, erster);
  assert.equal(await istRueckgaengig(zweiter.nummer), false, "der zweite Widerruf besteht weiter");
  await gelingt(t, zweiter);
});

test("Den Link nur abzurufen, wie es Mailprogramme von selbst tun, macht nichts rückgängig", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(t, { email: "abruf@rueck.example" });
  const abruf = await abrufMitFrist(`${srv.localUrl}${RUECKGAENGIG_PFAD}?${new URLSearchParams({ schluessel })}`, { headers: { "x-forwarded-for": neuerAnschluss() } });
  await abruf.text();
  assert.equal(await istRueckgaengig(nummer), false);
});

for (const { sprache, email, id, hinweis } of [
  { sprache: "de", email: "endet-de@rueck.example", id: "t_rueck_endet_de", hinweis: "Das Abo ist bereits beendet. Du kannst jederzeit neu abschließen." },
  { sprache: "en", email: "endet-en@rueck.example", id: "t_rueck_endet_en", hinweis: "The subscription has already ended. You can subscribe again at any time." },
]) {
  test(`Das Abo ist schon beendet (${sprache}): 409 mit dem Hinweis auf einen neuen Abschluss, und der Widerruf bleibt bestehen`, ZEITGRENZE, async (t) => {
    const { nummer, schluessel } = await gehtEin(t, { email, sprache });
    await setzeAbo(id, "beendet");
    pruefeAntwort(await macheRueckgaengig(srv, { schluessel }), 409, { error: "already_ended", message: hinweis });
    assert.equal(await istRueckgaengig(nummer), false);
  });
}

test("Ein zweiter Klick bekommt dieselbe Antwort und löst keine zweite Mail aus, auch wenn das Abo inzwischen beendet ist", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(t, { email: "endet-danach@rueck.example" });
  await gelingt(t, { nummer, schluessel });
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel }), 200, RUECKGAENGIG);
  await setzeAbo("t_rueck_endet_danach", "beendet");
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel }), 200, RUECKGAENGIG);

  await gelingt(t, await gehtEin(t, { email: "nach-zweitem-klick@rueck.example" }));
  const mails = (await mailsAn(UNSERE_ADRESSE)).filter(({ betreff }) => betreff === betreffRueckgaengig(nummer));
  assert.equal(mails.length, 1, `Mails an uns, dass Widerruf ${nummer} rückgängig gemacht ist`);
});

for (const { fall, email, falsch } of [
  { fall: "falsche UUID", email: "falsche-uuid@rueck.example", falsch: ({ nummer }) => `${nummer}.${FREMDE_UUID}` },
  { fall: "UUID eines anderen Widerrufs", email: "andere-uuid@rueck.example", falsch: ({ nummer }, anderer) => `${nummer}.${anderer.uuid}` },
  { fall: "Nummer, die es nicht gibt", email: "falsche-nummer@rueck.example", falsch: ({ uuid }) => `999999.${uuid}` },
]) {
  test(`Ein falscher Schlüssel ergibt 404 und macht nichts rückgängig: ${fall}`, ZEITGRENZE, async (t) => {
    const widerruf = await gehtEin(t, { email });
    const anderer = await gehtEin(t, { email: `anderer-${email}` });
    pruefeAntwort(await macheRueckgaengig(srv, { schluessel: falsch(widerruf, anderer) }), 404, UNBEKANNT);
    assert.deepEqual([await istRueckgaengig(widerruf.nummer), await istRueckgaengig(anderer.nummer)], [false, false]);
  });
}

test("Zu einem Widerruf, der in der Datenbank keinen Schlüssel hat, passt kein Schlüssel", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(t, { email: "ohne-schluessel@rueck.example" });
  await srv.sql("UPDATE widerruf SET rueckgaengig_schluessel = NULL WHERE id = $1", [nummer]);
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel }), 404, UNBEKANNT);
  assert.equal(await istRueckgaengig(nummer), false);
});

test("Ohne brauchbare Angabe kommt 400: ein Formular nennt den Schlüssel doppelt", ZEITGRENZE, async () => {
  const doppelt = [["schluessel", `1.${FREMDE_UUID}`], ["schluessel", `1.${FREMDE_UUID}`]];
  pruefeAntwort(await macheRueckgaengigAlsFormular(srv, doppelt), 400, { error: "invalid_body" });
});

test("Die Datenbank fällt aus: ein Schlüssel in falscher Form bekommt trotzdem 404, nur ein möglicher Schlüssel bekommt 503", ZEITGRENZE, async (t) => {
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "widerruf", bei: "lesen" });
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel: "beliebiger Text" }), 404, UNBEKANNT);
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel: `1.${FREMDE_UUID}` }), 503, { error: "not_saved" });
  await stoerung.beheben();
});

for (const { fall, email, stoerungBei } of [
  { fall: "die Suche nach dem Konto", email: "kontosuche@rueck.example", stoerungBei: () => ({ tabelle: "account", bei: "lesen", wenn: "gelesen.email = 'kontosuche@rueck.example'" }) },
  { fall: "das Lesen des Abos", email: "abo-lesen@rueck.example", stoerungBei: () => ({ tabelle: "tenant", bei: "lesen", wenn: "gelesen.id = 't_rueck_abo_lesen'" }) },
  { fall: "das Speichern", email: "speichern@rueck.example", stoerungBei: (nummer) => ({ tabelle: "widerruf", bei: "UPDATE", wenn: `NEW.id = ${nummer} AND NEW.rueckgaengig_at IS NOT NULL` }) },
]) {
  test(`Beim Rückgängigmachen scheitert ${fall}: 503, der Widerruf besteht weiter, und derselbe Schlüssel gilt danach`, ZEITGRENZE, async (t) => {
    const name = `Dora Datenbankfehler, ${fall}`;
    const widerruf = await gehtEin(t, { email, name });
    const stoerung = await stoereDatenbank(t, srv.sql, stoerungBei(widerruf.nummer));
    pruefeAntwort(await macheRueckgaengig(srv, { schluessel: widerruf.schluessel }), 503, { error: "not_saved" });
    await stoerung.beheben();
    assert.equal(await istRueckgaengig(widerruf.nummer), false);

    await gelingt(t, widerruf);
    pruefeNichtImLog(name, email, widerruf.uuid);
  });
}

test("Die Mail an uns scheitert: der Kunde bekommt trotzdem seine Antwort, und weder Schlüssel noch seine Daten stehen im Log", ZEITGRENZE, async (t) => {
  const widerruf = await gehtEin(t, { email: "mail-scheitert@rueck.example", name: "Mona Meldungsfehler" });
  await lehneMailAb(UNSERE_ADRESSE);
  await gelingt(t, widerruf);

  await gelingt(t, await gehtEin(t, { email: "nach-mailfehler@rueck.example" }));
  pruefeNichtImLog("Mona Meldungsfehler", "mail-scheitert@rueck.example", widerruf.uuid);
});

test("Unsere Mail kommt an, nur der Vermerk darüber scheitert: der Kunde bekommt trotzdem seine Antwort, auch bei einem erneuten Klick", ZEITGRENZE, async (t) => {
  const widerruf = await gehtEin(t, { email: "vermerk-scheitert@rueck.example" });
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "widerruf", bei: "UPDATE", wenn: `NEW.id = ${widerruf.nummer} AND NEW.rueckgaengig_gemeldet_at IS NOT NULL` });
  await gelingt(t, widerruf);
  const gescheitert = async () => (await stoerung.treffer()) > 0;
  await warteAuf(() => "der gestörte Vermerk über unsere Mail", (signal) => srv.warteBis({ signal }, gescheitert), t.signal);
  await stoerung.beheben();

  pruefeAntwort(await macheRueckgaengig(srv, { schluessel: widerruf.schluessel }), 200, RUECKGAENGIG);
});

test("Der Versand der Mail an uns hängt: der Kunde hat seine Antwort trotzdem", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(t, { email: "mail-haengt@rueck.example" });
  const weiter = await halteMailAn(UNSERE_ADRESSE);
  pruefeAntwort(await macheRueckgaengig(srv, { schluessel }), 200, RUECKGAENGIG);
  await mailRueckgaengig(t, nummer);
  await weiter();
});

test("Wer Schlüssel rät, ist nach 10 Versuchen gesperrt, auch mit einem richtigen; Widerrufe desselben Anschlusses zählen mit", ZEITGRENZE, async (t) => {
  const { nummer, schluessel } = await gehtEin(t, { email: "raten@rueck.example" });
  const von = neuerAnschluss();
  const ungueltig = angaben({ email: "ohne-at" });
  const bisher = [];
  for (let versuch = 1; versuch <= 5; versuch += 1) {
    bisher.push((await widerrufe(srv, ungueltig, { von })).status);
    bisher.push((await macheRueckgaengig(srv, { schluessel: `999999.${FREMDE_UUID}` }, { von })).status);
  }
  assert.deepEqual(bisher, [400, 404, 400, 404, 400, 404, 400, 404, 400, 404], "zehn Versuche werden noch geprüft");

  assert.equal((await macheRueckgaengig(srv, { schluessel }, { von })).status, 429, "Rückgängigmachen mit dem richtigen Schlüssel");
  assert.equal((await widerrufe(srv, ungueltig, { von })).status, 429, "Widerrufen");
  assert.equal(await istRueckgaengig(nummer), false);
});

for (const { fall, seite, freigabe } of [
  { fall: "Unsere Staging-Seite darf die Antwort auf das Rückgängigmachen lesen", seite: LABOR, freigabe: LABOR },
  { fall: "Eine fremde Seite darf die Antwort auf das Rückgängigmachen nicht lesen", seite: FREMDE_SEITE, freigabe: null },
]) {
  test(fall, ZEITGRENZE, async () => {
    const antwort = await macheRueckgaengig(srv, { schluessel: `999999.${FREMDE_UUID}` }, { origin: seite });
    pruefeAntwort(antwort, 404, UNBEKANNT);
    assert.equal(antwort.kopf("access-control-allow-origin"), freigabe);
  });
}
