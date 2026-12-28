import assert from "node:assert/strict";
import { test } from "node:test";

import { bestaetigungsMail } from "../../src/billing/widerruf-mailtexte.ts";
import { bilder, liesHtml, ohneKopfdaten, sichtbareZeilen, stilAngaben, woerter } from "../helpers/mail-html.js";

const RUECKGAENGIG_LINK = "https://sundartha.com/widerruf/rueckgaengig#schluessel=17.11111111-2222-4333-8444-555555555555";
const BUESTE = "https://sundartha.com/mail/bueste-marcus.png";

const bestaetigung = (sprache) =>
  bestaetigungsMail({
    id: "17",
    rueckgaengigSchluessel: "11111111-2222-4333-8444-555555555555",
    eingegangenAt: new Date("2026-12-23T14:10:00Z"),
    name: "Erika Beispiel",
    vertrag: "Hermes Starter vom 20.12.2026",
    email: "erika@kunde.example",
    sprache,
  });

const hatEigenschaft = (stil, gesucht) => stilAngaben(stil).some(([name]) => name === gesucht || name.startsWith(`${gesucht}-`));

for (const { sprache, vorschau, ueberschrift, anrede, satz, knopf, zuViel } of [
  {
    sprache: "de",
    vorschau: "Wir haben deinen Widerruf erhalten.",
    ueberschrift: "Dein Widerruf ist da.",
    anrede: "Hallo,",
    satz: "Du hast das nicht abgeschickt? Dann mach den Widerruf hier rückgängig.",
    knopf: "Widerruf rückgängig machen",
    zuViel: /\b(beendet|gekündigt|geprüft|wirksam)\b/i,
  },
  {
    sprache: "en",
    vorschau: "We have received your withdrawal.",
    ueberschrift: "We got your withdrawal.",
    anrede: "Hello,",
    satz: "You did not send this? Then undo the withdrawal here.",
    knopf: "Undo withdrawal",
    zuViel: /\b(ended|cancell?ed|terminated|verified|reviewed)\b/i,
  },
]) {
  test(`Die Eingangsbestätigung (${sprache}) sagt als HTML und als Text dasselbe, in derselben Reihenfolge und ohne Zusatz`, () => {
    const mail = bestaetigung(sprache);
    const ausText = woerter(mail.text);
    const ausHtml = woerter(sichtbareZeilen(mail).join("\n"));
    assert.deepEqual(ausHtml.slice(-ausText.length), ausText);
  });

  test(`Der Knopf „${knopf}“ in der HTML-Fassung steht direkt unter dem Satz „nicht abgeschickt?“ und führt zum Rückgängigmachen dieses Widerrufs`, () => {
    const { zeilen, links } = liesHtml(bestaetigung(sprache));
    assert.equal(zeilen[zeilen.indexOf(satz) + 1], knopf, `unter „${satz}“ steht der Knopf:\n${zeilen.join("\n")}`);
    const wege = links.filter(({ ziel }) => ziel.includes("/widerruf/rueckgaengig")).map(({ ziel, beschriftung }) => ({ ziel, beschriftung }));
    assert.deepEqual(wege, [{ ziel: RUECKGAENGIG_LINK, beschriftung: knopf }]);
  });

  test(`Die Textfassung der Eingangsbestätigung (${sprache}) nennt den Link zum Rückgängigmachen einmal, direkt unter dem Satz „nicht abgeschickt?“`, () => {
    const zeilen = bestaetigung(sprache).text.split("\n").filter(Boolean);
    const ab = zeilen.indexOf(satz);
    assert.deepEqual(zeilen.slice(ab, ab + 3), [satz, `${knopf}:`, RUECKGAENGIG_LINK]);
    assert.equal(zeilen.filter((zeile) => zeile.includes("/widerruf/rueckgaengig")).length, 1);
  });

  test(`Die Eingangsbestätigung (${sprache}) bestätigt nur den Eingang, nicht dass der Widerruf wirksam oder das Abo beendet ist`, () => {
    assert.doesNotMatch(bestaetigung(sprache).text, zuViel);
  });

  test(`Die Eingangsbestätigung (${sprache}) sieht aus wie unsere anderen Kundenmails: Vorschausatz, Büste und Überschrift, darunter gleich die Anrede`, () => {
    const mail = bestaetigung(sprache);
    assert.equal(liesHtml({ html: ohneKopfdaten(mail.html) }).zeilen[0], vorschau, "im Posteingang erscheint hinter dem Betreff der Vorschausatz");
    const zeilen = sichtbareZeilen(mail);
    const ab = zeilen.indexOf(ueberschrift);
    assert.deepEqual(zeilen.slice(ab, ab + 2), [ueberschrift, anrede]);
    const adressen = bilder(mail).map(({ adresse }) => adresse);
    assert.ok(adressen.includes(BUESTE), `die Büste ${BUESTE} fehlt, Bilder: ${adressen.join(", ")}`);
  });
}

test("Der Knopf der Eingangsbestätigung sieht wie ein Knopf aus, auch wenn das Mailprogramm <style> entfernt", () => {
  const { stil, zellenStil } = liesHtml(bestaetigung("de")).links.find(({ ziel }) => ziel === RUECKGAENGIG_LINK);
  assert.ok(hatEigenschaft(stil, "padding"), `der Knopf hat inline keinen Innenabstand: style="${stil}"`);
  const farbig = [stil, zellenStil].some((einer) => hatEigenschaft(einer, "background"));
  assert.ok(farbig, `weder der Knopf noch die Zelle darum hat inline einen Hintergrund: style="${stil}", Zelle: style="${zellenStil}"`);
});
