import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LINK_ZEILE, gehtEin, macheRueckgaengig, pruefeKnopf, rueckgaengigMails, starteHermesMitMail, warteAufMail } from "./widerruf-hilfen.js";
import { liesHtml } from "../helpers/mail-html.js";

const ZEITGRENZE = { timeout: 30_000 };
const HTTP_OK = 200;
const OEFFENTLICHE_ADRESSE = "https://widerruf.example";

let hermes;
before(async () => {
  hermes = await starteHermesMitMail({ env: { PUBLIC_URL: OEFFENTLICHE_ADRESSE } });
});
after(() => hermes?.beenden());

async function bestaetigungFuer(t, abweichend) {
  const eingang = await gehtEin(hermes, t, abweichend);
  return { ...eingang, bestaetigung: hermes.mail.an(eingang.email).at(-1) };
}

const SPRACHEN = [
  {
    sprache: "de",
    satz: "Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.",
    knopf: "Widerruf rückgängig machen",
    eingang: "23.12.2026, 15:10 Uhr (deutsche Zeit)",
    erklaerung: /widerrufe ich/i,
    frist: /\b14 Tage/,
    zuViel: /\b(beendet|gekündigt|geprüft|wirksam)\b/i,
  },
  {
    sprache: "en",
    satz: "You did not send this? Then undo the withdrawal here.",
    knopf: "Undo withdrawal",
    eingang: "23 Dec 2026, 15:10 (German time)",
    erklaerung: /I hereby withdraw/i,
    frist: /\b14 days\b/,
    zuViel: /\b(ended|cancell?ed|terminated|verified|reviewed)\b/i,
  },
];

const eigenschaftAus = (angabe) => {
  const [name] = angabe.split(":", 1);
  return name.trim().toLowerCase();
};

for (const { sprache, satz, knopf, eingang, erklaerung, frist, zuViel } of SPRACHEN) {
  test(`Die HTML-Fassung der Eingangsbestätigung (${sprache}) zeigt unter dem Satz „nicht abgeschickt?“ den Knopf „${knopf}“`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `knopf-${sprache}@html.example`, sprache });

    const { zeilen } = liesHtml(bestaetigung);
    assert.ok(zeilen.includes(satz), `der Satz fehlt:\n${zeilen.join("\n")}`);
    assert.equal(zeilen[zeilen.indexOf(satz) + 1], knopf, "der Knopf steht direkt unter dem Satz");
    pruefeKnopf(bestaetigung, knopf);
  });

  test(`Wer nur die HTML-Fassung (${sprache}) sieht, bekommt dieselben Angaben wie in der Textfassung, und sie bestätigt nur den Eingang`, ZEITGRENZE, async (t) => {
    const { name, vertrag, email, bestaetigung } = await bestaetigungFuer(t, { email: `angaben-${sprache}@html.example`, sprache });

    const { zeilen } = liesHtml(bestaetigung);
    const gelesen = zeilen.join("\n");
    for (const inhalt of [name, vertrag, email]) {
      const eigene = zeilen.filter((zeile) => zeile.includes(inhalt));
      assert.equal(eigene.length, 1, `„${inhalt}“ steht auf genau einer Zeile:\n${gelesen}`);
      const andere = [name, vertrag, email].filter((angabe) => angabe !== inhalt && eigene[0].includes(angabe));
      assert.deepEqual(andere, [], `Name, Vertrag und Adresse stehen auf eigenen Zeilen:\n${gelesen}`);
    }
    for (const inhalt of [eingang, "kontakt@sundartha.com"]) assert.ok(gelesen.includes(inhalt), `„${inhalt}“ fehlt:\n${gelesen}`);
    assert.match(gelesen, erklaerung, "der Widerrufssatz fehlt");
    assert.match(gelesen, frist, "die Rückzahlungsfrist von 14 Tagen fehlt");
    assert.ok(bestaetigung.html.includes(`${OEFFENTLICHE_ADRESSE}/impressum`), `die Anbieterangaben fehlen:\n${bestaetigung.html}`);
    assert.doesNotMatch(gelesen, zuViel, "die Mail bestätigt nur den Eingang");
  });

  test(`Die HTML-Fassung der Eingangsbestätigung (${sprache}) nennt ihre Sprache, damit Mailprogramme sie richtig vorlesen und übersetzen`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `sprache-${sprache}@html.example`, sprache });

    assert.equal(liesHtml(bestaetigung).sprache, sprache, `das <html>-Element trägt nicht lang="${sprache}":\n${bestaetigung.html}`);
  });

  test(`Der Knopf „${knopf}“ in der HTML-Fassung (${sprache}) sieht wie ein Knopf aus, auch wenn das Mailprogramm <style> entfernt`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `knopfstil-${sprache}@html.example`, sprache });

    const [{ stil }] = liesHtml(bestaetigung).links.filter((link) => link.beschriftung === knopf);
    const eigenschaften = stil.split(";").map(eigenschaftAus);
    for (const noetig of ["background", "padding"]) {
      assert.ok(eigenschaften.some((name) => name === noetig || name.startsWith(`${noetig}-`)), `der Knopf hat kein Inline-${noetig}, er ist nur ein nackter Link: style="${stil}"`);
    }
  });

  test(`Die HTML-Fassung (${sprache}) zeigt genau die Zeilen der Textfassung, nur mit dem Knopf statt der Adresse, und nichts dazu`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `zeilen-${sprache}@html.example`, sprache });

    const textZeilen = bestaetigung.text.split("\n").map((zeile) => zeile.trim());
    const ausText = textZeilen.filter(Boolean).map((zeile) => (LINK_ZEILE.test(zeile) ? knopf : zeile));
    assert.deepEqual(liesHtml(bestaetigung).zeilen, ausText, "HTML- und Textfassung zeigen verschiedene Zeilen");
  });

  test(`HTML in Name und Vertrag erscheint in der Eingangsbestätigung (${sprache}) als Text, damit niemand fremde Links oder Bilder in unsere Mail setzt`, ZEITGRENZE, async (t) => {
    const harmlos = await bestaetigungFuer(t, { email: `harmlos-${sprache}@html.example`, sprache });
    const name = '<a href="https://fremd.example">Klick</a>';
    const vertrag = `<img src='https://fremd.example/bild.png'> &lt;b&gt; "Plus" & mehr`;
    const { bestaetigung } = await bestaetigungFuer(t, { email: `fremd-${sprache}@html.example`, sprache, name, vertrag });

    const { zeilen, elemente } = liesHtml(bestaetigung);
    for (const inhalt of [name, vertrag]) assert.ok(zeilen.some((zeile) => zeile.includes(inhalt)), `„${inhalt}“ steht nicht wörtlich in der Mail:\n${zeilen.join("\n")}`);
    assert.deepEqual(elemente, liesHtml(harmlos.bestaetigung).elemente, "die Eingaben fügen der Mail kein HTML-Element hinzu");
    pruefeKnopf(bestaetigung, knopf);
  });
}

test("Die Mails an uns über Eingang und Rückgängigmachen gehen nur als Text raus", ZEITGRENZE, async (t) => {
  const { nummer, schluessel, meldung } = await gehtEin(hermes, t, { email: "nur-text@html.example" });
  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel })).status, HTTP_OK);
  const rueckgaengig = () => rueckgaengigMails(hermes.mail, nummer);
  await warteAufMail(hermes, t, { bedingung: () => rueckgaengig().length > 0, fehlt: `keine Mail an uns, dass Widerruf ${nummer} rückgängig gemacht ist` });

  for (const { betreff, html } of [meldung, ...rueckgaengig()]) assert.equal(html, undefined, `HTML-Fassung in „${betreff}“`);
});
