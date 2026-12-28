import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { darfAntwortLesen, darfKundenangabenLesen, ERKLAERUNG, RUECKNAHME, vertragsName, zerlegeSchluessel } from "../../src/billing/widerruf-eingaben.ts";

const ERIKA = Object.freeze({ name: "Erika Beispiel", vertrag: "Hermes Starter vom 20.12.2026", email: "erika@kunde.example", sprache: "de" });
const DOMAIN = "@lang.example";
const emailMitLaenge = (laenge) => "a".repeat(laenge - DOMAIN.length) + DOMAIN;

for (const { fall, felder } of [
  { fall: "alle Angaben auf Deutsch", felder: {} },
  { fall: "auf Englisch", felder: { sprache: "en" } },
  { fall: "Name mit 120 Zeichen", felder: { name: "n".repeat(120) } },
  { fall: "Vertrag mit 300 Zeichen", felder: { vertrag: "v".repeat(300) } },
  { fall: "E-Mail-Adresse mit 254 Zeichen", felder: { email: emailMitLaenge(254) } },
]) {
  test(`Ein Widerruf gilt, und Hermes übernimmt ihn Wort für Wort: ${fall}`, () => {
    assert.deepEqual(ERKLAERUNG.parse({ ...ERIKA, ...felder }), { ...ERIKA, ...felder });
  });
}

for (const { fall, felder } of [
  { fall: "Name mit 121 Zeichen", felder: { name: "n".repeat(121) } },
  { fall: "Vertrag mit 301 Zeichen", felder: { vertrag: "v".repeat(301) } },
  { fall: "E-Mail-Adresse mit 255 Zeichen", felder: { email: emailMitLaenge(255) } },
  { fall: "Name leer", felder: { name: "" } },
  { fall: "Name nur Leerzeichen", felder: { name: "   " } },
  { fall: "Name fehlt", felder: { name: undefined } },
  { fall: "Name doppelt", felder: { name: ["Erika Beispiel", "Erika Beispiel"] } },
  { fall: "Vertrag leer", felder: { vertrag: "" } },
  { fall: "Vertrag nur Leerzeichen", felder: { vertrag: "   " } },
  { fall: "Vertrag fehlt", felder: { vertrag: undefined } },
  { fall: "Vertrag doppelt", felder: { vertrag: ["Hermes Starter", "Hermes Starter"] } },
  { fall: "E-Mail-Adresse leer", felder: { email: "" } },
  { fall: "E-Mail-Adresse nur Leerzeichen", felder: { email: "   " } },
  { fall: "E-Mail-Adresse fehlt", felder: { email: undefined } },
  { fall: "E-Mail-Adresse doppelt", felder: { email: ["erika@kunde.example", "erika@kunde.example"] } },
  { fall: "E-Mail-Adresse ohne @", felder: { email: "ohne-at" } },
  { fall: "zwei Empfänger mit Komma", felder: { email: "a,opfer@x.de" } },
  { fall: "fremder Empfänger in spitzen Klammern", felder: { email: "1<opfer@x.de>" } },
  { fall: "gültige Adresse, dahinter ein zweiter Empfänger mit Komma", felder: { email: "erika@kunde.example,opfer@x.de" } },
  { fall: "gültige Adresse, dahinter ein fremder Empfänger in spitzen Klammern", felder: { email: "erika@kunde.example<opfer@x.de>" } },
]) {
  test(`Ein Widerruf ist ungültig: ${fall}`, () => {
    assert.equal(ERKLAERUNG.safeParse({ ...ERIKA, ...felder }).success, false);
  });
}

test("Eine überlange E-Mail-Adresse wird sofort abgelehnt, damit eine einzige Anfrage nicht den Server und alle laufenden Gespräche anhält", () => {
  const pruefe = () => ERKLAERUNG.safeParse({ ...ERIKA, email: `x@${".".repeat(90_000)}@` }).success;
  const pruefeMitAbbruch = () => assert.equal(runInNewContext("pruefe()", { pruefe }, { timeout: 1000 }), false);
  assert.doesNotThrow(pruefeMitAbbruch, "erwartet: ungültig nach wenigen Millisekunden, spätestens nach 1000 ms");
});

for (const { fall, sprache } of [
  { fall: "die Hermes nicht spricht", sprache: "fr" },
  { fall: "die fehlt", sprache: undefined },
]) {
  test(`Ein Widerruf mit einer Sprache, ${fall}, gilt und wird deutsch beantwortet`, () => {
    assert.equal(ERKLAERUNG.parse({ ...ERIKA, sprache }).sprache, "de");
  });
}

for (const { fall, umbruch } of [
  { fall: "einfacher Umbruch", umbruch: "\n" },
  { fall: "mehrere Umbrüche hintereinander", umbruch: "\r\n\r\n" },
  { fall: "Unicode-Umbruch", umbruch: "\u2028" },
  { fall: "Steuerzeichen", umbruch: "\u0085" },
]) {
  test(`Name und Vertrag bleiben einzeilig, damit niemand unserer Mail eigene Zeilen hinzufügt: ${fall} wird ein Leerzeichen`, () => {
    const { name, vertrag } = ERKLAERUNG.parse({ ...ERIKA, name: `Erika${umbruch}Beispiel`, vertrag: `Hermes${umbruch}Starter` });
    assert.deepEqual({ name, vertrag }, { name: "Erika Beispiel", vertrag: "Hermes Starter" });
  });
}

for (const { herkunft, antwort, kundenangaben } of [
  { herkunft: "https://sundartha.com", antwort: true, kundenangaben: true },
  { herkunft: "https://www.sundartha.com", antwort: true, kundenangaben: true },
  { herkunft: "https://hermes-web-staging.onrender.com", antwort: true, kundenangaben: false },
  { herkunft: "https://fremd.example", antwort: false, kundenangaben: false },
  { herkunft: "https://fremd-sundartha.com", antwort: false, kundenangaben: false },
  { herkunft: "http://sundartha.com", antwort: false, kundenangaben: false },
  { herkunft: undefined, antwort: false, kundenangaben: false },
]) {
  test(`Eine Seite unter ${herkunft ?? "keiner genannten Adresse"} darf die Antwort auf einen Widerruf ${antwort ? "" : "nicht "}lesen`, () => {
    assert.equal(darfAntwortLesen(herkunft), antwort);
  });

  test(`Eine Seite unter ${herkunft ?? "keiner genannten Adresse"} darf Name und Adresse des angemeldeten Kunden ${kundenangaben ? "" : "nicht "}lesen`, () => {
    assert.equal(darfKundenangabenLesen(herkunft), kundenangaben);
  });
}

for (const { tarif, vertrag } of [
  { tarif: "starter", vertrag: "Hermes Starter" },
  { tarif: "business", vertrag: "Hermes Pro" },
  { tarif: "gibt-es-nicht", vertrag: "Hermes" },
  { tarif: null, vertrag: "Hermes" },
]) {
  test(`Zum Tarif ${tarif ?? "eines Kunden ohne Abo"} steht im Widerrufsformular der Vertrag „${vertrag}“`, () => {
    assert.equal(vertragsName(tarif), vertrag);
  });
}

const UUID = "11111111-2222-4333-8444-555555555555";

test("Zum Rückgängigmachen genügt der Schlüssel aus der Mail", () => {
  assert.deepEqual(RUECKNAHME.parse({ schluessel: `17.${UUID}` }), { schluessel: `17.${UUID}` });
});

for (const { fall, koerper } of [
  { fall: "Schlüssel fehlt", koerper: {} },
  { fall: "Schlüssel leer", koerper: { schluessel: "" } },
  { fall: "Schlüssel doppelt", koerper: { schluessel: [`17.${UUID}`, `17.${UUID}`] } },
]) {
  test(`Eine Anfrage zum Rückgängigmachen ist ungültig: ${fall}`, () => {
    assert.equal(RUECKNAHME.safeParse(koerper).success, false);
  });
}

for (const { fall, nummer } of [
  { fall: "kurze Nummer", nummer: "17" },
  { fall: "Nummer mit 18 Stellen, der längsten erlaubten", nummer: "999999999999999999" },
]) {
  test(`Ein Schlüssel zum Rückgängigmachen besteht aus der Nummer des Widerrufs und seiner UUID: ${fall}`, () => {
    assert.deepEqual(zerlegeSchluessel(`${nummer}.${UUID}`), { id: nummer, uuid: UUID });
  });
}

for (const { fall, schluessel } of [
  { fall: "nur die UUID", schluessel: UUID },
  { fall: "beliebiger Text", schluessel: "' OR 1=1 --" },
  { fall: "null statt UUID", schluessel: "17.null" },
  { fall: "Nummer mit 19 Stellen, zu groß für die Datenbank", schluessel: `9999999999999999999.${UUID}` },
  { fall: "ein Zeichen davor", schluessel: `x17.${UUID}` },
  { fall: "ein Zeichen danach", schluessel: `17.${UUID}x` },
]) {
  test(`Kein Schlüssel zum Rückgängigmachen: ${fall}`, () => {
    assert.equal(zerlegeSchluessel(schluessel), null);
  });
}
