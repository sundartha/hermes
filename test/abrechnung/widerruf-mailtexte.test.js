import assert from "node:assert/strict";
import { test } from "node:test";

import { bestaetigungsMail, meldungAnUns, rueckgaengigMeldung } from "../../src/billing/widerruf-mailtexte.ts";
import { pruefeFusszeile } from "../helpers/vertragsbestaetigung-teile.js";

const widerruf = (abweichend = {}) => ({
  id: "17",
  rueckgaengigSchluessel: "11111111-2222-4333-8444-555555555555",
  eingegangenAt: new Date("2026-12-23T14:10:00Z"),
  name: "Erika Beispiel",
  vertrag: "Hermes Starter vom 20.12.2026",
  email: "erika@kunde.example",
  sprache: "de",
  ...abweichend,
});

const BESTAETIGUNG = [
  {
    sprache: "de",
    betreff: "Eingangsbestätigung deines Widerrufs",
    ueberschrift: "Dein Widerruf ist da.",
    anrede: "Hallo,",
    angaben: ["Eingegangen: 23.12.2026, 15:10 Uhr (deutsche Zeit)", "Name: Erika Beispiel", "Vertrag: Hermes Starter vom 20.12.2026", "E-Mail-Adresse: erika@kunde.example"],
    erklaerung: "Hiermit widerrufe ich den folgenden Vertrag mit der Sundartha UG (haftungsbeschränkt).",
    frist: "spätestens 14 Tage nach diesem Eingang",
  },
  {
    sprache: "en",
    betreff: "We received your withdrawal",
    ueberschrift: "We got your withdrawal.",
    anrede: "Hello,",
    angaben: ["Received: 23 Dec 2026, 15:10 (German time)", "Name: Erika Beispiel", "Contract: Hermes Starter vom 20.12.2026", "Email address: erika@kunde.example"],
    erklaerung: "I hereby withdraw from the following contract with Sundartha UG (haftungsbeschränkt).",
    frist: "no later than 14 days after we received your withdrawal",
  },
];

const absaetzeVon = (text) => text.replaceAll("\u00a0", " ").split("\n\n");

for (const { sprache, betreff, ueberschrift, anrede, angaben, erklaerung, frist } of BESTAETIGUNG) {
  test(`Die Eingangsbestätigung (${sprache}) nennt Eingang, Name, Vertrag und Adresse untereinander, je auf einer eigenen Zeile`, () => {
    const absaetze = absaetzeVon(bestaetigungsMail(widerruf({ sprache })).text);
    assert.deepEqual(absaetze.filter((absatz) => absatz.includes("erika@kunde.example")), [angaben.join("\n")]);
  });

  test(`Die Eingangsbestätigung (${sprache}) wiederholt die Widerrufserklärung und nennt die Rückzahlungsfrist von 14 Tagen`, () => {
    const { text } = bestaetigungsMail(widerruf({ sprache }));
    assert.ok(text.includes(erklaerung), `„${erklaerung}“ fehlt:\n${text}`);
    assert.ok(text.includes(frist), `„${frist}“ fehlt:\n${text}`);
  });

  test(`Die Eingangsbestätigung (${sprache}) hat Betreff und Überschrift ihrer Sprache und endet mit unserer gemeinsamen Fußzeile`, () => {
    const { subject, text } = bestaetigungsMail(widerruf({ sprache }));
    assert.equal(subject, betreff);
    assert.equal(absaetzeVon(text)[0], ueberschrift);
    pruefeFusszeile(text.split("\n\n--\n")[1], sprache);
  });

  test(`Die Eingangsbestätigung (${sprache}) grüßt ohne den eingegebenen Namen, damit niemand fremde Texte in die Anrede unserer Mail setzt`, () => {
    const { text } = bestaetigungsMail(widerruf({ sprache, name: "Gewinnspiel https://fremd.example" }));
    assert.equal(absaetzeVon(text)[1], anrede);
    assert.deepEqual(text.split("\n").filter((zeile) => zeile.includes("Gewinnspiel")), ["Name: Gewinnspiel https://fremd.example"]);
  });
}

const LAGE = Object.freeze({ tenantId: "t_erika", planSlug: "starter", subscriptionId: "sub_erika", zustand: "aktiv" });
const meldung = ({ lage = LAGE, bestaetigt = true, ...abweichend } = {}) => meldungAnUns(widerruf(abweichend), { lage, bestaetigt });

for (const { fall, eingang, erstattenBis } of [
  { fall: "über den Jahreswechsel", eingang: "2026-12-23T14:10:00Z", erstattenBis: "06.01.2027" },
  { fall: "kurz vor Mitternacht, Beginn der Sommerzeit in der Frist", eingang: "2026-03-20T22:30:00Z", erstattenBis: "03.04.2026" },
  { fall: "kurz nach Mitternacht, Ende der Sommerzeit in der Frist", eingang: "2026-10-19T22:30:00Z", erstattenBis: "03.11.2026" },
]) {
  test(`Erstattungsfrist ${fall}: Betreff und Text unserer Meldung nennen den ${erstattenBis}`, () => {
    const { subject, text } = meldung({ eingegangenAt: new Date(eingang) });
    assert.equal(subject, `Widerruf 17 eingegangen, zu erledigen bis ${erstattenBis}`);
    assert.ok(text.includes(`Bis ${erstattenBis} über dasselbe Zahlungsmittel erstatten`), `die Frist fehlt:\n${text}`);
  });
}

test("Unsere Meldung nennt die Angaben des Kunden mit der Eingangszeit in deutscher Schreibweise, auch wenn er auf Englisch widerruft", () => {
  assert.equal(
    absaetzeVon(meldung({ sprache: "en" }).text)[0],
    "Eingegangen am 23.12.2026, 15:10 Uhr (deutsche Zeit)\nName: Erika Beispiel\nVertrag: Hermes Starter vom 20.12.2026\nE-Mail-Adresse: erika@kunde.example",
  );
});

for (const { fall, lage, konto } of [
  { fall: "Kunde mit Abo", lage: LAGE, konto: "Konto zu dieser E-Mail-Adresse: t_erika\nTarif: starter, Zustand: aktiv\nStripe-Abo: sub_erika" },
  { fall: "Kunde ohne Abo", lage: { tenantId: "t_erika", planSlug: null, subscriptionId: null, zustand: null }, konto: "Konto zu dieser E-Mail-Adresse: t_erika\nTarif: keiner, Zustand: unbekannt\nStripe-Abo: keines" },
  { fall: "kein eindeutiges Konto", lage: null, konto: "Zu dieser E-Mail-Adresse gibt es kein eindeutiges Konto. Bitte beim Absender nachfragen." },
]) {
  test(`Unsere Meldung sagt, zu welchem Konto der Widerruf gehört: ${fall}`, () => {
    assert.equal(absaetzeVon(meldung({ lage }).text)[1], konto);
  });
}

for (const { bestaetigt, satz } of [
  { bestaetigt: true, satz: /^Die Eingangsbestätigung ist verschickt\.$/m },
  { bestaetigt: false, satz: /^Die Eingangsbestätigung ging noch nicht raus\..*notfalls von Hand bestätigen/m },
]) {
  test(`Unsere Meldung sagt, dass die Eingangsbestätigung ${bestaetigt ? "" : "noch nicht "}verschickt ist`, () => {
    assert.match(meldung({ bestaetigt }).text, satz);
  });
}

test("Unsere Meldung nennt als ersten Schritt, nach einer Mail „rückgängig gemacht“ zu sehen, danach die übrigen; die Angaben gelten als ungeprüft", () => {
  const { text } = meldung();
  const schritte = text.slice(text.indexOf("Zu tun:")).split("\n").slice(1);
  const erwartet = [/^1\. .*rückgängig gemacht/, /^2\. .*Angaben zum Konto.*nicht geprüft/, /^3\. .*rechtzeitig/, /^4\. .*Abo in Stripe sofort beenden/, /^5\. .*erstatten/];
  assert.equal(schritte.length, erwartet.length, `Schritte unter „Zu tun“:\n${text}`);
  for (const [stelle, schritt] of erwartet.entries()) assert.match(schritte[stelle], schritt);
});

test("Unsere Mail „rückgängig gemacht“ sagt im Betreff, dass das Abo weiterläuft und nichts zu erstatten ist", () => {
  assert.equal(rueckgaengigMeldung(widerruf(), LAGE).subject, "Widerruf 17 rückgängig gemacht, Abo nicht beenden, nichts erstatten");
});

for (const { fall, lage, konto } of [
  { fall: "Kunde mit Abo", lage: LAGE, konto: "Konto zu dieser E-Mail-Adresse: t_erika\nTarif: starter, Zustand: aktiv\nStripe-Abo: sub_erika" },
  { fall: "kein eindeutiges Konto, beim Absender ist nichts mehr nachzufragen", lage: null, konto: "Zu dieser E-Mail-Adresse gibt es kein eindeutiges Konto." },
]) {
  test(`Unsere Mail „rückgängig gemacht“ nennt Angaben und Konto und gilt nur für diesen einen Widerruf: ${fall}`, () => {
    assert.deepEqual(absaetzeVon(rueckgaengigMeldung(widerruf({ sprache: "en" }), lage).text), [
      "Eingegangen am 23.12.2026, 15:10 Uhr (deutsche Zeit)\nName: Erika Beispiel\nVertrag: Hermes Starter vom 20.12.2026\nE-Mail-Adresse: erika@kunde.example",
      konto,
      "Das gilt nur für Widerruf 17. Andere Widerrufe derselben Adresse bleiben bestehen.",
    ]);
  });
}

for (const { fall, mail } of [
  { fall: "Widerruf eingegangen", mail: meldung() },
  { fall: "Widerruf rückgängig gemacht", mail: rueckgaengigMeldung(widerruf(), LAGE) },
]) {
  test(`Unsere Mail „${fall}“ ist reiner Text und verrät den Schlüssel nicht, mit dem nur der Kunde den Widerruf rückgängig macht`, () => {
    assert.equal(mail.html, undefined);
    assert.ok(!mail.text.includes("11111111-2222-4333-8444-555555555555"), `der Schlüssel steht in unserer Mail:\n${mail.text}`);
  });
}
