import { test } from "node:test";
import assert from "node:assert/strict";

import { KAUF, aboAngelegt, datumBerlin, gekauftesAbo, mitHermes, rechtstext } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ABGESCHLOSSEN_KURZ_VOR_MITTERNACHT_UTC_S = Date.UTC(2026, 11, 24, 23, 30) / 1000;
const ABGESCHLOSSEN_S = ABGESCHLOSSEN_KURZ_VOR_MITTERNACHT_UTC_S;
const DATUM_IN_BERLIN = "25.12.2026";
const ZUSTIMMUNG_AM_HAEKCHEN = Object.freeze({
  de: "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt.",
  en: "I expressly request that Sundartha begins providing the service before the withdrawal period expires.",
});
const ANBIETER_ABSCHNITTE = Object.freeze({ de: ["Anbieter", "Kontakt"], en: ["Provider", "Contact"] });
const ZAHLUNG_BEHAUPTET = /abgebucht wurde|wurden? abgebucht|hast du bezahlt|bezahlt hast|gezahlt hast|was charged|were charged|you paid|you have paid/i;

const zeilenMit = (text, teil) => text.split("\n").filter((zeile) => zeile.includes(teil));

function pruefeRechtstexte(text, sprache) {
  const agb = rechtstext(`terms.${sprache}.json`);
  assert.ok(text.includes(agb.title), `der Titel der AGB (${sprache}) steht in der Mail`);
  for (const { heading, text: abschnitt } of agb.sections) {
    assert.ok(text.includes(heading), `die Überschrift „${heading}“ der AGB steht in der Mail`);
    assert.ok(text.includes(abschnitt), `der Abschnitt „${heading}“ der AGB steht unverändert in der Mail`);
  }
  if (agb.note) assert.ok(text.includes(agb.note), "der Hinweis unter den AGB steht wie auf der Website in der Mail");
  const impressum = rechtstext(`imprint.${sprache}.json`).sections;
  for (const ueberschrift of ANBIETER_ABSCHNITTE[sprache]) {
    const abschnitt = impressum.find((eintrag) => eintrag.heading === ueberschrift);
    assert.ok(abschnitt, `Testaufbau: das Impressum (${sprache}) hat den Abschnitt „${ueberschrift}“`);
    assert.ok(text.includes(abschnitt.text), `Anbieter mit Anschrift und Kontakt: der Abschnitt „${ueberschrift}“ des Impressums steht in der Mail`);
  }
  assert.ok(text.includes(ZUSTIMMUNG_AM_HAEKCHEN[sprache]), "der Zustimmungstext zum sofortigen Beginn, wie ihn der Kunde am Häkchen der Bezahlseite gesehen hat, steht wörtlich in der Mail");
}

function pruefeBetrag(text, { betrag, wofuer, beschreibung }) {
  const zeilen = zeilenMit(text, betrag);
  assert.ok(zeilen.some((zeile) => wofuer.test(zeile)), `${beschreibung}: „${betrag}“ steht in der Mail mit seinem Zweck; Zeilen mit dem Betrag: ${JSON.stringify(zeilen)}`);
  for (const zeile of zeilen) assert.doesNotMatch(zeile, ZAHLUNG_BEHAUPTET, `die Mail behauptet keine Abbuchung von ${betrag}`);
}

async function kaufUndVersand(t, abo) {
  let ergebnis;
  await mitHermes(t, { abos: [abo] }, async (hermes) => {
    const antwort = await hermes.sende(aboAngelegt(abo));
    assert.equal(antwort.status, HTTP_OK, "Stripe bekommt 200");
    await hermes.kundenmailLauf();
    ergebnis = { mails: hermes.mailsAnKunden(), alle: hermes.anbieter.mails, zeilen: await hermes.zeilen() };
  });
  return ergebnis;
}

test("Kauf Starter auf Deutsch: nach dem Kauf und einem Lauf des Zeitplans kundenmail geht genau eine Vertragsbestätigung an die Kontoadresse, mit Tarif, Preisen, Datum, Anbieter, Zustimmungstext und den vollständigen AGB", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { mails, alle } = await kaufUndVersand(t, gekauftesAbo({ sprache: "de", tarif: "starter", abgeschlossen: ABGESCHLOSSEN_S }));

  assert.equal(alle.length, 1, `genau eine Mail geht hinaus: ${JSON.stringify(alle.map((m) => ({ to: m.to, subject: m.subject })))}`);
  assert.equal(mails.length, 1, "sie geht an die Adresse des Kontos");
  const [{ text, subject }] = mails;
  assert.ok(subject?.trim(), "die Mail hat einen Betreff");

  assert.ok(text.includes("Starter"), "der Tarif steht in der Mail");
  pruefeBetrag(text, { betrag: "4,99 €", wofuer: /Monat/i, beschreibung: "Preis je Monat" });
  assert.match(text, /\b30\b[^\n]*Minuten|Minuten[^\n]*\b30\b/, "die enthaltenen 30 Gesprächsminuten stehen in der Mail");
  pruefeBetrag(text, { betrag: "2,00 €", wofuer: /Einrichtung|einmalig/i, beschreibung: "einmaliger Einrichtungspreis" });
  assert.equal(datumBerlin(ABGESCHLOSSEN_S, "de-DE"), DATUM_IN_BERLIN, "Testaufbau: der Vertragsschluss liegt in Berlin schon am nächsten Tag");
  assert.ok(text.includes(DATUM_IN_BERLIN), `das Datum des Vertragsschlusses steht in Berliner Zeit in der Mail (${DATUM_IN_BERLIN})`);
  assert.ok(text.includes("Muster-Widerrufsformular"), "das Muster-Widerrufsformular steht in der Mail");
  assert.ok(text.includes("Ende der Widerrufsbelehrung"), "die Widerrufsbelehrung steht vollständig in der Mail");
  pruefeRechtstexte(text, "de");
});

test("Gutschein: auch wenn Stripe einen Rabatt am Abo meldet, sagt die Mail, dass der tatsächlich abgebuchte Betrag auf der Rechnung steht, und behauptet keine Abbuchung des Tarifpreises", { timeout: ZEITGRENZE_MS }, async (t) => {
  const rabatt = { id: "di_vertrag_kauf", object: "discount", coupon: { id: "GRATIS", percent_off: 100 } };
  const ohne = await kaufUndVersand(t, gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S }));
  const mit = await kaufUndVersand(t, gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S, discount: rabatt, discounts: [rabatt.id] }));

  for (const [fall, { mails }] of [["ohne Rabatt", ohne], ["mit Rabatt", mit]]) {
    assert.equal(mails.length, 1, `${fall}: genau eine Vertragsbestätigung`);
    const [{ text }] = mails;
    assert.match(text, /Gutschein[^\n]*Rechnung|Rechnung[^\n]*Gutschein/, `${fall}: der Hinweis auf Gutschein und Rechnung steht in der Mail`);
    pruefeBetrag(text, { betrag: "4,99 €", wofuer: /Monat/i, beschreibung: `${fall}: Preis je Monat` });
  }
});

for (const { tarif, name, preis, minuten } of [
  { tarif: "starter", name: "Starter", preis: "€4.99", minuten: "30" },
  { tarif: "business", name: "Pro", preis: "€9.99", minuten: "120" },
]) {
  test(`Kauf ${name} auf Englisch: die Vertragsbestätigung kommt ganz auf Englisch, mit ${preis} im Monat, ${minuten} Minuten, €2.00 Einrichtung, englischen AGB und dem englischen Impressum`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { mails } = await kaufUndVersand(t, gekauftesAbo({ sprache: "en", tarif, abgeschlossen: ABGESCHLOSSEN_S }));

    assert.equal(mails.length, 1, "genau eine Vertragsbestätigung an die Kontoadresse");
    const [{ text }] = mails;
    assert.ok(text.includes(name), `der Tarif ${name} steht in der Mail`);
    pruefeBetrag(text, { betrag: preis, wofuer: /month/i, beschreibung: "Preis je Monat" });
    assert.match(text, new RegExp(`\\b${minuten}\\b[^\\n]*minutes|minutes[^\\n]*\\b${minuten}\\b`, "i"), `die ${minuten} enthaltenen Minuten stehen in der Mail`);
    pruefeBetrag(text, { betrag: "€2.00", wofuer: /set-?up|one-?(off|time)/i, beschreibung: "einmaliger Einrichtungspreis" });
    assert.match(text, /(voucher|coupon|promo(tion)? code)[^\n]*invoice|invoice[^\n]*(voucher|coupon|promo(tion)? code)/i, "der Hinweis auf Gutschein und Rechnung steht auf Englisch in der Mail");
    assert.ok(!text.includes("Widerrufsbelehrung"), "kein deutscher AGB-Text in der englischen Mail");
    assert.ok(!text.includes(ZUSTIMMUNG_AM_HAEKCHEN.de), "kein deutscher Zustimmungstext in der englischen Mail");
    pruefeRechtstexte(text, "en");
  });
}

test("Nachweis: zur verschickten Bestätigung steht in kundenmail eine Zeile mit Anlass, Abo, Mandant, Empfänger, Versandzeit und genau dem verschickten Text", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { mails, zeilen } = await kaufUndVersand(t, gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S }));

  assert.equal(mails.length, 1, "genau eine Vertragsbestätigung");
  assert.equal(zeilen.length, 1, "genau eine Zeile in kundenmail");
  const [zeile] = zeilen;
  assert.equal(zeile.anlass, "vertrag");
  assert.equal(zeile.abo_kennung, KAUF.abo);
  assert.equal(zeile.tenant_id, KAUF.tenant);
  assert.equal(zeile.empfaenger, KAUF.mail);
  assert.ok(zeile.versendet_at instanceof Date, `der Zeitpunkt des Versands ist gespeichert: ${zeile.versendet_at}`);
  assert.equal(zeile.text, mails[0].text, "der gespeicherte Text ist genau der verschickte Text");
});

test("Freischaltung bleibt: Stripe bekommt 200, das Konto wird aktiv, die Nummer wird beauftragt; dieselbe Meldung zweimal ergibt eine Zeile und eine Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  const abo = gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S });
  await mitHermes(t, { abos: [abo] }, async (hermes) => {
    assert.equal(await hermes.kontoStatus(), "suspended", "Testaufbau: vor dem Kauf ist das Konto nicht frei");
    const meldung = aboAngelegt(abo);

    assert.equal((await hermes.sende(meldung)).status, HTTP_OK, "die erste Zustellung wird mit 200 angenommen");
    assert.equal((await hermes.sende(meldung)).status, HTTP_OK, "die zweite Zustellung derselben Meldung wird mit 200 angenommen");
    assert.equal(await hermes.kontoStatus(), "active", "das Konto ist nach dem Kauf frei");
    assert.ok(hermes.provisioniert.includes(KAUF.tenant), "der Nummernkauf ist beauftragt");

    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();
    assert.equal((await hermes.zeilen()).length, 1, "eine Zeile in kundenmail");
    assert.equal(hermes.mailsAnKunden().length, 1, "eine Vertragsbestätigung");
  });
});

test("Absturz vor der Kopie: scheitert das Schreiben des neuen Abos, steht der Auftrag schon in kundenmail; stellt Stripe die Meldung erneut zu, gibt es genau eine Zeile und genau eine Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const abo = gekauftesAbo({ abgeschlossen: ABGESCHLOSSEN_S });
  await mitHermes(t, { abos: [abo] }, async (hermes) => {
    const meldung = aboAngelegt(abo);
    const heilen = hermes.kopieStuerztAb();
    const erste = await hermes.sende(meldung);
    const getroffen = heilen();

    assert.ok(getroffen > 0, "Testaufbau: das Schreiben des Abos in die Kopie wurde versucht und ist gescheitert");
    assert.notEqual(erste.status, HTTP_OK, "ohne geschriebene Kopie meldet der Webhook nicht 200, damit Stripe wiederholt");
    assert.equal((await hermes.zeilen()).length, 1, "der Auftrag zur Bestätigung ist gespeichert, bevor das Abo in der Kopie steht");

    assert.equal((await hermes.sende(meldung)).status, HTTP_OK, "die erneute Zustellung wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();
    assert.equal((await hermes.zeilen()).length, 1, "genau eine Zeile in kundenmail");
    assert.equal(hermes.mailsAnKunden().length, 1, "genau eine Vertragsbestätigung");
  });
});
