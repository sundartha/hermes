import assert from "node:assert/strict";
import { test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { aboAngelegt, datumBerlin, gekauftesAbo, mitHermes, rechtstext } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MS_PER_S = 1000;
const ABGESCHLOSSEN_KURZ_VOR_MITTERNACHT_UTC_S = Date.UTC(2026, 11, 24, 23, 30) / MS_PER_S;
const UHRZEIT = /\d{1,2}:\d{2}/;
const ANBIETER_ABSCHNITTE = Object.freeze({ de: ["Anbieter", "Kontakt"], en: ["Provider", "Contact"] });

const SPRACHEN = [
  { sprache: "de", locale: "de-DE", datum: "25.12.2026", tarif: "Starter", monat: "4,99 €", einrichtung: "2,00 €", epoche: "01.01.1970" },
  { sprache: "en", locale: "en-GB", datum: "25 Dec 2026", tarif: "Starter", monat: "€4.99", einrichtung: "€2.00", epoche: "1 Jan 1970" },
];

async function kaufUndVersand(t, abo, ereignis = aboAngelegt(abo)) {
  let ergebnis;
  await mitHermes(t, { abos: [abo] }, async (hermes) => {
    assert.equal((await hermes.sende(ereignis)).status, HTTP_OK, "Stripe bekommt 200");
    await hermes.kundenmailLauf();
    ergebnis = hermes.mailsAnKunden();
  });
  return ergebnis;
}

async function bestaetigung(t, sprache) {
  const mails = await kaufUndVersand(t, gekauftesAbo({ sprache, tarif: "starter", abgeschlossen: ABGESCHLOSSEN_KURZ_VOR_MITTERNACHT_UTC_S }));
  assert.equal(mails.length, 1, "genau eine Vertragsbestätigung an die Kontoadresse");
  return mails[0].text;
}

for (const { sprache, locale, datum, tarif, monat, einrichtung } of SPRACHEN) {
  test(`Vertragsbestätigung (${sprache}): das Datum des Vertragsschlusses steht ohne Uhrzeit in der Mail`, { timeout: ZEITGRENZE_MS }, async (t) => {
    assert.equal(datumBerlin(ABGESCHLOSSEN_KURZ_VOR_MITTERNACHT_UTC_S, locale), datum, "Testaufbau: in Berlin ist schon der nächste Tag");
    const text = await bestaetigung(t, sprache);

    const zeilen = text.split("\n").filter((zeile) => zeile.includes(datum));
    assert.ok(zeilen.length > 0, `das Datum ${datum} steht in der Mail`);
    for (const zeile of zeilen) assert.doesNotMatch(zeile, UHRZEIT, `die Zeile mit dem Datum nennt keine Uhrzeit: „${zeile}“`);
  });

  test(`Vertragsbestätigung (${sprache}): Tarif, Monatspreis, Einrichtungspreis und Datum stehen je auf einer eigenen Zeile`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const text = await bestaetigung(t, sprache);
    const zeilen = text.split("\n");
    const werte = [tarif, monat, einrichtung, datum];

    for (const wert of werte) {
      const andere = werte.filter((anderer) => anderer !== wert);
      const eigene = zeilen.filter((zeile) => zeile.includes(wert) && andere.every((anderer) => !zeile.includes(anderer)));
      assert.ok(eigene.length > 0, `„${wert}“ steht auf einer Zeile ohne ${andere.map((a) => `„${a}“`).join(", ")}; Zeilen mit dem Wert: ${JSON.stringify(zeilen.filter((zeile) => zeile.includes(wert)))}`);
    }
  });

  test(`Vertragsbestätigung (${sprache}): Anbieter, Kontakt und jeder AGB-Abschnitt stehen als eigener Absatz mit Überschrift in der Mail`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const text = await bestaetigung(t, sprache);
    const impressum = rechtstext(`imprint.${sprache}.json`).sections;
    for (const ueberschrift of ANBIETER_ABSCHNITTE[sprache]) {
      const abschnitt = impressum.find((eintrag) => eintrag.heading === ueberschrift);
      assert.ok(abschnitt, `Testaufbau: das Impressum (${sprache}) hat den Abschnitt „${ueberschrift}“`);
      assert.ok(text.includes(`\n\n${abschnitt.heading}\n${abschnitt.text}`), `der Impressum-Abschnitt „${ueberschrift}“ steht als eigener Absatz mit Überschrift in der Mail`);
    }
    const agb = rechtstext(`terms.${sprache}.json`);
    assert.ok(text.includes(`\n\n${agb.title}\n\n`), `der Titel der AGB „${agb.title}“ steht als eigener Absatz in der Mail`);
    for (const { heading, text: abschnitt } of agb.sections) {
      assert.ok(text.includes(`\n\n${heading}\n${abschnitt}`), `der AGB-Abschnitt „${heading}“ steht als eigener Absatz mit Überschrift in der Mail`);
    }
  });

  test(`Vertragsbestätigung (${sprache}): die Mail endet mit dem letzten Teil der AGB, danach folgt nichts`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const text = await bestaetigung(t, sprache);
    const agb = rechtstext(`terms.${sprache}.json`);
    const letzter = agb.sections.at(-1);
    const schluss = agb.note ? `\n\n${agb.note}` : `\n\n${letzter.heading}\n${letzter.text}`;
    assert.ok(text.trimEnd().endsWith(schluss), `die Mail endet mit „${schluss.trim().slice(0, 60)}…“; tatsächliches Ende: ${JSON.stringify(text.trimEnd().slice(-120))}`);
  });
}

for (const { sprache, locale, epoche } of SPRACHEN) {
  test(`Vertragsbestätigung (${sprache}): meldet Stripe ein Abo ohne Beginn und ohne Anlagezeit, kommt genau eine Bestätigung mit dem Datum des Abgleichs`, { timeout: ZEITGRENZE_MS }, async (t) => {
    steuereTestUhr({ art: "anhalten" });
    const abgleichS = Math.floor(jetztMs() / MS_PER_S);
    const abo = gekauftesAbo({ sprache, tarif: "starter" });
    assert.equal(abo.start_date ?? abo.created, undefined, "Testaufbau: das Abo hat weder start_date noch created");
    const mails = await kaufUndVersand(t, abo, { ...aboAngelegt(abo), created: abgleichS });

    assert.equal(mails.length, 1, "genau eine Vertragsbestätigung an die Kontoadresse");
    const [{ text }] = mails;
    const erwartet = datumBerlin(abgleichS, locale);
    assert.ok(text.includes(erwartet), `die Mail nennt das Datum des Abgleichs (${erwartet}) in Berliner Zeit`);
    assert.ok(!text.includes(epoche), `die Mail nennt nicht den ${epoche}`);
  });
}
