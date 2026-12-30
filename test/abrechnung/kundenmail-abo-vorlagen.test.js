import assert from "node:assert/strict";
import { test } from "node:test";

import { VORLAGEN } from "../../src/billing/kundenmail-vorlagen.ts";
import { bilder, liesHtml, sichtbareZeilen, woerter } from "../helpers/mail-html.js";

const KUNDENBEREICH = "https://app.sundartha.com/app";
const EINGANG = "2026-12-24T13:05:00.000Z";
const PERIODENENDE = "2027-01-24T10:00:00.000Z";

const MAILS = [
  {
    fall: "Tarifwechsel von Starter zu Pro auf Deutsch",
    anlass: "tarifwechsel",
    auftrag: { sprache: "de", planSlug: "business", daten: { alterTarif: "starter", preisCents: 2799, minuten: 100 } },
    betreff: "Du hast jetzt Hermes Pro",
    titel: "Du hast jetzt\u00a0Pro.",
    schild: ["ALEXANDER DER GROSSE", "War mit Starter auch nicht lange zufrieden."],
    zeilen: [
      "Hallo,",
      "dein Tarif ist gewechselt.",
      "Bisher: Hermes Starter",
      "Jetzt: Hermes Pro",
      "Preis: 27,99 € im Monat",
      "Enthalten: 5-mal so viel Gesprächszeit wie Starter, jeden Monat",
      "Mit dem Wechsel hat ein neuer Abrechnungsmonat begonnen, mit allen Minuten.",
      "Alles andere in deinem Vertrag bleibt gleich. Die Rechnung kommt getrennt.",
      "Zum Kundenbereich:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Zum Kundenbereich"],
  },
  {
    fall: "Tarifwechsel von Pro zu Starter auf Deutsch",
    anlass: "tarifwechsel",
    auftrag: { sprache: "de", planSlug: "starter", daten: { alterTarif: "business", preisCents: 799, minuten: 20 } },
    betreff: "Du hast jetzt Hermes Starter",
    titel: "Du hast jetzt\u00a0Starter.",
    schild: [],
    zeilen: [
      "Hallo,",
      "dein Tarif ist gewechselt.",
      "Bisher: Hermes Pro",
      "Jetzt: Hermes Starter",
      "Preis: 7,99 € im Monat",
      "Enthalten: Gesprächszeit für jeden Monat",
      "Alles andere in deinem Vertrag bleibt gleich. Die Rechnung kommt getrennt.",
      "Zum Kundenbereich:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Zum Kundenbereich"],
  },
  {
    fall: "Tarifwechsel von Starter zu Pro auf Englisch",
    anlass: "tarifwechsel",
    auftrag: { sprache: "en", planSlug: "business", daten: { alterTarif: "starter", preisCents: 2799, minuten: 100 } },
    betreff: "You're now on Hermes Pro",
    titel: "You're on\u00a0Pro now.",
    schild: ["ALEXANDER THE GREAT", "Wasn't happy with Starter for long either."],
    zeilen: [
      "Hello,",
      "your plan has changed.",
      "Previous: Hermes Starter",
      "Now: Hermes Pro",
      "Price: €27.99 per month",
      "Included: 5 times as much talk time as Starter, every month",
      "A new billing month started with the switch, with all your minutes.",
      "Everything else in your contract stays the same. The invoice comes separately.",
      "Go to your account:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Go to your account"],
  },
  {
    fall: "Tarifwechsel von Pro zu Starter auf Englisch",
    anlass: "tarifwechsel",
    auftrag: { sprache: "en", planSlug: "starter", daten: { alterTarif: "business", preisCents: 799, minuten: 20 } },
    betreff: "You're now on Hermes Starter",
    titel: "You're on\u00a0Starter now.",
    schild: [],
    zeilen: [
      "Hello,",
      "your plan has changed.",
      "Previous: Hermes Pro",
      "Now: Hermes Starter",
      "Price: €7.99 per month",
      "Included: talk time for every month",
      "Everything else in your contract stays the same. The invoice comes separately.",
      "Go to your account:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Go to your account"],
  },
  {
    fall: "Tarifwechsel von Plus zu Pro auf Deutsch zu einem früheren Preis, das Schild nennt den bisherigen Tarif und die Mail keine Gesprächszeit",
    anlass: "tarifwechsel",
    auftrag: { sprache: "de", planSlug: "business", daten: { alterTarif: "plus", preisCents: 3699, minuten: 120 } },
    betreff: "Du hast jetzt Hermes Pro",
    titel: "Du hast jetzt\u00a0Pro.",
    schild: ["ALEXANDER DER GROSSE", "War mit Plus auch nicht lange zufrieden."],
    zeilen: [
      "Hallo,",
      "dein Tarif ist gewechselt.",
      "Bisher: Hermes Plus",
      "Jetzt: Hermes Pro",
      "Preis: 36,99 € im Monat",
      "Mit dem Wechsel hat ein neuer Abrechnungsmonat begonnen, mit allen Minuten.",
      "Alles andere in deinem Vertrag bleibt gleich. Die Rechnung kommt getrennt.",
      "Zum Kundenbereich:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Zum Kundenbereich"],
  },
  {
    fall: "Tarifwechsel von Starter zu Plus auf Englisch, auch das ist ein Aufstieg mit Schild",
    anlass: "tarifwechsel",
    auftrag: { sprache: "en", planSlug: "plus", daten: { alterTarif: "starter", preisCents: 1499, minuten: 50 } },
    betreff: "You're now on Hermes Plus",
    titel: "You're on\u00a0Plus now.",
    schild: ["ALEXANDER THE GREAT", "Wasn't happy with Starter for long either."],
    zeilen: [
      "Hello,",
      "your plan has changed.",
      "Previous: Hermes Starter",
      "Now: Hermes Plus",
      "Price: €14.99 per month",
      "Included: 2.5 times as much talk time as Starter, every month",
      "A new billing month started with the switch, with all your minutes.",
      "Everything else in your contract stays the same. The invoice comes separately.",
      "Go to your account:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Go to your account"],
  },
  {
    fall: "Tarifwechsel von Pro zu Plus auf Deutsch zu einem früheren Preis, nach unten ohne Schild und ohne Gesprächszeit",
    anlass: "tarifwechsel",
    auftrag: { sprache: "de", planSlug: "plus", daten: { alterTarif: "business", preisCents: 1999, minuten: 60 } },
    betreff: "Du hast jetzt Hermes Plus",
    titel: "Du hast jetzt\u00a0Plus.",
    schild: [],
    zeilen: [
      "Hallo,",
      "dein Tarif ist gewechselt.",
      "Bisher: Hermes Pro",
      "Jetzt: Hermes Plus",
      "Preis: 19,99 € im Monat",
      "Alles andere in deinem Vertrag bleibt gleich. Die Rechnung kommt getrennt.",
      "Zum Kundenbereich:",
      KUNDENBEREICH,
    ],
    bueste: "alexander",
    knoepfe: ["Zum Kundenbereich"],
  },
  {
    fall: "Rücknahme der Kündigung auf Deutsch",
    anlass: "ruecknahme",
    auftrag: { sprache: "de", planSlug: "business", daten: { naechsteAbbuchung: PERIODENENDE, preisCents: 1999 } },
    betreff: "Deine Kündigung ist zurückgenommen",
    titel: "Schön, dass du bleibst.",
    schild: ["APHRODITE", "Glaubt an zweite Chancen."],
    zeilen: [
      "Hallo,",
      "deine Kündigung ist zurückgenommen. Dein Abo läuft weiter wie bisher.",
      "Tarif: Hermes Pro",
      "Preis: 19,99 € im Monat",
      "Nächste Abbuchung: 24.01.2027",
    ],
    bueste: "aphrodite",
    knoepfe: [],
  },
  {
    fall: "Rücknahme der Kündigung auf Englisch",
    anlass: "ruecknahme",
    auftrag: { sprache: "en", planSlug: "business", daten: { naechsteAbbuchung: PERIODENENDE, preisCents: 1999 } },
    betreff: "Your cancellation has been withdrawn",
    titel: "Glad you're staying.",
    schild: ["APHRODITE", "Believes in second chances."],
    zeilen: [
      "Hello,",
      "your cancellation has been withdrawn. Your subscription continues as before.",
      "Plan: Hermes Pro",
      "Price: €19.99 per month",
      "Next payment: 24 Jan 2027",
    ],
    bueste: "aphrodite",
    knoepfe: [],
  },
  {
    fall: "Rücknahme der Kündigung ohne bekanntes Periodenende auf Deutsch",
    anlass: "ruecknahme",
    auftrag: { sprache: "de", planSlug: "business", daten: { naechsteAbbuchung: null, preisCents: 1999 } },
    betreff: "Deine Kündigung ist zurückgenommen",
    titel: "Schön, dass du bleibst.",
    schild: ["APHRODITE", "Glaubt an zweite Chancen."],
    zeilen: [
      "Hallo,",
      "deine Kündigung ist zurückgenommen. Dein Abo läuft weiter wie bisher.",
      "Tarif: Hermes Pro",
      "Preis: 19,99 € im Monat",
    ],
    bueste: "aphrodite",
    knoepfe: [],
  },
  {
    fall: "Rücknahme der Kündigung ohne bekanntes Periodenende auf Englisch",
    anlass: "ruecknahme",
    auftrag: { sprache: "en", planSlug: "business", daten: { naechsteAbbuchung: null, preisCents: 1999 } },
    betreff: "Your cancellation has been withdrawn",
    titel: "Glad you're staying.",
    schild: ["APHRODITE", "Believes in second chances."],
    zeilen: [
      "Hello,",
      "your cancellation has been withdrawn. Your subscription continues as before.",
      "Plan: Hermes Pro",
      "Price: €19.99 per month",
    ],
    bueste: "aphrodite",
    knoepfe: [],
  },
  {
    fall: "Kündigung auf Deutsch",
    anlass: "kuendigung",
    auftrag: { sprache: "de", planSlug: "business", daten: { eingang: EINGANG, endetAm: PERIODENENDE } },
    betreff: "Bestätigung deiner Kündigung",
    titel: "Wir haben deine Kündigung erhalten.",
    schild: [],
    zeilen: [
      "Hallo,",
      "hiermit bestätigen wir den Eingang deiner Kündigung.",
      "Eingegangen: 24.12.2026, 14:05 Uhr",
      "Vertrag: Hermes Pro",
      "Art: ordentliche Kündigung",
      "Endet am: 24.01.2027",
      "Bis dahin kannst du Hermes unverändert nutzen. Danach wird nichts mehr abgebucht.",
      "Mit dem Vertragsende geben wir deine Hermes-Nummer frei. Leitest du dein Handy auf sie um, schalt die Umleitung vorher aus: Wähl ##61# oder ändere sie in der Telefon-App.",
    ],
    bueste: "marcus",
    knoepfe: [],
  },
  {
    fall: "Kündigung auf Englisch",
    anlass: "kuendigung",
    auftrag: { sprache: "en", planSlug: "business", daten: { eingang: EINGANG, endetAm: PERIODENENDE } },
    betreff: "Confirmation of your cancellation",
    titel: "We have received your cancellation.",
    schild: [],
    zeilen: [
      "Hello,",
      "we hereby confirm receipt of your cancellation.",
      "Received: 24 Dec 2026, 14:05 (Berlin time)",
      "Contract: Hermes Pro",
      "Type: ordinary cancellation",
      "Ends on: 24 Jan 2027",
      "Until then you can use Hermes as before. After that, nothing more will be charged.",
      "When the contract ends, we release your Hermes number. If your phone forwards calls to it, switch the forwarding off before then: dial ##61# or change it in your phone app.",
    ],
    bueste: "marcus",
    knoepfe: [],
  },
  {
    fall: "Abo-Ende auf Deutsch",
    anlass: "abo_ende",
    auftrag: { sprache: "de", planSlug: "business", daten: { beendetAm: PERIODENENDE } },
    betreff: "Dein Abo ist beendet",
    titel: "Dein Abo ist beendet.",
    schild: [],
    zeilen: [
      "Hallo,",
      "dein Vertrag mit Hermes ist zu Ende. Dein Assistent führt keine Anrufe mehr, und es wird nichts mehr abgebucht.",
      "Vertrag: Hermes Pro",
      "Beendet am: 24.01.2027",
      "Deine Hermes-Nummer wird freigegeben. Leitest du dein Handy noch auf sie um, schalt die Umleitung jetzt aus: Wähl ##61# oder ändere sie in der Telefon-App.",
      "Du kannst dich weiter anmelden und wieder ein Abo abschließen. Du bekommst dann eine neue Nummer.",
    ],
    bueste: "marcus",
    knoepfe: [],
  },
  {
    fall: "Abo-Ende auf Englisch",
    anlass: "abo_ende",
    auftrag: { sprache: "en", planSlug: "business", daten: { beendetAm: PERIODENENDE } },
    betreff: "Your subscription has ended",
    titel: "Your subscription has ended.",
    schild: [],
    zeilen: [
      "Hello,",
      "your contract with Hermes has ended. Your assistant no longer makes calls, and nothing more will be charged.",
      "Contract: Hermes Pro",
      "Ended on: 24 Jan 2027",
      "Your Hermes number is being released. If your phone still forwards calls to it, switch the forwarding off now: dial ##61# or change it in your phone app.",
      "You can still sign in and take out a new subscription. You will then get a new number.",
    ],
    bueste: "marcus",
    knoepfe: [],
  },
];

function zeilenOhneFuss({ text }) {
  const zeilen = text.split("\n").filter(Boolean);
  return zeilen.slice(0, zeilen.indexOf("--"));
}

for (const { fall, anlass, auftrag, betreff, titel, schild, zeilen, bueste, knoepfe } of MAILS) {
  test(`${fall}: der Kunde liest „${betreff}“ und darunter genau diese Angaben`, () => {
    const mail = VORLAGEN[anlass](auftrag);
    assert.equal(mail.subject, betreff);
    assert.deepEqual(zeilenOhneFuss(mail), [titel, ...zeilen]);
  });

  test(`${fall}: die gestaltete Fassung sagt dasselbe wie der Text, dazu ${schild.length > 0 ? `das Schild „${schild[0]}“` : "kein Schild"}, die Büste ${bueste} und ${knoepfe.length > 0 ? "der Knopf zum Kundenbereich" : "kein Knopf"}`, () => {
    const mail = VORLAGEN[anlass](auftrag);
    const erwartet = woerter([titel, ...schild, mail.text.slice(titel.length)].join("\n"));
    const sichtbar = woerter(sichtbareZeilen(mail).join("\n"));
    assert.deepEqual(sichtbar, ["HERMES", ...erwartet]);

    const buesten = bilder(mail).map(({ adresse }) => adresse).filter((adresse) => adresse.includes("bueste-"));
    assert.deepEqual(buesten, [`https://sundartha.com/mail/bueste-${bueste}.png`]);
    const zumKundenbereich = liesHtml(mail).links.filter(({ ziel }) => ziel === KUNDENBEREICH).map(({ beschriftung }) => beschriftung);
    assert.deepEqual(zumKundenbereich, knoepfe);
  });
}
