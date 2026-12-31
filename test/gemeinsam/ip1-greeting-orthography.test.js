import { test } from "node:test";
import assert from "node:assert/strict";
import {
  gespeicherteBegruessungFuer,
  greetingForLanguage,
  greetingTemplatesFor,
  greetingWithCurrentOrthography,
  ALL_GREETING_TEMPLATES,
  INBOUND_NOTICES,
  hasInboundNotice,
  withInboundNotice,
} from "../../src/i18n/eingang.ts";
import { SPOKEN_TRANSLITERATION_STEMS } from ".././umlaut-stems-helper.js";

const alteFassung = (vorlage) => vorlage.replaceAll("für", "fuer");

test("IP1-G1: die drei deutschen Begruessungen schreiben Umlaute aus, statt sie mit ae, oe oder ue zu umschreiben", () => {
  const vorlagen = greetingTemplatesFor("de");
  assert.equal(vorlagen.length, 3, "Zahl der waehlbaren deutschen Begruessungen");
  for (const vorlage of vorlagen) {
    assert.equal(vorlage.match(SPOKEN_TRANSLITERATION_STEMS), null, `umschriebener Umlaut in: ${vorlage}`);
    assert.match(vorlage, /[äöü]/u, `kein Umlaut in: ${vorlage}`);
  }
});

test("IP1-G1: jede der neun Begruessungen nennt dem Anrufer den Pflichtsatz seiner Sprache", () => {
  assert.equal(ALL_GREETING_TEMPLATES.length, 9, "Zahl der Begruessungen aller Sprachen");
  for (const vorlage of ALL_GREETING_TEMPLATES) assert.ok(hasInboundNotice(vorlage), `Pflichtsatz fehlt in: ${vorlage}`);
});

test("IP1-M2: Abgrenzung - frei gesetzter Text, null und undefined bleiben unveraendert", () => {
  const freitext = "Mein eigener Text mit KI- und Transkriptionshinweis";
  assert.equal(greetingWithCurrentOrthography(freitext), freitext);
  assert.equal(greetingForLanguage(freitext, "de"), freitext);
  assert.equal(greetingWithCurrentOrthography(null), null);
  assert.equal(greetingWithCurrentOrthography(undefined), undefined);
  assert.equal(greetingWithCurrentOrthography("toString"), "toString");
  assert.equal(greetingWithCurrentOrthography("constructor"), "constructor");
});

test("IP1-M4: alte DE-Fassung auf einem EN-Tenant faellt auf die EN-Standardvorlage (Reihenfolge)", () => {
  assert.equal(
    greetingForLanguage(alteFassung(greetingTemplatesFor("de")[0]), "en"),
    greetingTemplatesFor("en")[0],
  );
});

const GESPEICHERTE_ROHFASSUNGEN = [
  "Hallo, hier ist der KI-Assistent von {owner}. {owner} kann gerade nicht ans Telefon. Ich kann eine Nachricht fuer {owner} aufnehmen. Wie kann ich helfen?",
  "Guten Tag, Sie sprechen mit dem KI-Assistenten von {owner}. Ich nehme Ihre Nachricht fuer {owner} auf. Wie kann ich helfen?",
].map((roh) => withInboundNotice(roh, INBOUND_NOTICES.de));

test("IP1-M5: jede historische Rohfassung wird auf denselben Satz in heutiger Schreibweise gehoben", () => {
  for (const gespeichert of GESPEICHERTE_ROHFASSUNGEN) {
    const gehoben = greetingWithCurrentOrthography(gespeichert);
    assert.notEqual(gehoben, gespeichert, "alte Schreibweise nicht gehoben");
    assert.ok(greetingTemplatesFor("de").includes(gehoben), "Ziel ist keine waehlbare DE-Vorlage");
    assert.equal(alteFassung(gehoben), gespeichert, "Ziel ist ein anderer Satz");
  }
});

test("IP1-M6: ohne Text als gespeicherte Begruessung nennt der Fehler die Operation", () => {
  for (const storedGreeting of [null, undefined, 42]) {
    assert.throws(
      () => gespeicherteBegruessungFuer({ storedGreeting, language: "de", ownerName: "Jonas Beispiel" }),
      (err) => err instanceof TypeError && err.message.includes("gespeicherteBegruessungFuer"),
      String(storedGreeting),
    );
  }
});

test("IP1-M6: die Begruessung nennt den Besitzer beim Namen, kein Platzhalter bleibt stehen", () => {
  const text = gespeicherteBegruessungFuer({ storedGreeting: greetingTemplatesFor("de")[0], language: "de", ownerName: "Jonas Beispiel" });
  assert.ok(text.includes("Jonas Beispiel"), text);
  assert.ok(!text.includes("{owner}"), text);
});
