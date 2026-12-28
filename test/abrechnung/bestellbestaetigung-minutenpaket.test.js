import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { bilder, liesHtml, sichtbareZeilen, woerter } from "../helpers/mail-html.js";
import { KAUF, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";
import { pruefeAgb, pruefeBelehrung, pruefeFusszeile, teileDerMail } from "../helpers/vertragsbestaetigung-teile.js";

const ZEITGRENZE_MS = 120_000;
const GMAIL_SCHNEIDET_AB_BYTES = 100_000;
const BESTELLT = "2026-12-28T23:30:00.000Z";
const GUELTIG_BIS = "2027-01-24T10:00:00.000Z";
const KUNDENBEREICH = "https://app.sundartha.com/app";
const BELEHRUNG_AB = Object.freeze({ de: "WIDERRUFSBELEHRUNG", en: "INSTRUCTIONS ON WITHDRAWAL" });
const ZUSTIMMUNG = Object.freeze({
  de: "„Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.“",
  en: "“I expressly request that Sundartha begins providing the service before the withdrawal period expires. I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, and that my right of withdrawal expires once the service has been fully performed.”",
});

const paketmail = ({ sprache = "de", minuten = 30, preisCents = 1299, gueltigBis = GUELTIG_BIS } = {}) =>
  VORLAGEN.minutenpaket({ sprache, planSlug: null, vertragsschlussAt: new Date(BESTELLT), daten: { minuten, preisCents, gueltigBis } });

function zeilenVorDerBelehrung({ text }, sprache) {
  const zeilen = text.split("\n").filter(Boolean);
  return zeilen.slice(0, zeilen.indexOf(BELEHRUNG_AB[sprache]));
}

for (const { fall, kauf, betreff, zeilen } of [
  {
    fall: "10 Minuten für 5,99 € auf Deutsch",
    kauf: { sprache: "de", minuten: 10, preisCents: 599 },
    betreff: "Deine Bestellbestätigung: 10 Minuten für Hermes",
    zeilen: [
      "10 Minuten mehr.",
      "Hallo,",
      "danke für deine Bestellung. Deine zusätzlichen Gesprächsminuten sind freigeschaltet. Heb die E-Mail gut auf.",
      "Bestellt: 10 Gesprächsminuten",
      "Bestellt am: 29.12.2026",
      "Preis: 5,99 € inkl. MwSt.",
      "Zahlung: einmalig, verlängert sich nicht",
      "Gültig bis: 24.01.2027",
      "An deinem Abo ändert sich nichts.",
      "Zum Kundenbereich:",
      KUNDENBEREICH,
      "BEGINN VOR ENDE DER WIDERRUFSFRIST",
      "Beim Kauf hast du erklärt:",
      ZUSTIMMUNG.de,
    ],
  },
  {
    fall: "60 Minuten für 22,99 € auf Englisch",
    kauf: { sprache: "en", minuten: 60, preisCents: 2299 },
    betreff: "Your order confirmation: 60 minutes for Hermes",
    zeilen: [
      "60 more minutes.",
      "Hello,",
      "thank you for your order. Your extra call minutes are ready to use. Please keep this email.",
      "Ordered: 60 call minutes",
      "Order date: 29 Dec 2026",
      "Price: €22.99 incl. VAT",
      "Payment: one-off, does not renew",
      "Valid until: 24 Jan 2027",
      "Your subscription stays the same.",
      "Go to your account:",
      KUNDENBEREICH,
      "START BEFORE THE WITHDRAWAL PERIOD ENDS",
      "When purchasing you declared:",
      ZUSTIMMUNG.en,
    ],
  },
]) {
  test(`Zubuchung von ${fall}: die Bestellbestätigung nennt vor der Widerrufsbelehrung genau Paket, Datum, Preis, Gültigkeit und die Zustimmung vom Kauf`, () => {
    const mail = paketmail(kauf);
    assert.equal(mail.subject, betreff);
    assert.deepEqual(zeilenVorDerBelehrung(mail, kauf.sprache), zeilen);
  });
}

test("Zubuchung ohne Ablaufdatum: die Bestellbestätigung nennt keine Gültigkeit", () => {
  const zeilen = zeilenVorDerBelehrung(paketmail({ gueltigBis: null }), "de");
  assert.deepEqual(zeilen.slice(3, 8), [
    "Bestellt: 30 Gesprächsminuten",
    "Bestellt am: 29.12.2026",
    "Preis: 12,99 € inkl. MwSt.",
    "Zahlung: einmalig, verlängert sich nicht",
    "An deinem Abo ändert sich nichts.",
  ]);
});

for (const { fehlt, daten } of [
  { fehlt: "die Minuten", daten: { preisCents: 1299, gueltigBis: null } },
  { fehlt: "der Preis", daten: { minuten: 30, gueltigBis: null } },
  { fehlt: "die Angabe zur Gültigkeit", daten: { minuten: 30, preisCents: 1299 } },
]) {
  test(`Zubuchung, bei der ${fehlt} fehlt: es entsteht keine unvollständige Bestellbestätigung`, () => {
    const auftrag = { sprache: "de", planSlug: null, vertragsschlussAt: new Date(BESTELLT), daten };
    assert.throws(() => VORLAGEN.minutenpaket(auftrag), { name: "ZodError" });
  });
}

for (const { sprache, titel, schild, knopf } of [
  { sprache: "de", titel: "30 Minuten mehr.", schild: ["NAPOLEON BONAPARTE", "Hätte in Waterloo auch gern Zeit dazugebucht."], knopf: "Zum Kundenbereich" },
  { sprache: "en", titel: "30 more minutes.", schild: ["NAPOLEON BONAPARTE", "Would have booked extra time at Waterloo, too."], knopf: "Go to your account" },
]) {
  test(`Bestellbestätigung der Zubuchung (${sprache}): sie enthält die ganze Widerrufsbelehrung und die AGB der Website, danach nur die Fußzeile`, () => {
    const { belehrung, agb, fuss } = teileDerMail(paketmail({ sprache }).text, sprache);
    pruefeBelehrung(belehrung, sprache);
    pruefeAgb(agb, sprache);
    pruefeFusszeile(fuss, sprache);
  });

  test(`Bestellbestätigung der Zubuchung (${sprache}): die gestaltete Fassung zeigt Napoleon, sein Schild, dieselben Angaben wie der Text und einen Knopf zum Kundenbereich`, () => {
    const mail = paketmail({ sprache });
    const erwartet = woerter([titel, ...schild, mail.text.slice(titel.length)].join("\n"));
    assert.deepEqual(woerter(sichtbareZeilen(mail).join("\n")), ["HERMES", ...erwartet]);
    const buesten = bilder(mail).map(({ adresse }) => adresse).filter((adresse) => adresse.includes("bueste-"));
    assert.deepEqual(buesten, ["https://sundartha.com/mail/bueste-napoleon.png"]);
    const knoepfe = liesHtml(mail).links.filter(({ ziel }) => ziel === KUNDENBEREICH).map(({ beschriftung }) => beschriftung);
    assert.deepEqual(knoepfe, [knopf]);
  });

  test(`Bestellbestätigung der Zubuchung (${sprache}): sie ist kleiner als 100.000 Bytes, Gmail schneidet sie nicht ab`, () => {
    const bytes = Buffer.byteLength(paketmail({ sprache }).html, "utf8");
    assert.ok(bytes < GMAIL_SCHNEIDET_AB_BYTES, `${bytes} Bytes`);
  });
}

test("Ein Kunde bucht zweimal Minuten dazu und Stripe meldet beide Zahlungen doppelt: er bekommt je Kauf genau eine Bestellbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const kaufMelden = (zahlung, minuten, preisCents) =>
      hermes.store.kundenmailVormerken({
        anlass: "minutenpaket",
        tenantId: KAUF.tenant,
        aboKennung: zahlung,
        sprache: "de",
        planSlug: null,
        vertragsschlussAt: new Date(BESTELLT),
        daten: { minuten, preisCents, gueltigBis: GUELTIG_BIS },
        freigeben: true,
        jetzt: new Date(jetztMs()),
      });
    await kaufMelden("pi_erster", 10, 599);
    await kaufMelden("pi_zweiter", 30, 1299);
    await kaufMelden("pi_erster", 10, 599);
    await kaufMelden("pi_zweiter", 30, 1299);
    await hermes.kundenmailLauf();
    assert.deepEqual(
      hermes.mailsAnKunden().map(({ subject }) => subject).sort(),
      ["Deine Bestellbestätigung: 10 Minuten für Hermes", "Deine Bestellbestätigung: 30 Minuten für Hermes"],
    );
  });
});
