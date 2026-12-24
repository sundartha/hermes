import assert from "node:assert/strict";
import { test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

import {
  HTTP_OK,
  NEUES_PERIODENENDE,
  PLAN_SLUG,
  TENANT,
  mitHermes,
} from "../helpers/kuendigung-in-der-sprache.ts";

const TEXTFASSUNG = Object.freeze({ de: "widerruf-beginn-v1-de", en: "widerruf-beginn-v1-en", ohneSprache: "widerruf-beginn-v1" });
const PLAN_NAME = "Starter";
const NACH_DER_RESERVIERUNG_MS = 5 * 60 * 1000 + 1000;

const BETREFF_DEUTSCH = "Bestätigung deiner Kündigung";
const BETREFF_ENGLISCH = "Confirmation of your cancellation";
const SIEZEN = /\b(Sie|Ihre|Ihrer|Ihr)\b/;
const MS_PER_SECOND = 1000;

function wirkungsdatum(locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(
    new Date(NEUES_PERIODENENDE * MS_PER_SECOND),
  );
}

function pruefeEnglischeMail(mail) {
  assert.equal(mail.subject, BETREFF_ENGLISCH, "englische Seite oder keine gültige Angabe ergibt englischen Betreff");
  assert.ok(mail.text.includes(`Contract: Hermes ${PLAN_NAME}`), "englischer Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("en-GB")), "Wirkungsdatum im Format en-GB");
}

function pruefeDeutscheMail(mail) {
  assert.equal(mail.subject, BETREFF_DEUTSCH, "deutsche Seite ergibt deutschen Betreff in du-Form");
  assert.ok(mail.text.includes(`Vertrag: Hermes ${PLAN_NAME}`), "deutscher Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("de-DE")), "Wirkungsdatum im Format de-DE");
  assert.doesNotMatch(mail.text, SIEZEN, "die deutsche Mail duzt");
}

test("Kündigung im Portal, Abo auf der englischen Seite abgeschlossen: die Bestätigung kommt sofort englisch", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen, nachversand }) => {
    const antwort = await kuendigen({ metadata: { sprache: "en" } });
    await nachversand();

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "nach der Stripe-Meldung zur Kündigung verschickt der Versandlauf genau eine Bestätigung");
    pruefeEnglischeMail(brevo.mails[0]);
  });
});

test("Kündigung im Portal, Abo auf der deutschen Seite abgeschlossen: die Bestätigung kommt sofort deutsch und duzt", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen, nachversand }) => {
    const antwort = await kuendigen({ metadata: { sprache: "de" } });
    await nachversand();

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "nach der Stripe-Meldung zur Kündigung verschickt der Versandlauf genau eine Bestätigung");
    pruefeDeutscheMail(brevo.mails[0]);
  });
});

const SPRACHE_JE_METADATEN = [
  ["Sprache de", { metadata: { sprache: "de" } }, "de"],
  ["Sprache en", { metadata: { sprache: "en" } }, "en"],
  ["Sprache en, alte Textfassung -de", { metadata: { sprache: "en", widerruf_beginn_text: TEXTFASSUNG.de } }, "en"],
  ["Sprache de, alte Textfassung -en", { metadata: { sprache: "de", widerruf_beginn_text: TEXTFASSUNG.en } }, "de"],
  ["ohne Sprache, Textfassung -de (Abo von vor #7976)", { metadata: { widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["ohne Sprache, Textfassung -en", { metadata: { widerruf_beginn_text: TEXTFASSUNG.en } }, "en"],
  ["ohne Sprache, Textfassung ohne Sprachendung", { metadata: { widerruf_beginn_text: TEXTFASSUNG.ohneSprache } }, "en"],
  ["ohne Sprache und ohne Textfassung", { metadata: {} }, "en"],
  ["Sprache fr, Textfassung -de", { metadata: { sprache: "fr", widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["leere Sprache, Textfassung -de", { metadata: { sprache: "", widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["Sprache als Zahl, Textfassung -de", { metadata: { sprache: 1, widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["Sprache als Wahrheitswert, Textfassung -de", { metadata: { sprache: true, widerruf_beginn_text: TEXTFASSUNG.de } }, "de"],
  ["Sprache fr, ohne Textfassung", { metadata: { sprache: "fr" } }, "en"],
  ["leere Sprache, ohne Textfassung", { metadata: { sprache: "" } }, "en"],
  ["Sprache als Zahl, ohne Textfassung", { metadata: { sprache: 1 } }, "en"],
  ["Sprache in Großbuchstaben DE, ohne Textfassung", { metadata: { sprache: "DE" } }, "en"],
  ["Abo ohne metadata", {}, "en"],
  ["Abo mit metadata null", { metadata: null }, "en"],
  ["Textfassung als Zahl", { metadata: { widerruf_beginn_text: 1 } }, "en"],
];

for (const [fall, metadatenFeld, sprache] of SPRACHE_JE_METADATEN) {
  test(`Kündigung im Portal, Abo mit ${fall}: die Kündigung gilt, die Bestätigung kommt ${sprache === "de" ? "deutsch" : "englisch"}`, async (t) => {
    await mitHermes(t, async ({ store, brevo, kuendigen, nachversand }) => {
      const antwort = await kuendigen(metadatenFeld);
      await nachversand();

      assert.equal(antwort.status, HTTP_OK, "die Stripe-Meldung scheitert nie an der Sprachangabe");
      assert.equal((await store.tenantSubscription(TENANT)).cancelAtPeriodEnd, true, "Kündigung ist vermerkt");
      assert.equal(brevo.mails.length, 1, "nach der Stripe-Meldung zur Kündigung verschickt der Versandlauf genau eine Bestätigung");
      if (sprache === "de") pruefeDeutscheMail(brevo.mails[0]);
      else pruefeEnglischeMail(brevo.mails[0]);
    });
  });
}

test("durchgehend: Abo auf der deutschen Seite abgeschlossen, die Metadaten des Checkouts stehen am Abo, die Kündigung im Portal bestätigt deutsch", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen, abschliessen, nachversand }) => {
    const metadata = await abschliessen({ plan: PLAN_SLUG, widerrufBeginn: true, sprache: "de" });
    assert.equal(metadata.sprache, "de", "der Checkout schreibt die Sprache der Seite als subscription_data[metadata][sprache] ans Abo");

    const antwort = await kuendigen({ metadata });
    await nachversand();

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "nach der Stripe-Meldung zur Kündigung verschickt der Versandlauf genau eine Bestätigung");
    pruefeDeutscheMail(brevo.mails[0]);
  });
});

const NACHVERSAND = [
  ["de", pruefeDeutscheMail],
  ["en", pruefeEnglischeMail],
];

for (const [sprache, pruefeMail] of NACHVERSAND) {
  test(`Nachversand nach gescheitertem ersten Versand: die Bestätigung kommt später genau einmal in der Sprache "${sprache}" aus dem Abo`, async (t) => {
    steuereTestUhr({ art: "anhalten" });
    await mitHermes(t, async ({ brevo, kuendigen, versuch, nachversand }) => {
      brevo.faelltAus();

      assert.equal((await kuendigen({ metadata: { sprache } })).status, HTTP_OK);
      await versuch();
      assert.equal(brevo.mails.length, 0, "der erste Versand ist gescheitert");

      brevo.istZurueck();
      steuereTestUhr({ art: "vorstellen", ms: NACH_DER_RESERVIERUNG_MS });
      await nachversand();
      await nachversand();

      assert.equal(brevo.mails.length, 1, "der Nachversand hat die Bestätigung genau einmal verschickt");
      pruefeMail(brevo.mails[0]);
    });
  });
}

test("Neustart aus Postgres: die offene Bestätigung behält die Sprache aus dem Abo, und der Nachversand der neuen Instanz kommt deutsch", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, async ({ brevo, kuendigen, versuch, neustart }) => {
    brevo.faelltAus();
    assert.equal((await kuendigen({ metadata: { sprache: "de" } })).status, HTTP_OK);
    await versuch();
    assert.equal(brevo.mails.length, 0, "der erste Versand ist gescheitert");

    const neu = await neustart();

    brevo.istZurueck();
    steuereTestUhr({ art: "vorstellen", ms: NACH_DER_RESERVIERUNG_MS });
    await neu.nachversand();

    assert.equal(brevo.mails.length, 1, "der Nachversand der neuen Instanz hat die Bestätigung verschickt");
    pruefeDeutscheMail(brevo.mails[0]);
  });
});
