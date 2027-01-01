import assert from "node:assert/strict";
import { after, test } from "node:test";
import { format } from "node:util";

import { mailadresseVon, OEFFENTLICHE_ADRESSE } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { aboVon } from "../gemeinsam/stripe-bestand.js";
import { festgehalteneZustimmung } from "./abo-zustimmung-erwartet.js";
import { FEHLER_VON_STRIPE, ohneAbo, zustimmungenAn } from "./bezahlseite-ablauf.js";
import {
  ABGELAUFEN, BEREIT, EMAIL_UNGUELTIG, FEHLER_VON_WORKOS, KONTO_VORHANDEN, STRIPE_GESTOERT, SUCHE_BEI_WORKOS, kurz, starteKaufOhneAnmeldung,
} from "./kauf-ohne-anmeldung-ablauf.js";

const {
  angemeldeterBesucher, gesperrterKunde, kasseBeiStripe, kauft, kundenbereich, legeWorkosNutzerAn, nachbau, neuerBrowser, stelleZu, stripeEreignis,
} = await starteKaufOhneAnmeldung({ after });

const NICHT_PRUEFBAR = Object.freeze({ status: 503, koerper: { error: "account_check_unavailable" } });
const ABO_LAEUFT = Object.freeze({ status: 409, koerper: { error: "subscription_exists", zustand: "aktiv" } });

const merkmale = async (kasse) => (await kasseBeiStripe(kasse)).metadata;

async function browserMitKasse() {
  const browser = neuerBrowser();
  const { koerper } = await browser.oeffneKasse();
  return { browser, kasse: koerper.kasse, zustimmung: koerper.zustimmung };
}

async function kundeMitKasse(name) {
  const { cookie } = await gesperrterKunde(name, ohneAbo(name));
  const browser = neuerBrowser();
  browser.setze(cookie);
  const { koerper } = await browser.oeffneKasse();
  return { browser, cookie, kasse: koerper.kasse };
}

test("Dem Kauf eines Besuchers steht nichts entgegen: Die Vorprüfung sagt ja, ohne an der Kasse etwas zu ändern; erst der Knopf hält die Zustimmung fest", async () => {
  const { browser, kasse } = await browserMitKasse();
  const vorher = await merkmale(kasse);

  assert.deepEqual(kurz(await browser.pruefeVorab()), BEREIT);
  const danach = await kasseBeiStripe(kasse);
  assert.deepEqual(danach.metadata, vorher, "Merkmale der Kasse nach der Vorprüfung");
  assert.deepEqual(zustimmungenAn(danach), {}, "er hat noch nicht zugestimmt");

  assert.deepEqual(kurz(await browser.drueckeKnopf()), BEREIT);
  assert.deepEqual(Object.values(zustimmungenAn(await kasseBeiStripe(kasse))), [festgehalteneZustimmung("de")]);
});

const ohneVorbereitung = () => {};
const { koerper: englischeKasse } = await neuerBrowser().oeffneKasse("starter", { sprache: "en" });

for (const { lage, vorbereiten, angaben, erwartet } of [
  {
    lage: "nur WorkOS kennt ein Konto zur E-Mail",
    vorbereiten: () => legeWorkosNutzerAn(mailadresseVon("vorab_nur_workos")),
    angaben: { email: mailadresseVon("vorab_nur_workos") },
    erwartet: KONTO_VORHANDEN,
  },
  {
    lage: "nur Hermes kennt ein Konto zur E-Mail",
    vorbereiten: () => angemeldeterBesucher("vorab_nur_hermes"),
    angaben: { email: mailadresseVon("vorab_nur_hermes") },
    erwartet: KONTO_VORHANDEN,
  },
  { lage: "die E-Mail ist ungültig", vorbereiten: ohneVorbereitung, angaben: { email: "max.kunde.de" }, erwartet: EMAIL_UNGUELTIG },
  {
    lage: "er hat auf der englischen Seite nur dem deutschen Wortlaut zugestimmt",
    vorbereiten: ohneVorbereitung,
    angaben: { sprache: "en" },
    erwartet: { status: 409, koerper: { error: "consent_outdated", zustimmung: englischeKasse.zustimmung } },
  },
  {
    lage: "er hat nicht zugestimmt",
    vorbereiten: ohneVorbereitung,
    angaben: { zustimmung: undefined },
    erwartet: { status: 400, koerper: { error: "consent_required" } },
  },
  {
    lage: "seine Kasse ist abgelaufen",
    vorbereiten: (kasse) => nachbau.beauftrageStripe(`/v1/checkout/sessions/${kasse}/expire`),
    angaben: {},
    erwartet: ABGELAUFEN,
  },
]) {
  test(`Ein Besucher kann nicht kaufen, denn ${lage}: Die Vorprüfung nennt ${erwartet.status} ${erwartet.koerper.error} und ändert nichts an der Kasse`, async () => {
    const { browser, kasse } = await browserMitKasse();
    await vorbereiten(kasse);
    const vorher = await merkmale(kasse);

    assert.deepEqual(kurz(await browser.pruefeVorab(angaben)), erwartet);
    assert.deepEqual(await merkmale(kasse), vorher, "Merkmale der Kasse nach der Vorprüfung");
  });
}

test("WorkOS ist gestört: Die Vorprüfung antwortet 503 account_check_unavailable statt ja, die E-Mail steht in keinem Protokoll, und nach der Störung sagt sie ja", async (t) => {
  const zeilen = [];
  for (const art of ["log", "info", "warn", "error", "debug"]) t.mock.method(console, art, (...teile) => zeilen.push(format(...teile)));
  const email = mailadresseVon("vorab_workos_gestoert");
  const { browser, kasse } = await browserMitKasse();
  const vorher = await merkmale(kasse);
  const stoerung = await nachbau.bestelle({ ...SUCHE_BEI_WORKOS, ...FEHLER_VON_WORKOS });
  t.after(() => nachbau.nimmZurueck(stoerung));

  assert.deepEqual(kurz(await browser.pruefeVorab({ email })), NICHT_PRUEFBAR);
  assert.deepEqual(await merkmale(kasse), vorher);
  assert.deepEqual(kurz(await browser.pruefeVorab({ email })), BEREIT);
  assert.deepEqual(zeilen.filter((zeile) => zeile.includes(email)), []);
});

test("Stripe kann die Kasse gerade nicht lesen: Die Vorprüfung antwortet 502 billing_unavailable statt ja, und der nächste Aufruf gelingt", async () => {
  const { browser, kasse } = await browserMitKasse();
  const vorher = await merkmale(kasse);
  await nachbau.bestelle({ methode: "GET", pfad: `/v1/checkout/sessions/${kasse}`, ...FEHLER_VON_STRIPE });

  assert.deepEqual(kurz(await browser.pruefeVorab()), STRIPE_GESTOERT);
  assert.deepEqual(kurz(await browser.pruefeVorab()), BEREIT);
  assert.deepEqual(await merkmale(kasse), vorher);
});

for (const { fall, name, neugierigerBrowser } of [
  { fall: "ohne eigene Kasse", name: "vorab_ohne_cookie", neugierigerBrowser: () => neuerBrowser() },
  { fall: "mit einer anderen Kasse im Cookie", name: "vorab_andere_kasse", neugierigerBrowser: async () => (await browserMitKasse()).browser },
  {
    fall: "mit gefälschtem Cookie",
    name: "vorab_gefaelscht",
    async neugierigerBrowser(kasse) {
      const eigene = await browserMitKasse();
      eigene.browser.setze(eigene.browser.kaufCookie().replace(eigene.kasse, kasse));
      return eigene.browser;
    },
  },
]) {
  test(`Jemand fragt ${fall} E-Mail-Adressen vorab ab: Er bekommt für vergebene und freie dieselbe Antwort und erfährt so nicht, wer Kunde ist`, async () => {
    await angemeldeterBesucher(name);
    const { kasse, zustimmung } = await browserMitKasse();
    const vorher = await merkmale(kasse);
    const angaben = { sprache: "de", kasse, zustimmung: { fassung: zustimmung.fassung } };
    const neugierig = await neugierigerBrowser(kasse);

    assert.deepEqual(kurz(await neugierig.pruefeVorab({ ...angaben, email: mailadresseVon(name) })), ABGELAUFEN, "vergebene E-Mail");
    assert.deepEqual(kurz(await neugierig.pruefeVorab({ ...angaben, email: mailadresseVon(`${name}_frei`) })), ABGELAUFEN, "freie E-Mail");
    assert.deepEqual(await merkmale(kasse), vorher);
  });
}

test("Der Besucher hat schon bezahlt, und sein Abo läuft: Die Vorprüfung antwortet 409 already_paid mit der Adresse seines Kaufs, und die Zustimmung von damals bleibt, wie sie war", async () => {
  const { browser, kasse } = await kauft("vorab_bezahlt");
  const vorher = await merkmale(kasse.id);

  assert.deepEqual(kurz(await browser.pruefeVorab()), {
    status: 409,
    koerper: { error: "already_paid", rueckkehr: `${OEFFENTLICHE_ADRESSE}/api/self-service/billing/return?session_id=${kasse.id}` },
  });
  assert.deepEqual(await merkmale(kasse.id), vorher);
});

test("Ein angemeldeter Kunde ohne Abo fragt ohne E-Mail: Die Vorprüfung sagt ja, ohne an der Kasse etwas zu ändern", async () => {
  const { browser, kasse } = await kundeMitKasse("vorab_kunde");
  const vorher = await merkmale(kasse);

  assert.deepEqual(kurz(await browser.pruefeVorab({ email: undefined })), BEREIT);
  assert.deepEqual(await merkmale(kasse), vorher);
});

test("Ein angemeldeter Kunde hat schon ein laufendes Abo: Die Vorprüfung antwortet 409 subscription_exists und ändert nichts an der Kasse", async () => {
  const { browser, kasse } = await kundeMitKasse("vorab_abonniert");
  const vorher = await merkmale(kasse);
  const abo = aboVon("vorab_abonniert");
  await nachbau.legeStripeBestandAn({ abos: [abo] });
  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.created", abo)), { status: 200 });

  assert.deepEqual(kurz(await browser.pruefeVorab({ email: undefined })), ABO_LAEUFT);
  assert.deepEqual(await merkmale(kasse), vorher);
});

test("Ein angemeldeter Kunde hat gerade bezahlt, und Hermes weiß es noch nicht: Die Vorprüfung antwortet 409 subscription_exists, und sein Kundenbereich zeigt danach das Abo", async () => {
  const { browser, cookie, kasse } = await kundeMitKasse("vorab_gerade_bezahlt");
  await nachbau.bezahleKasse({ kasse });
  const vorher = await merkmale(kasse);

  assert.deepEqual(kurz(await browser.pruefeVorab({ email: undefined })), ABO_LAEUFT);
  assert.deepEqual(await merkmale(kasse), vorher);
  const { subscription } = await kundenbereich(cookie);
  assert.deepEqual({ tarif: subscription.planSlug, zustand: subscription.zustand }, { tarif: "starter", zustand: "aktiv" });
});

test("Im selben Browser meldet sich ein anderer Kunde an: Die Vorprüfung antwortet 409 checkout_expired, und an der Kasse des ersten ändert sich nichts", async () => {
  const { browser, kasse } = await kundeMitKasse("vorab_erster");
  const vorher = await merkmale(kasse);
  browser.setze((await gesperrterKunde("vorab_zweiter", ohneAbo("vorab_zweiter"))).cookie);

  assert.deepEqual(kurz(await browser.pruefeVorab({ email: undefined })), ABGELAUFEN);
  assert.deepEqual(await merkmale(kasse), vorher);
});
