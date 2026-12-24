import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { gehtEin, macheRueckgaengig, pruefeKnopf, rueckgaengigMails, starteHermesMitMail, warteAufMail } from "./widerruf-hilfen.js";
import { bilder, liesHtml, ohneKopfdaten, sichtbareZeilen, stilAngaben, woerter } from "../helpers/mail-html.js";

const ZEITGRENZE = { timeout: 30_000 };
const HTTP_OK = 200;
const BUESTE = "https://sundartha.com/mail/bueste-marcus.png";

let hermes;
before(async () => {
  hermes = await starteHermesMitMail();
});
after(() => hermes?.beenden());

async function bestaetigungFuer(t, abweichend) {
  const eingang = await gehtEin(hermes, t, abweichend);
  return { ...eingang, bestaetigung: hermes.mail.an(eingang.email).at(-1) };
}

const SPRACHEN = [
  {
    sprache: "de",
    vorschau: "Wir haben deinen Widerruf erhalten.",
    ueberschrift: "Dein Widerruf ist da.",
    anrede: "Hallo,",
    impressum: "https://sundartha.com/impressum",
    satz: "Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.",
    knopf: "Widerruf rückgängig machen",
    eingang: "23.12.2026, 15:10 Uhr (deutsche Zeit)",
    erklaerung: /widerrufe ich/i,
    frist: /\b14 Tage/,
    zuViel: /\b(beendet|gekündigt|geprüft|wirksam)\b/i,
  },
  {
    sprache: "en",
    vorschau: "We have received your withdrawal.",
    ueberschrift: "We got your withdrawal.",
    anrede: "Hello,",
    impressum: "https://sundartha.com/legal/imprint",
    satz: "You did not send this? Then undo the withdrawal here.",
    knopf: "Undo withdrawal",
    eingang: "23 Dec 2026, 15:10 (German time)",
    erklaerung: /I hereby withdraw/i,
    frist: /\b14 days\b/,
    zuViel: /\b(ended|cancell?ed|terminated|verified|reviewed)\b/i,
  },
];

const hatEigenschaft = (stil, gesucht) => stilAngaben(stil).some(([name]) => name === gesucht || name.startsWith(`${gesucht}-`));

for (const { sprache, vorschau, ueberschrift, anrede, impressum, satz, knopf, eingang, erklaerung, frist, zuViel } of SPRACHEN) {
  test(`Die HTML-Fassung der Eingangsbestätigung (${sprache}) zeigt unter dem Satz „nicht abgeschickt?“ den Knopf „${knopf}“`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `knopf-${sprache}@html.example`, sprache });

    const { zeilen } = liesHtml(bestaetigung);
    assert.ok(zeilen.includes(satz), `der Satz fehlt:\n${zeilen.join("\n")}`);
    assert.equal(zeilen[zeilen.indexOf(satz) + 1], knopf, "der Knopf steht direkt unter dem Satz");
    pruefeKnopf(bestaetigung, knopf);
  });

  test(`Wer nur die HTML-Fassung (${sprache}) sieht, bekommt dieselben Angaben wie in der Textfassung, und sie bestätigt nur den Eingang`, ZEITGRENZE, async (t) => {
    const { name, vertrag, email, bestaetigung } = await bestaetigungFuer(t, { email: `angaben-${sprache}@html.example`, sprache });

    const { zeilen, links } = liesHtml(bestaetigung);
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
    assert.ok(links.some(({ ziel }) => ziel === impressum), `die Anbieterangaben fehlen:\n${bestaetigung.html}`);
    assert.doesNotMatch(gelesen, zuViel, "die Mail bestätigt nur den Eingang");
  });

  test(`Die HTML-Fassung der Eingangsbestätigung (${sprache}) nennt ihre Sprache, damit Mailprogramme sie richtig vorlesen und übersetzen`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `sprache-${sprache}@html.example`, sprache });

    assert.equal(liesHtml(bestaetigung).sprache, sprache, `das <html>-Element trägt nicht lang="${sprache}":\n${bestaetigung.html}`);
  });

  test(`Der Knopf „${knopf}“ in der HTML-Fassung (${sprache}) sieht wie ein Knopf aus, auch wenn das Mailprogramm <style> entfernt`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `knopfstil-${sprache}@html.example`, sprache });

    const [{ stil, zellenStil }] = liesHtml(bestaetigung).links.filter((link) => link.beschriftung === knopf);
    assert.ok(hatEigenschaft(stil, "padding"), `der Knopf hat keinen Inline-Innenabstand, er ist nur ein nackter Link: style="${stil}"`);
    const farbig = [stil, zellenStil].some((einer) => hatEigenschaft(einer, "background"));
    assert.ok(farbig, `weder der Knopf noch die Zelle direkt darum hat inline einen Hintergrund: style="${stil}", Zelle: style="${zellenStil}"`);
  });

  test(`Die HTML-Fassung (${sprache}) zeigt unter dem Kopf jede Angabe der Textfassung, in derselben Reihenfolge und ohne Zusatz`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `zeilen-${sprache}@html.example`, sprache });

    const ausText = woerter(bestaetigung.text);
    const ausHtml = woerter(sichtbareZeilen(bestaetigung).join("\n"));
    assert.deepEqual(ausHtml.slice(-ausText.length), ausText, "HTML- und Textfassung zeigen verschiedene Angaben");
  });

  test(`Die Eingangsbestätigung (${sprache}) sieht aus wie unsere anderen Kundenmails: Vorschausatz, Büste und Überschrift, darunter gleich die Anrede ohne Schild mit Witz`, ZEITGRENZE, async (t) => {
    const { bestaetigung } = await bestaetigungFuer(t, { email: `gestaltung-${sprache}@html.example`, sprache });

    assert.equal(liesHtml({ html: ohneKopfdaten(bestaetigung.html) }).zeilen[0], vorschau, "im Posteingang erscheint hinter dem Betreff der Vorschausatz");
    const zeilen = sichtbareZeilen(bestaetigung);
    const ab = zeilen.indexOf(ueberschrift);
    assert.deepEqual(zeilen.slice(ab, ab + 2), [ueberschrift, anrede], "unter der Überschrift folgt gleich die Anrede");
    const gefunden = bilder(bestaetigung);
    assert.ok(gefunden.some(({ adresse }) => adresse === BUESTE), `die Büste ${BUESTE} fehlt`);
    for (const { adresse, alt } of gefunden) assert.equal(alt, "", `${adresse} ist Schmuck und braucht ein leeres alt`);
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

test("Was der Kunde eingetragen hat, steht Zeichen für Zeichen in der HTML-Fassung, auch „E-Mail“ mit normalem Bindestrich", ZEITGRENZE, async (t) => {
  const eingaben = { name: "Erika E-Mail", vertrag: "Hermes Starter, bestellt per E-Mail", email: "E-Mail@kunde.example" };
  const { bestaetigung } = await bestaetigungFuer(t, eingaben);

  const gelesen = liesHtml(bestaetigung).zeilen.join("\n");
  for (const eingabe of Object.values(eingaben)) assert.ok(gelesen.includes(eingabe), `„${eingabe}“ steht verändert in der Mail:\n${gelesen}`);
});

test("Die Mails an uns über Eingang und Rückgängigmachen gehen nur als Text raus", ZEITGRENZE, async (t) => {
  const { nummer, schluessel, meldung } = await gehtEin(hermes, t, { email: "nur-text@html.example" });
  assert.equal((await macheRueckgaengig(hermes.srv, { schluessel })).status, HTTP_OK);
  const rueckgaengig = () => rueckgaengigMails(hermes.mail, nummer);
  await warteAufMail(hermes, t, { bedingung: () => rueckgaengig().length > 0, fehlt: `keine Mail an uns, dass Widerruf ${nummer} rückgängig gemacht ist` });

  for (const { betreff, html } of [meldung, ...rueckgaengig()]) assert.equal(html, undefined, `HTML-Fassung in „${betreff}“`);
});
