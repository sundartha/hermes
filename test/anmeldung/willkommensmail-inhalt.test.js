import assert from "node:assert/strict";
import { test } from "node:test";

import { bilder, liesHtml, ohneKopfdaten, sichtbareZeilen } from "../helpers/mail-html.js";
import { starteHermes } from "../helpers/willkommensmail-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const TARIFWAHL = "https://app.sundartha.com/app";
const KONTAKT = "kontakt@sundartha.com";
const FIRMA = "Sundartha UG (haftungsbeschränkt)";

const MAILS = [
  {
    sprache: "de",
    vorschau: "Dein Konto ist angelegt.",
    titel: "Willkommen bei Hermes.",
    schild: ["GAIUS JULIUS CAESAR", "Geht seit 2026 nicht mehr selbst ans Telefon."],
    absaetze: [
      "Hallo,",
      "dein Konto ist angelegt. Jetzt fehlt nur noch der Tarif, dann bekommt dein Assistent seine eigene Telefonnummer.",
    ],
    knopf: "Tarif wählen",
    hinweis: `Du hast dich nicht angemeldet? Dann schreib uns an ${KONTAKT}.`,
    anschrift: "Poststraße 3, 40667 Meerbusch, Deutschland",
    fusslinks: [
      ["Impressum", "https://sundartha.com/impressum"],
      ["Datenschutz", "https://sundartha.com/datenschutz"],
    ],
  },
  {
    sprache: "en",
    vorschau: "Your account is set up.",
    titel: "Welcome to Hermes.",
    schild: ["GAIUS JULIUS CAESAR", "Hasn't answered his own phone since 2026."],
    absaetze: [
      "Hello,",
      "your account is set up. All that's missing now is a plan, then your assistant gets its own phone number.",
    ],
    knopf: "Choose a plan",
    hinweis: `You didn't sign up? Then write to us at ${KONTAKT}.`,
    anschrift: "Poststraße 3, 40667 Meerbusch, Germany",
    fusslinks: [
      ["Legal notice", "https://sundartha.com/legal/imprint"],
      ["Privacy", "https://sundartha.com/legal/privacy"],
    ],
  },
];

async function willkommensmail(t, sprache) {
  const hermes = await starteHermes(t);
  await hermes.anmelden({ id: "user_inhalt", email: "inhalt@willkommen.invalid", locale: sprache });
  await hermes.kundenmailLauf();
  assert.equal(hermes.brevo.mails.length, 1, "nach der ersten Anmeldung kommt genau eine Willkommensmail an");
  return hermes.brevo.mails[0];
}

for (const { sprache, vorschau, titel, schild, absaetze, knopf, hinweis, anschrift, fusslinks } of MAILS) {
  test(`Willkommensmail (${sprache}): sie bestätigt das Konto, führt zur Tarifwahl und enthält sonst nichts, auch keine Werbung`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const mail = await willkommensmail(t, sprache);

    await t.test("Textfassung", () => {
      assert.deepEqual(mail.text.split("\n").filter(Boolean), [
        titel,
        ...absaetze,
        `${knopf}:`,
        TARIFWAHL,
        hinweis,
        "--",
        FIRMA,
        anschrift,
        KONTAKT,
        ...fusslinks.map((link) => link.join(": ")),
      ]);
    });

    await t.test("HTML-Fassung: sichtbarer Text und Schild", () => {
      assert.deepEqual(sichtbareZeilen(mail), [
        "Hermes",
        titel,
        ...schild,
        ...absaetze,
        `${knopf} ${TARIFWAHL}`,
        hinweis,
        FIRMA,
        anschrift,
        KONTAKT,
        fusslinks.map((link) => link.join(" ")).join(" "),
      ]);
    });

    await t.test("HTML-Fassung: Links nur im Knopf, im Kontakt und in der Fußzeile", () => {
      const uebrige = liesHtml(mail).links.filter(({ ziel }) => ziel !== `mailto:${KONTAKT}`);
      assert.deepEqual(
        uebrige.map(({ beschriftung, ziel }) => [beschriftung, ziel]),
        [[knopf, TARIFWAHL], ...fusslinks],
      );
    });

    await t.test("HTML-Fassung: der Posteingang zeigt als Vorschau, dass das Konto angelegt ist", () => {
      assert.equal(liesHtml({ html: ohneKopfdaten(mail.html) }).zeilen[0], vorschau);
    });

    await t.test("HTML-Fassung: Vorleseprogramme erfahren die Sprache der Mail", () => {
      assert.equal(liesHtml(mail).sprache, sprache);
    });

    await t.test("HTML-Fassung: als Büste ist genau Caesar zu sehen", () => {
      const adressen = bilder(mail).map(({ adresse }) => adresse);
      assert.deepEqual(adressen.filter((adresse) => adresse.includes("bueste-")), ["https://sundartha.com/mail/bueste-caesar.png"]);
    });
  });
}
