import assert from "node:assert/strict";
import { after, test } from "node:test";

import { widerrufZustimmung } from "../../src/i18n/eingang.ts";
import { angehalteneZeit, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { festgehalteneZustimmung } from "./abo-zustimmung-erwartet.js";
import { BEREIT, FEHLER_VON_STRIPE, KASSE_ABGELAUFEN, NICHT_VERFUEGBAR, kaufCookieMit, starteBezahlseite, zustimmungenAn } from "./bezahlseite-ablauf.js";

const { nachbau, angemeldeterBesucher, drueckt, kasseBeiStripe, kundeOhneAbo, offeneKasse } = await starteBezahlseite({ after });

const STRIPE_METADATEN_HOECHSTLAENGE = 500;

const zustimmungBeiStripe = async ({ kasse }) => zustimmungenAn(await kasseBeiStripe(kasse));

const NICHT_FESTGEHALTEN = Object.freeze({});

test("Kunde drückt „Zahlungspflichtig abonnieren“: der Satz zu den AGB mit der Kennung ihrer Fassung, der Satz zum Widerruf und der Zeitpunkt des Knopfdrucks stehen an seiner Kasse bei Stripe, und er kann bezahlen", async () => {
  const kunde = await kundeOhneAbo("zugestimmt");
  const offen = await offeneKasse(kunde);
  assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN, "beim Öffnen hat er noch nicht zugestimmt");
  steuereTestUhr({ art: "anhalten" });

  assert.deepEqual(await drueckt(kunde, offen), BEREIT);

  assert.deepEqual(await zustimmungBeiStripe(offen), { [`zustimmung_${angehalteneZeit()}`]: festgehalteneZustimmung("de") });
});

test("Knopf ohne Zustimmung: 400 consent_required, an der Kasse steht keine", async () => {
  const kunde = await kundeOhneAbo("ohne_zustimmung");
  const offen = await offeneKasse(kunde);

  assert.deepEqual(await drueckt(kunde, { ...offen, zustimmung: undefined }), { status: 400, body: { error: "consent_required" } });
  assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN);
});

test("Zustimmung zum deutschen Wortlaut auf der englischen Seite: 409 consent_outdated mit dem englischen Wortlaut, an der Kasse steht keine Zustimmung", async () => {
  const kunde = await kundeOhneAbo("andere_fassung");
  const deutsch = await offeneKasse(kunde, { sprache: "de" });
  const englisch = await offeneKasse(kunde, { sprache: "en" });
  assert.match(englisch.zustimmung.text, /^I expressly request the start of the service before the withdrawal period ends/);

  const antwort = await drueckt(kunde, { ...englisch, zustimmung: deutsch.zustimmung }, "en");

  assert.deepEqual(antwort, { status: 409, body: { error: "consent_outdated", zustimmung: englisch.zustimmung } });
  assert.deepEqual(await zustimmungBeiStripe(englisch), NICHT_FESTGEHALTEN);
});

test("Der Haken gilt nur dem Satz zum Widerruf, etwa auf einer vor der Umstellung geöffneten Seite oder aus dem Kauf eines Minutenpakets: 409 consent_outdated, der Satz zu den AGB kommt nicht doppelt, an der Kasse steht keine Zustimmung", async () => {
  const kunde = await kundeOhneAbo("haken_ohne_agb");
  const offen = await offeneKasse(kunde);
  const nurWiderruf = widerrufZustimmung("de");

  const antwort = await drueckt(kunde, { ...offen, zustimmung: nurWiderruf });

  assert.deepEqual(antwort, { status: 409, body: { error: "consent_outdated", zustimmung: { text: nurWiderruf.text, fassung: offen.zustimmung.fassung } } });
  assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN);
});

for (const { fall, name, methode } of [
  { fall: "kann die Kasse gerade nicht lesen", name: "lesen_scheitert", methode: "GET" },
  { fall: "hält die Zustimmung nicht fest", name: "festhalten_scheitert", methode: "POST" },
]) {
  test(`Stripe ${fall}: 502 billing_unavailable statt einer Freigabe zum Bezahlen, der nächste Knopfdruck gelingt`, async () => {
    const kunde = await kundeOhneAbo(name);
    const offen = await offeneKasse(kunde);
    await nachbau.bestelle({ methode, pfad: `/v1/checkout/sessions/${offen.kasse}`, ...FEHLER_VON_STRIPE });

    assert.deepEqual(await drueckt(kunde, offen), NICHT_VERFUEGBAR);
    assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN);
    assert.deepEqual(await drueckt(kunde, offen), BEREIT);
  });
}

test("Im selben Browser meldet sich ein anderer Kunde an und drückt den Knopf: 409 checkout_expired, an der Kasse des ersten ändert sich nichts", async () => {
  const offen = await offeneKasse(await kundeOhneAbo("erster_kunde"));
  const anderer = await kundeOhneAbo("anderer_kunde");

  assert.deepEqual(await drueckt(anderer, offen), KASSE_ABGELAUFEN);
  assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN);
});

test("Im selben Browser meldet sich jemand an, der bei Stripe noch kein Kunde ist, und drückt den Knopf: 409 checkout_expired statt einer Störung, an der Kasse des ersten ändert sich nichts", async () => {
  const offen = await offeneKasse(await kundeOhneAbo("erster_vor_neuem"));
  const neuer = await angemeldeterBesucher("neu_ohne_stripe_kunden");

  assert.deepEqual(await drueckt(neuer, offen), KASSE_ABGELAUFEN);
  assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN);
});

test("Jemand trägt im Kauf-Cookie eine andere Kasse ein, die Signatur passt nicht mehr: 409 checkout_expired, an dieser Kasse ändert sich nichts", async () => {
  const kunde = await kundeOhneAbo("signatur");
  const alte = await offeneKasse(kunde);
  const offen = await offeneKasse(kunde);

  const gefaelscht = { ...offen, kauf: alte.kauf.replace(alte.kasse, offen.kasse) };

  assert.deepEqual(await drueckt(kunde, gefaelscht), KASSE_ABGELAUFEN);
  assert.deepEqual(await zustimmungBeiStripe(offen), NICHT_FESTGEHALTEN);
});

test("Im Kauf-Cookie steht eine von Hermes signierte Kennung, die Stripe nicht kennt: 409 checkout_expired statt einer Störung", async () => {
  const kunde = await kundeOhneAbo("unbekannte_kasse");
  const { zustimmung } = await offeneKasse(kunde);
  const signierteAnmeldung = decodeURIComponent(kunde.cookie.split("=")[1]);
  const kennung = signierteAnmeldung.slice(0, signierteAnmeldung.lastIndexOf("."));

  assert.deepEqual(await drueckt(kunde, { zustimmung, kasse: kennung, kauf: kaufCookieMit(signierteAnmeldung) }), KASSE_ABGELAUFEN);
});

for (const sprache of ["de", "en"]) {
  test(`Die ganze festgehaltene Zustimmung (${sprache}) passt in ein Metadatenfeld von Stripe, sonst ließe sich der Kauf nie freigeben`, async () => {
    const kunde = await kundeOhneAbo(`laenge_${sprache}`);
    const offen = await offeneKasse(kunde, { sprache });
    assert.deepEqual(await drueckt(kunde, offen, sprache), BEREIT);

    const [{ length: zeichen }] = Object.values(await zustimmungBeiStripe(offen));
    assert.ok(zeichen <= STRIPE_METADATEN_HOECHSTLAENGE, `${zeichen} Zeichen, Stripe erlaubt ${STRIPE_METADATEN_HOECHSTLAENGE}`);
  });
}
