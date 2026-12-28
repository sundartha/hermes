import assert from "node:assert/strict";
import { test } from "node:test";

import { BEREIT_KOERPER, CHECKOUT_KOERPER, KAEUFER_EMAIL, kassenLage, zustimmungHindernis } from "../../src/kundenkonto/kauf-entscheidung.ts";

for (const plan of ["starter", "business"]) {
  test(`Kasse öffnen: ${plan} ist ein Tarif, den Hermes verkauft`, () => {
    assert.deepEqual(CHECKOUT_KOERPER.parse({ plan, sprache: "de" }), { plan, sprache: "de" });
  });
}

for (const { fall, plan } of [
  { fall: "ohne Tarif", plan: undefined },
  { fall: "ein unbekannter Tarif", plan: "gold" },
  { fall: "eine Zahl", plan: 7 },
  { fall: "eine Liste", plan: ["starter"] },
  { fall: "ein Objekt", plan: { slug: "starter" } },
]) {
  test(`Kasse öffnen, ${fall}: es ist kein Tarif gewählt, die Sprache der Seite gilt weiter`, () => {
    assert.deepEqual(CHECKOUT_KOERPER.parse({ plan, sprache: "de" }), { plan: null, sprache: "de" });
  });
}

test("Knopf: aus der Anfrage gelten nur Kasse, E-Mail, Sprache und die Fassung der Zustimmung", () => {
  const koerper = { kasse: "cs_1", email: "neu@kunde.de", sprache: "en", zustimmung: { fassung: "f1", text: "eigener Wortlaut" }, customer: "cus_fremd" };
  assert.deepEqual(BEREIT_KOERPER.parse(koerper), { kasse: "cs_1", email: "neu@kunde.de", sprache: "en", zustimmung: { fassung: "f1" } });
});

for (const { fall, zustimmung } of [
  { fall: "fehlt", zustimmung: undefined },
  { fall: "ist leer", zustimmung: null },
  { fall: "ist nur ein Ja", zustimmung: true },
  { fall: "nennt keine Fassung", zustimmung: {} },
  { fall: "nennt eine Zahl als Fassung", zustimmung: { fassung: 7 } },
]) {
  test(`Knopf, die Zustimmung ${fall}: der Kunde hat nicht zugestimmt, die übrigen Angaben gelten weiter`, () => {
    assert.deepEqual(BEREIT_KOERPER.parse({ kasse: "cs_1", zustimmung }), { kasse: "cs_1", zustimmung: null });
  });
}

test("Kasse öffnen, die Anfrage hat keinen Inhalt: es ist kein Tarif gewählt, statt dass Hermes scheitert", () => {
  assert.equal(CHECKOUT_KOERPER.parse(undefined).plan ?? null, null);
});

test("Knopf, die Anfrage hat keinen Inhalt: der Kunde hat nicht zugestimmt, statt dass Hermes scheitert", () => {
  assert.equal(BEREIT_KOERPER.parse(undefined).zustimmung ?? null, null);
});

for (const { fall, eingetippt, email } of [
  { fall: "schon in einheitlicher Schreibweise", eingetippt: "max.muster@kunde.de", email: "max.muster@kunde.de" },
  { fall: "mit Großbuchstaben und Leerzeichen am Rand", eingetippt: "  Max.Muster@Kunde.DE ", email: "max.muster@kunde.de" },
  { fall: "mit Zusatz hinter einem Plus", eingetippt: "Max+Hermes@Kunde.de", email: "max+hermes@kunde.de" },
]) {
  test(`E-Mail des Käufers, ${fall}: gilt als ${email}`, () => {
    assert.equal(KAEUFER_EMAIL.parse(eingetippt), email);
  });
}

for (const { fall, eingetippt } of [
  { fall: "keine", eingetippt: undefined },
  { fall: "leer", eingetippt: "" },
  { fall: "nur Leerzeichen", eingetippt: "   " },
  { fall: "ein Text ohne @", eingetippt: "max.kunde.de" },
  { fall: "nichts vor dem @", eingetippt: "@kunde.de" },
  { fall: "eine Zahl", eingetippt: 42 },
  { fall: "eine Liste mit einer gültigen Adresse", eingetippt: ["max.muster@kunde.de"] },
]) {
  test(`E-Mail des Käufers, ${fall}: ist ungültig`, () => {
    assert.equal(KAEUFER_EMAIL.safeParse(eingetippt).success, false);
  });
}

const AKTUELL = Object.freeze({ text: "Ich verlange den sofortigen Beginn.", fassung: "f2" });

for (const { fall, zustimmung, hindernis } of [
  { fall: "Keine Zustimmung: 400 consent_required", zustimmung: null, hindernis: { status: 400, koerper: { error: "consent_required" } } },
  { fall: "Zustimmung zu einer anderen Fassung: 409 consent_outdated mit dem aktuellen Wortlaut", zustimmung: { fassung: "f1" }, hindernis: { status: 409, koerper: { error: "consent_outdated", zustimmung: AKTUELL } } },
  { fall: "Zustimmung zur gezeigten Fassung: nichts steht dem Kauf im Weg", zustimmung: { fassung: "f2" }, hindernis: null },
]) {
  test(fall, () => {
    assert.deepEqual(zustimmungHindernis(zustimmung, AKTUELL), hindernis);
  });
}

const KUNDE = Object.freeze({ tenant: "t_kunde", gezeigt: "cs_1" });
const GAST = Object.freeze({ tenant: undefined, gezeigt: "cs_1" });
const kasseDesKunden = (status) => ({ sessionId: "cs_1", status, customerId: "cus_1", metadata: { tenant_ref: "t_kunde" } });
const kasseDesGasts = (status) => ({ sessionId: "cs_1", status, customerId: null, metadata: { kauf_ohne_konto: "1" } });

for (const { fall, kasse, aufruf, lage } of [
  { fall: "Kunde, seine offene Kasse ist die gezeigte", kasse: kasseDesKunden("open"), aufruf: KUNDE, lage: "nutzbar" },
  { fall: "Kunde, seine Kasse ist bezahlt, auch wenn die Seite eine andere zeigt", kasse: kasseDesKunden("complete"), aufruf: { ...KUNDE, gezeigt: "cs_2" }, lage: "nutzbar" },
  { fall: "Gast, seine offene Kasse ist die gezeigte", kasse: kasseDesGasts("open"), aufruf: GAST, lage: "nutzbar" },
  { fall: "Der Browser hat keine Kasse", kasse: null, aufruf: KUNDE, lage: "abgelaufen" },
  { fall: "Kunde, seine Kasse ist abgelaufen", kasse: kasseDesKunden("expired"), aufruf: KUNDE, lage: "abgelaufen" },
  { fall: "Kunde, die Seite zeigt eine andere als die offene Kasse", kasse: kasseDesKunden("open"), aufruf: { ...KUNDE, gezeigt: "cs_2" }, lage: "abgelaufen" },
  { fall: "Kunde, die Seite nennt keine Kasse", kasse: kasseDesKunden("open"), aufruf: { ...KUNDE, gezeigt: undefined }, lage: "abgelaufen" },
  { fall: "Kunde, die Kasse stammt aus einem Kauf ohne Anmeldung", kasse: kasseDesGasts("open"), aufruf: KUNDE, lage: "abgelaufen" },
  { fall: "Gast, die Kasse gehört einem angemeldeten Kunden", kasse: kasseDesKunden("open"), aufruf: GAST, lage: "abgelaufen" },
]) {
  test(`${fall}: die Kasse ist ${lage}`, () => {
    assert.equal(kassenLage(kasse, aufruf), lage);
  });
}
