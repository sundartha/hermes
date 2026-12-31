import assert from "node:assert/strict";
import { test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { PRO, aboVon, postenZu, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { liesHtml } from "../helpers/mail-html.js";
import { VERTRAG, proAbo, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const ZEITGRENZE = { timeout: 180_000 };
const MINUTE_MS = 60 * 1000;
const NACH_DER_RESERVIERUNG_MS = 5 * MINUTE_MS + 1000;
const UEBER_DIE_STUNDE_MS = 61 * MINUTE_MS;
const BETREFF_DE = "Deine Zahlung hat nicht geklappt";
const BETREFF_EN = "Your payment didn't go through";
const KUNDENBEREICH = "https://app.sundartha.com/app";

const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
steuereTestUhr({ art: "anhalten" });

const hermes = await starteMailAblauf(dateiKontext());
const { alarmeZu, betreffeAn, gleichtStuendlichAb, kauft, lehneNaechsteMailAb, mailsMitHtmlAn, sql, stripeMeldet, versendeKundenmails } = hermes;

const ueberfaellig = (name, felder) => proAbo(name, { status: "past_due", latest_invoice: "in_1", ...felder });

async function lage(name) {
  const { rows } = await sql("SELECT status, abo_zustand FROM tenant WHERE id = $1", [mandantVon(name)]);
  return { ...rows[0] };
}

async function stripeMeldetUndGleichtAb(abo) {
  await stripeMeldet(abo, { mal: 2 });
  await gleichtStuendlichAb(abo);
}

async function spaetereLaeufe() {
  vorstellen(NACH_DER_RESERVIERUNG_MS);
  await versendeKundenmails();
  vorstellen(UEBER_DIE_STUNDE_MS);
  await versendeKundenmails();
  vorstellen(NACH_DER_RESERVIERUNG_MS);
  await versendeKundenmails();
}

for (const { sprache, bestaetigung, betreff, saetze, keineAnrufe, tarif, knopf } of [
  {
    sprache: "de",
    bestaetigung: VERTRAG,
    betreff: BETREFF_DE,
    saetze: [
      "wir konnten den Betrag für dein Abo nicht abbuchen. Bis die Zahlung da ist, führt dein Assistent keine Anrufe.",
      "Sobald die Zahlung eingeht, geht es von selbst weiter.",
    ],
    keineAnrufe: "Bis die Zahlung da ist, führt dein Assistent keine Anrufe.",
    tarif: "Tarif: Hermes Pro",
    knopf: "Zahlungsmittel prüfen",
  },
  {
    sprache: "en",
    bestaetigung: "Your Hermes order confirmation",
    betreff: BETREFF_EN,
    saetze: [
      "we couldn't collect the amount for your subscription. Until the payment arrives, your assistant makes no calls.",
      "As soon as the payment arrives, everything continues automatically.",
    ],
    keineAnrufe: "Until the payment arrives, your assistant makes no calls.",
    tarif: "Plan: Hermes Pro",
    knopf: "Check payment method",
  },
]) {
  test(`Zahlungsproblem (${sprache}): ein laufendes Pro-Abo wird bei Stripe past_due, der Kunde bekommt genau eine Mail „${betreff}“: keine Anrufe bis zur Zahlung, Tarif, Knopf zum Zahlungsmittel`, ZEITGRENZE, async () => {
    const name = `problem_${sprache}`;
    const abo = (felder) => proAbo(name, { metadata: { sprache }, ...felder });
    await kauft(name, abo());
    await versendeKundenmails();
    await stripeMeldet(abo({ status: "past_due" }));

    assert.deepEqual(await betreffeAn(name), [bestaetigung, betreff]);
    const mail = (await mailsMitHtmlAn(name)).at(-1);
    for (const satz of [...saetze, tarif, `${knopf}:\n${KUNDENBEREICH}`]) assert.ok(mail.text.includes(satz), `der Text enthält „${satz}“: ${mail.text}`);
    const { zeilen, links } = liesHtml(mail);
    assert.ok(zeilen.some((zeile) => zeile.includes(keineAnrufe)), `das HTML sagt „${keineAnrufe}“: ${zeilen.join("\n")}`);
    assert.deepEqual(links.filter(({ beschriftung }) => beschriftung === knopf).map(({ ziel }) => ziel), [KUNDENBEREICH], "Ziel des Knopfs im HTML");
  });
}

test("Zahlungsproblem, weitere Versuche: nach der ersten Mail melden Stripe mehrfach past_due und unpaid zur selben Rechnung, dazu der Abgleich; es bleibt bei einer Zahlungsmail", ZEITGRENZE, async () => {
  await kauft("weitere_versuche", proAbo("weitere_versuche"));
  await stripeMeldet(ueberfaellig("weitere_versuche"), { mal: 2 });
  await versendeKundenmails();

  await stripeMeldetUndGleichtAb(ueberfaellig("weitere_versuche"));
  await stripeMeldetUndGleichtAb(ueberfaellig("weitere_versuche", { status: "unpaid" }));
  await versendeKundenmails();

  assert.deepEqual(await betreffeAn("weitere_versuche"), [VERTRAG, BETREFF_DE]);
});

test("Zahlungsproblem, Erholung und neuer Ausfall: past_due → active → past_due mit Versandlauf dazwischen ergibt zwei Zahlungsmails und keine zweite Vertragsbestätigung", ZEITGRENZE, async () => {
  await kauft("erholung", proAbo("erholung"));
  for (const abo of [ueberfaellig("erholung"), proAbo("erholung", { latest_invoice: "in_1" }), ueberfaellig("erholung", { latest_invoice: "in_2" })]) {
    await stripeMeldetUndGleichtAb(abo);
    await versendeKundenmails();
  }

  assert.deepEqual(await betreffeAn("erholung"), [VERTRAG, BETREFF_DE, BETREFF_DE]);
});

for (const { fall, name, staendeDavor, bisher } of [
  { fall: "beim ersten Ausfall", name: "zahlt_sofort", staendeDavor: [], bisher: [VERTRAG] },
  {
    fall: "beim zweiten Ausfall desselben Abos",
    name: "zahlt_beim_zweiten",
    staendeDavor: [ueberfaellig("zahlt_beim_zweiten", { latest_invoice: "in_0" }), proAbo("zahlt_beim_zweiten", { latest_invoice: "in_0" })],
    bisher: [VERTRAG, BETREFF_DE],
  },
]) {
  test(`Zahlung kommt vor dem Versand (${fall}): past_due → active, bevor der Versandlauf kam; die Zahlungsmail entfällt, auch nach über einer Stunde kein Alarm`, ZEITGRENZE, async () => {
    await kauft(name, proAbo(name));
    for (const abo of staendeDavor) {
      await stripeMeldet(abo);
      await versendeKundenmails();
    }
    assert.deepEqual(await betreffeAn(name), bisher, "Testaufbau: Mails vor dem Ausfall");

    await stripeMeldet(ueberfaellig(name));
    await stripeMeldetUndGleichtAb(proAbo(name));
    await spaetereLaeufe();

    assert.deepEqual(await betreffeAn(name), bisher);
    assert.deepEqual(alarmeZu(name), []);
  });
}

test("Zahlung kommt nach einem gescheiterten Versandversuch: Brevo antwortet 500, dann zahlt der Kunde; auch spätere Läufe schicken keine Zahlungsmail und alarmieren nicht, der Kunde ist wieder freigeschaltet", ZEITGRENZE, async () => {
  await kauft("brevo_gestoert", proAbo("brevo_gestoert"));
  await versendeKundenmails();
  await lehneNaechsteMailAb("brevo_gestoert");
  await stripeMeldet(ueberfaellig("brevo_gestoert"));
  assert.equal((await lage("brevo_gestoert")).abo_zustand, "zahlung_offen", "solange die Zahlung offen ist");
  assert.deepEqual(await betreffeAn("brevo_gestoert"), [VERTRAG, BETREFF_DE], "Testaufbau: Brevo hat die Zahlungsmail abgelehnt");

  await stripeMeldet(proAbo("brevo_gestoert"));
  assert.deepEqual(await lage("brevo_gestoert"), { status: "active", abo_zustand: "aktiv" }, "nach der Zahlung");
  await spaetereLaeufe();

  assert.deepEqual(await betreffeAn("brevo_gestoert"), [VERTRAG, BETREFF_DE], "nach dem abgelehnten Versuch kommt kein weiterer");
  assert.deepEqual(alarmeZu("brevo_gestoert"), []);
});

test("Tarifwechsel und Zahlungsproblem in derselben Meldung (aktiv Starter → past_due Pro): genau eine Zahlungsmail mit dem neuen Tarif, keine Tarifmail", ZEITGRENZE, async () => {
  await kauft("wechsel_unbezahlt", starterAbo("wechsel_unbezahlt"));
  await versendeKundenmails();

  await stripeMeldetUndGleichtAb(ueberfaellig("wechsel_unbezahlt"));

  assert.deepEqual(await betreffeAn("wechsel_unbezahlt"), [VERTRAG, BETREFF_DE]);
  const { text } = (await mailsMitHtmlAn("wechsel_unbezahlt")).at(-1);
  assert.ok(text.includes("Tarif: Hermes Pro"), `die Zahlungsmail nennt den Tarif aus Stripe: ${text}`);
});

test("Erstes Abo mit offener erster Zahlung (incomplete): keine Zahlungsmail, nach der Zahlung kommt nur die Vertragsbestätigung", ZEITGRENZE, async () => {
  await kauft("erste_offen", proAbo("erste_offen", { status: "incomplete" }));
  await stripeMeldetUndGleichtAb(proAbo("erste_offen", { status: "incomplete" }));
  assert.deepEqual(await betreffeAn("erste_offen"), [], "solange die erste Zahlung offen ist");

  await stripeMeldetUndGleichtAb(proAbo("erste_offen"));
  await versendeKundenmails();

  assert.deepEqual(await betreffeAn("erste_offen"), [VERTRAG]);
});

for (const { fall, name, status } of [
  { fall: "Stripe meldet weiter past_due", name: "alt_past_due", status: "past_due" },
  { fall: "Stripe meldet jetzt unpaid", name: "alt_unpaid", status: "unpaid" },
]) {
  test(`Bestandskunde, der beim Ausrollen schon eine offene Zahlung hat (${fall}): Meldungen und stündlicher Abgleich lösen keine Mail aus`, ZEITGRENZE, async () => {
    const stand = aboVon(name, { status, items: postenZu(PRO) });
    await hermes.gesperrterKunde(name, starterBestand(name, { abos: [stand] }), { subscriptionId: stand.id, planSlug: "business", zustand: "zahlung_offen" });

    await stripeMeldetUndGleichtAb(stand);
    await versendeKundenmails();

    assert.deepEqual(await betreffeAn(name), []);
  });
}
