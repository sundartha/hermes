import assert from "node:assert/strict";
import { test } from "node:test";

import {
  HTTP_OK,
  NEUES_PERIODENENDE,
  PLAN_SLUG,
  TENANT,
  mitHermes,
} from "../helpers/kuendigung-in-der-sprache.ts";

const TEXTFASSUNG = Object.freeze({ de: "widerruf-beginn-v1-de", en: "widerruf-beginn-v1-en", ohneSprache: "widerruf-beginn-v1" });
const PLAN_NAME = "Starter";
const VERMERK_AUS_ALTER_ZEIT = "2026-08-12T10:15:00.000Z";
const ANBIETERZEILE_ENGLISCH = "Sundartha — provider of the phone assistant Hermes";

const BETREFF_DEUTSCH = "Bestätigung deiner Kündigung";
const BETREFF_ENGLISCH = "Confirmation of your cancellation";
const SIEZEN = /\b(Sie|Ihre|Ihrer|Ihr)\b/;
const MS_PER_SECOND = 1000;

function wirkungsdatum(locale) {
  return new Intl.DateTimeFormat(locale, { timeZone: "Europe/Berlin", dateStyle: "medium" }).format(
    new Date(NEUES_PERIODENENDE * MS_PER_SECOND),
  );
}

function eingangEnglisch(zeitpunkt) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" }).format(
    new Date(zeitpunkt),
  );
}

function pruefeEnglischeMail(mail) {
  assert.equal(mail.subject, BETREFF_ENGLISCH, "englische Seite oder keine gültige Angabe ergibt englischen Betreff");
  assert.ok(mail.text.includes(`Cancelled contract: ${PLAN_NAME}`), "englischer Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("en-GB")), "Wirkungsdatum im Format en-GB");
}

function pruefeDeutscheMail(mail) {
  assert.equal(mail.subject, BETREFF_DEUTSCH, "deutsche Seite ergibt deutschen Betreff in du-Form");
  assert.ok(mail.text.includes(`Gekündigter Vertrag: ${PLAN_NAME}`), "deutscher Text mit Tarifname");
  assert.ok(mail.text.includes(wirkungsdatum("de-DE")), "Wirkungsdatum im Format de-DE");
  assert.doesNotMatch(mail.text, SIEZEN, "die deutsche Mail duzt");
}

test("Kündigung im Portal, Abo auf der englischen Seite abgeschlossen: die Bestätigung kommt sofort englisch", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen }) => {
    const antwort = await kuendigen({ metadata: { sprache: "en" } });

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
    pruefeEnglischeMail(brevo.mails[0]);
  });
});

test("Kündigung im Portal, Abo auf der deutschen Seite abgeschlossen: die Bestätigung kommt sofort deutsch und duzt", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen }) => {
    const antwort = await kuendigen({ metadata: { sprache: "de" } });

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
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
    await mitHermes(t, async ({ store, brevo, kuendigen }) => {
      const antwort = await kuendigen(metadatenFeld);

      assert.equal(antwort.status, HTTP_OK, "die Stripe-Meldung scheitert nie an der Sprachangabe");
      assert.equal((await store.tenantSubscription(TENANT)).cancelAtPeriodEnd, true, "Kündigung ist vermerkt");
      assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
      if (sprache === "de") pruefeDeutscheMail(brevo.mails[0]);
      else pruefeEnglischeMail(brevo.mails[0]);
    });
  });
}

test("durchgehend: Abo auf der deutschen Seite abgeschlossen, die Metadaten des Checkouts stehen am Abo, die Kündigung im Portal bestätigt deutsch", async (t) => {
  await mitHermes(t, async ({ brevo, kuendigen, abschliessen }) => {
    const metadata = await abschliessen({ plan: PLAN_SLUG, widerrufBeginn: true, sprache: "de" });
    assert.equal(metadata.sprache, "de", "der Checkout schreibt die Sprache der Seite als subscription_data[metadata][sprache] ans Abo");

    const antwort = await kuendigen({ metadata });

    assert.equal(antwort.status, HTTP_OK);
    assert.equal(brevo.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt sofort genau eine Bestätigung");
    pruefeDeutscheMail(brevo.mails[0]);
  });
});

const NACHVERSAND = [
  ["de", pruefeDeutscheMail],
  ["en", pruefeEnglischeMail],
];

for (const [sprache, pruefeMail] of NACHVERSAND) {
  test(`Nachversand nach gescheitertem ersten Versand: die Sprache "${sprache}" aus dem Abo steht am offenen Auftrag und verfällt nach dem Versand`, async (t) => {
    await mitHermes(t, async ({ store, brevo, kuendigen, nachversand, spracheInDatenbank }) => {
      brevo.faelltAus();

      assert.equal((await kuendigen({ metadata: { sprache } })).status, HTTP_OK);
      assert.equal(brevo.mails.length, 0, "der erste Versand ist gescheitert");
      assert.equal((await store.cancellationMailPending(TENANT)).pending, true, "der Versandauftrag bleibt offen");
      assert.equal(await spracheInDatenbank(), sprache, "solange der Versand offen ist, steht die Sprache am Mandanten");
      const eingangVorDemVersand = (await store.cancellationMailPending(TENANT)).receivedAt;
      assert.ok(eingangVorDemVersand, "der offene Auftrag hat einen Eingangszeitpunkt");

      brevo.istZurueck();
      await nachversand();

      assert.equal(brevo.mails.length, 1, "der Nachversand hat die Bestätigung verschickt");
      pruefeMail(brevo.mails[0]);
      const vermerk = (await store.cancellationMailPending(TENANT));
      assert.deepEqual(
        { pending: vermerk.pending, sprache: vermerk.sprache },
        { pending: false, sprache: null },
        "nach dem Versand ist der Auftrag erledigt und die Sprache gelöscht",
      );
      assert.equal(await spracheInDatenbank(), null, "nach dem Versand steht keine Sprache mehr in der Datenbank");
      assert.equal(new Date(vermerk.receivedAt).toISOString(), new Date(eingangVorDemVersand).toISOString(), "receivedAt bleibt nach dem Versand stehen");
    });
  });
}

test("Nachversand eines alten offenen Vermerks ohne Sprache: die Bestätigung kommt englisch", async (t) => {
  await mitHermes(t, async ({ store, brevo, nachversand }) => {
    await store.setTenantSubscription(TENANT, { cancelAtPeriodEnd: true, currentPeriodEnd: NEUES_PERIODENENDE });
    await store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT });

    await nachversand();

    assert.equal(brevo.mails.length, 1);
    pruefeEnglischeMail(brevo.mails[0]);
  });
});

test("Nachversand ohne bekannten Tarif und ohne Periodenende: die englische Bestätigung nennt die Rückfälle, den Eingang mit Uhrzeit und den Anbieter", async (t) => {
  await mitHermes(t, async ({ store, brevo, nachversand }) => {
    await store.setTenantSubscription(TENANT, { planSlug: null, currentPeriodEnd: null, cancelAtPeriodEnd: true });
    await store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT });

    await nachversand();

    assert.equal(brevo.mails.length, 1);
    const { text } = brevo.mails[0];
    assert.ok(text.includes("Cancelled contract: your plan"), "ohne Tarif nennt die Mail „your plan“");
    assert.ok(
      text.includes("It takes effect on the end of the current billing period."),
      "ohne Periodenende wird die Kündigung zum Ende des laufenden Abrechnungszeitraums wirksam",
    );
    assert.ok(
      text.includes(`of ${eingangEnglisch(VERMERK_AUS_ALTER_ZEIT)} (Berlin time).`),
      "der Eingang steht mit Datum, Uhrzeit und „(Berlin time)“",
    );
    assert.ok(text.includes(ANBIETERZEILE_ENGLISCH), "die englische Mail nennt den Anbieter Sundartha");
  });
});

const ABSAETZE_UND_WIRKUNGSDATUM = [
  ["en", undefined, (text) => text.includes(`It takes effect on ${wirkungsdatum("en-GB")}.`), /Cancelled contract: Starter\n\nThis is an ordinary cancellation/],
  ["de", "de", (text) => text.includes(`wird wirksam zum ${wirkungsdatum("de-DE")}.`), /Hallo,\n\nhiermit bestätigen/],
];

for (const [fall, sprache, wirkungsdatumOhneUhrzeit, absatz] of ABSAETZE_UND_WIRKUNGSDATUM) {
  test(`Nachversand "${fall}" mit Tarif und Periodenende: das Wirkungsdatum steht ohne Uhrzeit, Absätze trennt genau eine Leerzeile`, async (t) => {
    await mitHermes(t, async ({ store, brevo, nachversand }) => {
      await store.setTenantSubscription(TENANT, { cancelAtPeriodEnd: true, currentPeriodEnd: NEUES_PERIODENENDE });
      await store.setCancellationMailPending(TENANT, { pending: true, receivedAt: VERMERK_AUS_ALTER_ZEIT, sprache });

      await nachversand();

      assert.equal(brevo.mails.length, 1);
      const { text } = brevo.mails[0];
      assert.ok(wirkungsdatumOhneUhrzeit(text), "das Wirkungsdatum steht ohne Uhrzeit direkt vor dem Satzpunkt");
      assert.match(text, absatz, "zwischen den Absätzen steht genau eine Leerzeile");
    });
  });
}

test("Neustart aus Postgres: der offene Versandauftrag behält die Sprache aus dem Abo, und der Nachversand kommt deutsch", async (t) => {
  await mitHermes(t, async ({ store, brevo, kuendigen, neustart }) => {
    brevo.faelltAus();
    assert.equal((await kuendigen({ metadata: { sprache: "de" } })).status, HTTP_OK);
    assert.equal(brevo.mails.length, 0, "der erste Versand ist gescheitert");
    const eingangVorDemNeustart = (await store.cancellationMailPending(TENANT)).receivedAt;

    const neu = await neustart();

    const vermerk = (await neu.store.cancellationMailPending(TENANT));
    assert.deepEqual(
      { pending: vermerk.pending, sprache: vermerk.sprache },
      { pending: true, sprache: "de" },
      "nach dem Neustart ist der Auftrag weiter offen und kennt die Sprache der Seite",
    );
    assert.ok(vermerk.receivedAt, "der offene Auftrag hat nach dem Neustart einen Eingangszeitpunkt");
    assert.equal(new Date(vermerk.receivedAt).toISOString(), new Date(eingangVorDemNeustart).toISOString());

    brevo.istZurueck();
    await neu.nachversand();

    assert.equal(brevo.mails.length, 1, "der Nachversand der neuen Instanz hat die Bestätigung verschickt");
    pruefeDeutscheMail(brevo.mails[0]);
    assert.equal((await neu.store.cancellationMailPending(TENANT)).pending, false, "nach dem Versand ist der Auftrag erledigt");
  });
});
