import { test } from "node:test";
import assert from "node:assert/strict";

import { laeuftEinAbo } from "../../src/billing/kundenzustand.ts";

const STARTER_PREIS = "price_starter_zuordnung";
const BUSINESS_PREIS = "price_business_zuordnung";
const ALTER_BUSINESS_PREIS = "price_business_alt_zuordnung";
const FREMDER_PREIS = "price_fremd_zuordnung";
const TARIF_ZU_PREIS = new Map([
  [STARTER_PREIS, "starter"],
  [BUSINESS_PREIS, "business"],
  [ALTER_BUSINESS_PREIS, "business"],
]);
const WEISS_NICHT = "weiss_nicht";
const ZWEI_LAUFENDE = "zwei_laufende";

async function kundenzustandAus(abos, optionen) {
  let modul = null;
  try {
    modul = await import("../../src/billing/kundenzustand.ts");
  } catch (fehler) {
    if (fehler?.code !== "ERR_MODULE_NOT_FOUND") throw fehler;
  }
  assert.equal(typeof modul?.kundenzustandAus, "function", "src/billing/kundenzustand.ts führt kundenzustandAus aus");
  return modul.kundenzustandAus(abos, optionen);
}

function abo(id, status, preis = STARTER_PREIS) {
  return {
    id,
    object: "subscription",
    customer: "cus_zuordnung",
    status,
    cancel_at_period_end: false,
    cancel_at: null,
    items: { object: "list", data: [{ id: `si_${id}`, price: { id: preis } }] },
  };
}

const ZUORDNUNG = [
  { fall: "genau ein Abo active", abos: [abo("sub_1", "active")], ergebnis: "aktiv" },
  { fall: "genau ein Abo trialing", abos: [abo("sub_1", "trialing")], ergebnis: "aktiv" },
  { fall: "genau ein Abo past_due", abos: [abo("sub_1", "past_due")], ergebnis: "zahlung_offen" },
  { fall: "genau ein Abo unpaid", abos: [abo("sub_1", "unpaid")], ergebnis: "zahlung_offen" },
  { fall: "genau ein Abo incomplete", abos: [abo("sub_1", "incomplete")], ergebnis: "zahlung_offen" },
  { fall: "genau ein Abo paused", abos: [abo("sub_1", "paused")], ergebnis: "zahlung_offen" },
  { fall: "genau ein Abo canceled", abos: [abo("sub_1", "canceled")], ergebnis: "beendet" },
  { fall: "genau ein Abo incomplete_expired", abos: [abo("sub_1", "incomplete_expired")], ergebnis: "beendet" },
  { fall: "Business-Preis active", abos: [abo("sub_1", "active", BUSINESS_PREIS)], ergebnis: "aktiv" },
  { fall: "leere Liste", abos: [], ergebnis: WEISS_NICHT },
  { fall: "unbekannter Status", abos: [abo("sub_1", "bogus")], ergebnis: WEISS_NICHT },
  { fall: "Preis gehört zu keinem Tarif", abos: [abo("sub_1", "active", FREMDER_PREIS)], ergebnis: WEISS_NICHT },
  { fall: "zwei laufende Abos active und past_due", abos: [abo("sub_1", "active"), abo("sub_2", "past_due")], ergebnis: ZWEI_LAUFENDE },
];

test("Kriterium 1: jeder Stripe-Status eines einzelnen Abos ergibt genau einen Kundenzustand, Zweifel ergibt weiß nicht", async () => {
  for (const { fall, abos, ergebnis } of ZUORDNUNG) {
    const zustand = await kundenzustandAus(abos, { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.equal(zustand.ergebnis, ergebnis, `${fall}: ergibt ${ergebnis}`);
  }
});

for (const [fall, preis] of [["neuen", BUSINESS_PREIS], ["alten", ALTER_BUSINESS_PREIS]]) {
  test(`Pro hat zwei Preise, das Abo läuft auf dem ${fall}: es ist ein aktives Pro-Abo`, async () => {
    const { ergebnis, planSlug } = await kundenzustandAus([abo("sub_1", "active", preis)], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.deepEqual({ ergebnis, planSlug }, { ergebnis: "aktiv", planSlug: "business" });
  });
}

test("Kriterium 1: altes Abo canceled und neues Abo active ergibt aktiv mit der Kennung des neuen Abos", async () => {
  for (const kennungInKopie of [null, "sub_alt", "sub_neu"]) {
    const zustand = await kundenzustandAus([abo("sub_alt", "canceled"), abo("sub_neu", "active")], {
      tarifZuPreis: TARIF_ZU_PREIS,
      kennungInKopie,
    });
    assert.equal(zustand.ergebnis, "aktiv", `Kopie ${kennungInKopie}: das laufende Abo gilt`);
    assert.equal(zustand.aboKennung, "sub_neu", `Kopie ${kennungInKopie}: Kennung des neuen Abos`);
  }
});

test("beendet nur für genau das Abo aus der Kopie: ein anderes beendetes Abo ergibt weiß nicht", async () => {
  const optionen = (kennungInKopie) => ({ tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie });
  const eigenes = await kundenzustandAus([abo("sub_alt", "canceled")], optionen("sub_alt"));
  assert.equal(eigenes.ergebnis, "beendet");
  assert.equal(eigenes.aboKennung, "sub_alt");

  const ohneKennung = await kundenzustandAus([abo("sub_alt", "canceled")], optionen(null));
  assert.equal(ohneKennung.ergebnis, "beendet", "Kopie ohne Abo-Kennung: das beendete Abo gilt");
  assert.equal(ohneKennung.aboKennung, "sub_alt");

  const fremdes = await kundenzustandAus([abo("sub_alt", "canceled")], optionen("sub_neu"));
  assert.equal(fremdes.ergebnis, WEISS_NICHT, "Kopie nennt ein Abo, das Stripe nicht als beendet liefert");
});

test("ein lesbares Abo active neben einem unlesbaren Abo ergibt weiß nicht, in beiden Reihenfolgen", async () => {
  const lesbar = abo("sub_1", "active");
  const unlesbar = abo("", "active");
  for (const abos of [[lesbar, unlesbar], [unlesbar, lesbar]]) {
    const zustand = await kundenzustandAus(abos, { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.equal(zustand.ergebnis, WEISS_NICHT, `Reihenfolge ${abos.map((eintrag) => eintrag.id || "leer").join(", ")}: unlesbares Abo ergibt weiß nicht, nicht aktiv`);
  }
});

const PREIS_DES_ABOS = [
  { fall: "fester Betrag", preis: { unit_amount: 777 }, preisCents: 777 },
  { fall: "Betrag ist null", preis: { unit_amount: null }, preisCents: null },
  { fall: "Betrag fehlt", preis: {}, preisCents: null },
];

for (const { fall, preis, preisCents } of PREIS_DES_ABOS) {
  test(`Preis des Abos, ${fall}: das Abo bleibt aktives Pro, der Preis ist ${preisCents ?? "unbekannt"}`, async () => {
    const pro = abo("sub_1", "active", BUSINESS_PREIS);
    const [posten] = pro.items.data;
    Object.assign(posten.price, preis);
    const zustand = await kundenzustandAus([pro], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.deepEqual(
      { ergebnis: zustand.ergebnis, planSlug: zustand.planSlug, preisCents: zustand.preisCents },
      { ergebnis: "aktiv", planSlug: "business", preisCents },
    );
  });
}

const VERTRAGSSCHLUSS = [
  { fall: "start_date und created", felder: { start_date: 1_798_150_000, created: 1_798_160_000 }, abgeschlossenAm: 1_798_150_000 },
  { fall: "nur created", felder: { created: 1_798_160_000 }, abgeschlossenAm: 1_798_160_000 },
  { fall: "weder start_date noch created", felder: {}, abgeschlossenAm: null },
];

test("Vertragsschluss: der Zeitpunkt kommt aus start_date, sonst aus created, sonst ist er unbekannt", async () => {
  for (const { fall, felder, abgeschlossenAm } of VERTRAGSSCHLUSS) {
    const zustand = await kundenzustandAus([{ ...abo("sub_1", "active"), ...felder }], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.equal(zustand.abgeschlossenAm, abgeschlossenAm, `${fall}: abgeschlossenAm ist ${abgeschlossenAm}`);
  }
});

const ENDE = [
  { fall: "nur ended_at", felder: { ended_at: 1_801_000_000 }, beendetAm: 1_801_000_000 },
  { fall: "nur canceled_at", felder: { canceled_at: 1_800_900_000 }, beendetAm: 1_800_900_000 },
  { fall: "ended_at und canceled_at", felder: { ended_at: 1_801_000_000, canceled_at: 1_800_900_000 }, beendetAm: 1_801_000_000 },
  { fall: "weder ended_at noch canceled_at", felder: {}, beendetAm: null },
];

test("Abo-Ende: der Zeitpunkt des Endes kommt aus ended_at, sonst aus canceled_at, sonst ist er unbekannt", async () => {
  for (const { fall, felder, beendetAm } of ENDE) {
    const zustand = await kundenzustandAus([{ ...abo("sub_1", "canceled"), ...felder }], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: "sub_1" });
    assert.equal(zustand.ergebnis, "beendet", `${fall}: Testaufbau, das Abo ist beendet`);
    assert.equal(zustand.beendetAm, beendetAm, `${fall}: beendetAm ist ${beendetAm}`);
  }
});

const RECHNUNG = [
  { fall: "latest_invoice als Kennung", felder: { latest_invoice: "in_1" }, rechnungKennung: "in_1" },
  { fall: "latest_invoice als Objekt mit id", felder: { latest_invoice: { id: "in_2", total: 999 } }, rechnungKennung: "in_2" },
  { fall: "latest_invoice als Objekt ohne id", felder: { latest_invoice: { total: 0 } }, rechnungKennung: null },
  { fall: "latest_invoice null", felder: { latest_invoice: null }, rechnungKennung: null },
  { fall: "ohne latest_invoice", felder: {}, rechnungKennung: null },
];

test("Zahlungsproblem: die Kennung der letzten Rechnung kommt aus latest_invoice, als Text oder als Objekt mit id, sonst ist sie unbekannt", async () => {
  for (const { fall, felder, rechnungKennung } of RECHNUNG) {
    const zustand = await kundenzustandAus([{ ...abo("sub_1", "past_due"), ...felder }], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: "sub_1" });
    assert.equal(zustand.ergebnis, "zahlung_offen", `${fall}: Testaufbau, die Zahlung ist offen`);
    assert.equal(zustand.rechnungKennung, rechnungKennung, `${fall}: rechnungKennung ist ${rechnungKennung}`);
  }
});

for (const { fall, discounts } of [
  { fall: "gar nicht", discounts: null },
  { fall: "nur als Kennung", discounts: ["di_gutschein"] },
  { fall: "ohne Ende", discounts: [{ id: "di_gutschein" }] },
]) {
  test(`Stripe nennt die Rabatte eines Abos ${fall}: das bezahlte Abo gilt trotzdem als aktiv`, async () => {
    const zustand = await kundenzustandAus([{ ...abo("sub_1", "active"), discounts }], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.equal(zustand.ergebnis, "aktiv");
  });
}

const KUENDIGUNG_ZUM = 1_768_000_000;
const PERIODENENDE = 1_769_904_000;
const GEKUENDIGT_ZUM = [
  { fall: "nicht gekündigt", status: "active", felder: {}, endetAm: null },
  { fall: "zum Ende der Periode gekündigt (cancel_at_period_end)", status: "active", felder: { cancel_at_period_end: true }, endetAm: PERIODENENDE },
  { fall: "zu einem Zeitpunkt gekündigt (cancel_at)", status: "active", felder: { cancel_at: KUENDIGUNG_ZUM }, endetAm: KUENDIGUNG_ZUM },
  { fall: "beides genannt, der Zeitpunkt gilt", status: "active", felder: { cancel_at_period_end: true, cancel_at: KUENDIGUNG_ZUM }, endetAm: KUENDIGUNG_ZUM },
  { fall: "schon beendet, nichts steht mehr bevor", status: "canceled", felder: { cancel_at_period_end: true, cancel_at: KUENDIGUNG_ZUM }, endetAm: null },
];

for (const { fall, status, felder, endetAm } of GEKUENDIGT_ZUM) {
  test(`Wann ein Abo endet, ${fall}: ${endetAm ?? "kein Endedatum"}`, async () => {
    const stripeAbo = { ...abo("sub_1", status), ...felder };
    Object.assign(stripeAbo.items.data[0], { current_period_start: 1_767_225_600, current_period_end: PERIODENENDE });
    const zustand = await kundenzustandAus([stripeAbo], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: "sub_1" });
    assert.equal(zustand.endetAm, endetAm);
  });
}

const stripeKunde = (address) => ({ id: "cus_zuordnung", object: "customer", address });
const RECHNUNGSLAND = [
  { fall: "CA", customer: stripeKunde({ country: "CA", postal_code: "M5V 2T6" }), rechnungsland: "CA" },
  { fall: "klein geschrieben (fr)", customer: stripeKunde({ country: "fr" }), rechnungsland: "FR" },
  { fall: "ohne Rechnungsadresse", customer: stripeKunde(null), rechnungsland: null },
  { fall: "Adresse ohne Land", customer: stripeKunde({ line1: "Hauptstraße 1", city: "Berlin", country: null }), rechnungsland: null },
  { fall: "ausgeschrieben (Canada)", customer: stripeKunde({ country: "Canada" }), rechnungsland: null },
  { fall: "Stripe nennt nur die Kennung des Kunden", customer: "cus_zuordnung", rechnungsland: null },
];

for (const { fall, customer, rechnungsland } of RECHNUNGSLAND) {
  test(`Rechnungsland eines Abos, ${fall}: ${rechnungsland ?? "keines"}, das Abo bleibt aktiv`, async () => {
    const zustand = await kundenzustandAus([{ ...abo("sub_1", "active"), customer }], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.deepEqual({ ergebnis: zustand.ergebnis, rechnungsland: zustand.rechnungsland }, { ergebnis: "aktiv", rechnungsland });
  });
}

const SPRACHE_DES_ABOS = [
  { fall: "Sprache de", felder: { metadata: { sprache: "de" } }, sprache: "de" },
  { fall: "Sprache en", felder: { metadata: { sprache: "en" } }, sprache: "en" },
  { fall: "Sprache en, Textfassung -de", felder: { metadata: { sprache: "en", widerruf_beginn_text: "widerruf-beginn-v1-de" } }, sprache: "en" },
  { fall: "Sprache de, Textfassung -en", felder: { metadata: { sprache: "de", widerruf_beginn_text: "widerruf-beginn-v1-en" } }, sprache: "de" },
  { fall: "altes Abo ohne Sprache, Textfassung -de", felder: { metadata: { widerruf_beginn_text: "widerruf-beginn-v1-de" } }, sprache: "de" },
  { fall: "ohne Sprache, Textfassung -en", felder: { metadata: { widerruf_beginn_text: "widerruf-beginn-v1-en" } }, sprache: "en" },
  { fall: "ohne Sprache, Textfassung ohne Sprachendung", felder: { metadata: { widerruf_beginn_text: "widerruf-beginn-v1" } }, sprache: "en" },
  { fall: "ohne Sprache und ohne Textfassung", felder: { metadata: {} }, sprache: "en" },
  { fall: "Sprache fr, Textfassung -de", felder: { metadata: { sprache: "fr", widerruf_beginn_text: "widerruf-beginn-v1-de" } }, sprache: "de" },
  { fall: "leere Sprache, Textfassung -de", felder: { metadata: { sprache: "", widerruf_beginn_text: "widerruf-beginn-v1-de" } }, sprache: "de" },
  { fall: "Sprache als Zahl, Textfassung -de", felder: { metadata: { sprache: 1, widerruf_beginn_text: "widerruf-beginn-v1-de" } }, sprache: "de" },
  { fall: "Sprache als Wahrheitswert, Textfassung -de", felder: { metadata: { sprache: true, widerruf_beginn_text: "widerruf-beginn-v1-de" } }, sprache: "de" },
  { fall: "Sprache fr, ohne Textfassung", felder: { metadata: { sprache: "fr" } }, sprache: "en" },
  { fall: "leere Sprache, ohne Textfassung", felder: { metadata: { sprache: "" } }, sprache: "en" },
  { fall: "Sprache als Zahl, ohne Textfassung", felder: { metadata: { sprache: 1 } }, sprache: "en" },
  { fall: "Sprache in Großbuchstaben DE", felder: { metadata: { sprache: "DE" } }, sprache: "en" },
  { fall: "ohne metadata", felder: {}, sprache: "en" },
  { fall: "metadata null", felder: { metadata: null }, sprache: "en" },
  { fall: "Textfassung als Zahl", felder: { metadata: { widerruf_beginn_text: 1 } }, sprache: "en" },
];

for (const { fall, felder, sprache } of SPRACHE_DES_ABOS) {
  test(`In welcher Sprache der Kunde Mails zu seinem Abo bekommt, ${fall}: ${sprache}, das Abo bleibt aktiv`, async () => {
    const zustand = await kundenzustandAus([{ ...abo("sub_1", "active"), ...felder }], { tarifZuPreis: TARIF_ZU_PREIS, kennungInKopie: null });
    assert.deepEqual({ ergebnis: zustand.ergebnis, sprache: zustand.sprache }, { ergebnis: "aktiv", sprache });
  });
}

for (const { fall, abos, laeuft } of [
  { fall: "ein bezahltes Abo", abos: [abo("sub_1", "active")], laeuft: true },
  { fall: "ein Abo mit offener Zahlung", abos: [abo("sub_1", "past_due")], laeuft: true },
  { fall: "ein Abo, dessen erste Zahlung noch aussteht", abos: [abo("sub_1", "incomplete")], laeuft: true },
  { fall: "ein Abo zu einem Preis, den Hermes nicht kennt", abos: [abo("sub_1", "active", FREMDER_PREIS)], laeuft: true },
  { fall: "ein Abo mit einem Status, den Hermes nicht kennt", abos: [abo("sub_1", "bogus")], laeuft: true },
  { fall: "ein beendetes und ein laufendes Abo", abos: [abo("sub_1", "canceled"), abo("sub_2", "active")], laeuft: true },
  { fall: "ein beendetes und ein nie bezahltes Abo", abos: [abo("sub_1", "canceled"), abo("sub_2", "incomplete_expired")], laeuft: false },
  { fall: "kein Abo", abos: [], laeuft: false },
]) {
  test(`Verhindert ${fall} bei Stripe einen weiteren Kauf? ${laeuft ? "Ja" : "Nein"}`, () => {
    assert.equal(laeuftEinAbo(abos), laeuft);
  });
}
