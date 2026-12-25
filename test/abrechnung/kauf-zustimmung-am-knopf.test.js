import assert from "node:assert/strict";
import { test } from "node:test";

import { angehalteneZeit, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import {
  BEREIT,
  CUSTOMER,
  FREMDER_CUSTOMER,
  PREIS,
  geoeffnet,
  kasseImCookie,
  kaufCookie,
  kurz,
  meldeBereit,
  mitHermes,
  sende,
  stripeNichtErreichbar,
  stripeStoerung,
} from "../helpers/eigene-kasse.js";

const ISO_ZEIT_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const ERFUNDEN = { fassung: "0000000000000000" };

function nichtsFestgehalten(stripe) {
  assert.deepEqual(stripe.vorgaenge("festhalten"), [], "an keiner Sitzung bei Stripe ändert sich etwas");
}

for (const sprache of ["de", "en"]) {
  test(`Kunde drückt „Zahlungspflichtig abonnieren“ (${sprache}): der gezeigte Wortlaut und der Zeitpunkt stehen an seiner Sitzung bei Stripe, und der Kauf ist bereit`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const offen = await geoeffnet(hermes, "starter", { sprache });
      steuereTestUhr({ art: "anhalten" });
      const antwort = await meldeBereit(hermes, offen, sprache);

      assert.deepEqual(kurz(antwort), { status: 200, koerper: { bereit: true } });
      const { metadata } = stripe.ersteSitzung();
      assert.equal(metadata.zustimmung_wortlaut, offen.zustimmung.text, "genau der gezeigte Wortlaut steht an der Sitzung");
      assert.match(metadata.zustimmung_am ?? "", ISO_ZEIT_UTC, "der Zeitpunkt steht als ISO-Zeit in UTC an der Sitzung");
      assert.equal(Date.parse(metadata.zustimmung_am), Date.parse(angehalteneZeit()), "der Zeitpunkt ist der des Knopfdrucks");
    });
  });
}

test("Knopf ohne Zustimmung: 400 consent_required, nichts wird festgehalten", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    const { kasse, kauf } = await geoeffnet(hermes, "starter");
    const antwort = await sende(hermes, BEREIT, { body: { sprache: "de", kasse }, cookies: [hermes.cookie, kauf] });
    assert.deepEqual(kurz(antwort), { status: 400, koerper: { error: "consent_required" } });
    nichtsFestgehalten(stripe);
  });
});

for (const [fall, zustimmungAus] of [
  ["einer erfundenen Fassung", () => ERFUNDEN],
  ["der Fassung der anderen Sprache", (deutsch) => deutsch],
]) {
  test(`Knopf mit ${fall}: 409 consent_outdated mit dem aktuellen Wortlaut, nichts wird festgehalten`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const deutsch = await geoeffnet(hermes, "starter", { sprache: "de" });
      const englisch = await geoeffnet(hermes, "starter", { sprache: "en" });
      const antwort = await meldeBereit(hermes, { ...englisch, zustimmung: zustimmungAus(deutsch.zustimmung) }, "en");
      assert.deepEqual(kurz(antwort), { status: 409, koerper: { error: "consent_outdated", zustimmung: englisch.zustimmung } });
      nichtsFestgehalten(stripe);
    });
  });
}

for (const [fall, vorgang, stoerung] of [
  ["Stripe lehnt das Festhalten der Zustimmung ab", "festhalten", stripeStoerung],
  ["Stripe ist beim Festhalten nicht erreichbar", "festhalten", stripeNichtErreichbar],
  ["Stripe kann die Sitzung gerade nicht lesen", "lesen", stripeStoerung],
]) {
  test(`${fall}: 502 billing_unavailable, der Kauf ist nicht bereit`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const offen = await geoeffnet(hermes, "starter");
      stripe.stoere(vorgang, stoerung);
      const antwort = await meldeBereit(hermes, offen);
      assert.deepEqual(kurz(antwort), { status: 502, koerper: { error: "billing_unavailable" } });
    });
  });
}

function andereKennungUnterAlterSignatur({ offen, stripe }) {
  const andere = stripe.sitzungAnlegen({ kunde: CUSTOMER, preis: PREIS.starter });
  return offen.kauf.replace(stripe.ersteSitzung().id, andere.id);
}

const KEINE_OFFENE_SITZUNG = [
  ["ohne Kauf-Cookie", () => undefined],
  ["mit verfälschter Signatur im Kauf-Cookie", ({ offen }) => `${offen.kauf}x`],
  ["mit einer anderen Kennung unter der alten Signatur", andereKennungUnterAlterSignatur],
  ["mit abgelaufener Sitzung", ({ offen, stripe }) => {
    stripe.ersteLaeuftAb();
    return offen.kauf;
  }],
  ["mit der Sitzung eines anderen Kunden", ({ stripe }) =>
    kaufCookie(stripe.sitzungAnlegen({ kunde: FREMDER_CUSTOMER, preis: PREIS.starter }).id)],
  ["mit bezahlter Sitzung, deren Abo beendet ist", ({ offen, stripe }) => {
    stripe.ersteWirdBezahlt("canceled");
    return offen.kauf;
  }],
  ["mit der eigenen Hermes-Sitzung im Kauf-Cookie, die Stripe nicht kennt", ({ hermes }) => kaufCookie(hermes.sitzungskennung)],
];

for (const [fall, kaufAus] of KEINE_OFFENE_SITZUNG) {
  test(`Knopf ${fall}: 409 checkout_expired, an keiner Sitzung ändert sich etwas`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const offen = await geoeffnet(hermes, "starter");
      const kauf = kaufAus({ hermes, stripe, offen });
      const antwort = await meldeBereit(hermes, { zustimmung: offen.zustimmung, kauf, kasse: kauf ? kasseImCookie(kauf) : offen.kasse });
      assert.deepEqual(kurz(antwort), { status: 409, koerper: { error: "checkout_expired" } });
      nichtsFestgehalten(stripe);
    });
  });
}
