import assert from "node:assert/strict";
import { test } from "node:test";

import { EINRICHTUNG_RUFNUMMER, isKnownPlanSlug, PLAN_CATALOG } from "../../src/begriffe/plans.ts";
import { periodStartFromEnd, resolvePeriodStartIso } from "../../src/begriffe/period.ts";
import { kontingentAus } from "../helpers/freie-minuten.js";

async function abrechnung() {
  const modul = await import("../../src/billing/eingang.ts").catch(() => ({}));
  return modul;
}

async function rechenfunktion(name) {
  const modul = await abrechnung();
  assert.equal(
    typeof modul[name],
    "function",
    `src/billing/eingang.ts reicht die Rechenfunktion ${name} weiter`,
  );
  return modul[name];
}

const STARTER_CENT = 999;
const PLUS_CENT = 1999;
const PRO_CENT = 3699;
const STARTER_MINUTEN = 30;
const STARTER_MINUTEN_NEU = 25;
const PLUS_MINUTEN = 60;
const PRO_MINUTEN = 120;
const EINRICHTUNG_CENT = 200;
const TARIFE = kontingentAus({ MINUTEN_STARTER: "30", MINUTEN_PLUS: "60", MINUTEN_PRO: "120" });
const JETZT_MS = Date.parse("2026-07-01T12:10:00.000Z");
const ABGEHOBEN_VOR_90_SEKUNDEN = "2026-07-01T12:08:30.000Z";
const ABGEHOBEN_VOR_61_SEKUNDEN = "2026-07-01T12:08:59.000Z";
const ABGEHOBEN_VOR_59_SEKUNDEN = "2026-07-01T12:09:01.000Z";
const MS_JE_SEKUNDE = 1000;
const ZEITRAUM_ENDE_SEKUNDEN = Date.parse("2026-07-15T00:00:00.000Z") / MS_JE_SEKUNDE;
const ZEITRAUM_BEGINN_SEKUNDEN = Date.parse("2026-06-15T00:00:00.000Z") / MS_JE_SEKUNDE;
const ENDE_31_MAERZ_SEKUNDEN = Date.parse("2026-03-31T00:00:00.000Z") / MS_JE_SEKUNDE;

test("feste Beispiele: der Tarifkatalog nennt Starter mit 999 Cent und 25 Minuten, Plus mit 1999 Cent und 60 Minuten und Pro mit 3699 Cent und 120 Minuten", () => {
  const tarife = PLAN_CATALOG.map(
    ({ slug, amountCents, currency, cadence, includedMinutes, numberCount }) => ({
      slug,
      amountCents,
      currency,
      cadence,
      includedMinutes,
      numberCount,
    }),
  );
  assert.deepEqual(tarife, [
    {
      slug: "starter",
      amountCents: STARTER_CENT,
      currency: "eur",
      cadence: "month",
      includedMinutes: STARTER_MINUTEN_NEU,
      numberCount: 1,
    },
    {
      slug: "plus",
      amountCents: PLUS_CENT,
      currency: "eur",
      cadence: "month",
      includedMinutes: PLUS_MINUTEN,
      numberCount: 1,
    },
    {
      slug: "business",
      amountCents: PRO_CENT,
      currency: "eur",
      cadence: "month",
      includedMinutes: PRO_MINUTEN,
      numberCount: 1,
    },
  ]);
});

test("feste Beispiele: die Einrichtung einer Rufnummer kostet 200 Cent", () => {
  assert.equal(EINRICHTUNG_RUFNUMMER.amountCents, EINRICHTUNG_CENT);
});

test("feste Beispiele: nur starter, plus und business sind bekannte Tarife", () => {
  assert.deepEqual(["starter", "plus", "business", "enterprise", ""].map(isKnownPlanSlug), [
    true,
    true,
    true,
    false,
    false,
  ]);
});

const KONTINGENT_FAELLE = [
  { planSlug: "starter", erwartet: STARTER_MINUTEN },
  { planSlug: "plus", erwartet: PLUS_MINUTEN },
  { planSlug: "business", erwartet: PRO_MINUTEN },
  { planSlug: "enterprise", erwartet: undefined },
  { planSlug: null, erwartet: undefined },
];

for (const { planSlug, erwartet } of KONTINGENT_FAELLE) {
  test(`feste Beispiele: das Kontingent für Tarif ${planSlug} ist ${erwartet}`, async () => {
    const kontingentFuerTarif = await rechenfunktion("kontingentFuerTarif");
    assert.equal(kontingentFuerTarif(TARIFE, planSlug), erwartet);
  });
}

const DREI_PREISE = "neu,mittel,alt";

for (const { tarif, planSlug, minutenName, preiseName } of [
  { tarif: "Starter", planSlug: "starter", minutenName: "MINUTEN_STARTER", preiseName: "STRIPE_STARTER_PRICE_ID" },
  { tarif: "Plus", planSlug: "plus", minutenName: "MINUTEN_PLUS", preiseName: "STRIPE_PLUS_PRICE_ID" },
  { tarif: "Pro", planSlug: "business", minutenName: "MINUTEN_PRO", preiseName: "STRIPE_BUSINESS_PRICE_ID" },
]) {
  for (const { minuten, preise = DREI_PREISE, preisDesAbos, erwartet } of [
    { minuten: "20,25,30", preisDesAbos: "neu", erwartet: 20 },
    { minuten: "20,25,30", preisDesAbos: "mittel", erwartet: 25 },
    { minuten: "20,25,30", preisDesAbos: "alt", erwartet: 30 },
    { minuten: "20,25,30", preisDesAbos: null, erwartet: 30 },
    { minuten: "20,25,30", preisDesAbos: "unbekannt", erwartet: 30 },
    { minuten: "100,120", preisDesAbos: "neu", erwartet: 100 },
    { minuten: "100,120", preisDesAbos: "mittel", erwartet: 120 },
    { minuten: "100,120", preisDesAbos: "alt", erwartet: 120 },
    { minuten: "60", preisDesAbos: "neu", erwartet: 60 },
    { minuten: "60", preisDesAbos: "mittel", erwartet: 60 },
    { minuten: "60", preisDesAbos: "alt", erwartet: 60 },
    { minuten: "60", preisDesAbos: null, erwartet: 60 },
    { minuten: "25,30", preise: "neu", preisDesAbos: "neu", erwartet: 25 },
    { minuten: "25,30", preise: "neu", preisDesAbos: "unbekannt", erwartet: 30 },
    { minuten: "25, 30", preisDesAbos: "neu", erwartet: 25 },
    { minuten: "25, 30", preisDesAbos: "mittel", erwartet: 30 },
    { minuten: "0,30", preisDesAbos: "neu", erwartet: 0 },
    { minuten: "0,30", preisDesAbos: "mittel", erwartet: 30 },
    { minuten: "", preisDesAbos: "neu", erwartet: undefined },
  ]) {
    test(`Ein Abo behält die Minuten seines Preises: ${tarif} mit den Preisen ${preise} und den Minuten "${minuten}", Abo auf Preis ${preisDesAbos}, ergibt ${erwartet}`, async () => {
      const kontingentFuerTarif = await rechenfunktion("kontingentFuerTarif");
      const kontingent = kontingentAus({ [minutenName]: minuten, [preiseName]: preise });
      assert.equal(kontingentFuerTarif(kontingent, planSlug, preisDesAbos), erwartet);
    });
  }
}

const REST_FAELLE = [
  {
    name: "30 Minuten Kontingent, 10 gebucht, kein laufender Anruf",
    eingabe: { kontingent: 30, gebuchteMinuten: 10, laufende: [] },
    minuten: 20,
    sekunden: 1200,
  },
  {
    name: "30 Minuten Kontingent, 10 gebucht, ein Anruf seit 90 Sekunden",
    eingabe: {
      kontingent: 30,
      gebuchteMinuten: 10,
      laufende: [{ answeredAt: ABGEHOBEN_VOR_90_SEKUNDEN, minutenfaktor: 1 }],
    },
    minuten: 18,
    sekunden: 1110,
  },
  {
    name: "30 Minuten Kontingent, 10 gebucht, ein Anruf seit 59 Sekunden und einer noch nicht abgehoben",
    eingabe: {
      kontingent: 30,
      gebuchteMinuten: 10,
      laufende: [
        { answeredAt: ABGEHOBEN_VOR_59_SEKUNDEN, minutenfaktor: 1 },
        { answeredAt: null, minutenfaktor: 1 },
      ],
    },
    minuten: 19,
    sekunden: 1141,
  },
  {
    name: "30 Minuten Kontingent, nichts gebucht, zwei Anrufe seit 61 Sekunden mit Minutenfaktor 3 und 1",
    eingabe: {
      kontingent: 30,
      gebuchteMinuten: 0,
      laufende: [
        { answeredAt: ABGEHOBEN_VOR_61_SEKUNDEN, minutenfaktor: 3 },
        { answeredAt: ABGEHOBEN_VOR_61_SEKUNDEN, minutenfaktor: 1 },
      ],
    },
    minuten: 22,
    sekunden: 1556,
  },
  {
    name: "30 Minuten Kontingent, nichts gebucht, ein noch nicht abgehobener Anruf mit Minutenfaktor 3",
    eingabe: { kontingent: 30, gebuchteMinuten: 0, laufende: [{ answeredAt: null, minutenfaktor: 3 }] },
    minuten: 30,
    sekunden: 1800,
  },
  {
    name: "Kontingent aufgebraucht und überzogen",
    eingabe: { kontingent: 30, gebuchteMinuten: 31, laufende: [] },
    minuten: 0,
    sekunden: 0,
  },
  {
    name: "kein Kontingent",
    eingabe: { kontingent: undefined, gebuchteMinuten: 0, laufende: [] },
    minuten: 0,
    sekunden: 0,
  },
  {
    name: "Kontingent keine ganze Zahl",
    eingabe: { kontingent: 2.5, gebuchteMinuten: 0, laufende: [] },
    minuten: 0,
    sekunden: 0,
  },
];

for (const { name, eingabe, minuten, sekunden } of REST_FAELLE) {
  test(`feste Beispiele: Restminuten und Restsekunden bei ${name}: ${minuten} Minuten, ${sekunden} Sekunden`, async () => {
    const restminuten = await rechenfunktion("restminuten");
    const restsekunden = await rechenfunktion("restsekunden");
    assert.equal(restminuten({ ...eingabe, jetztMs: JETZT_MS }), minuten);
    assert.equal(restsekunden({ ...eingabe, jetztMs: JETZT_MS }), sekunden);
  });
}

const ANRUF_MINUTEN_FAELLE = [
  {
    name: "60 Sekunden",
    answeredAt: "2026-07-01T12:00:00.000Z",
    endedAt: "2026-07-01T12:01:00.000Z",
    erwartet: 1,
  },
  {
    name: "61 Sekunden",
    answeredAt: "2026-07-01T12:00:00.000Z",
    endedAt: "2026-07-01T12:01:01.000Z",
    erwartet: 2,
  },
  {
    name: "1 Sekunde",
    answeredAt: "2026-07-01T12:00:00.000Z",
    endedAt: "2026-07-01T12:00:01.000Z",
    erwartet: 1,
  },
  { name: "nie abgehoben", answeredAt: null, endedAt: "2026-07-01T12:00:01.000Z", erwartet: 0 },
  { name: "ohne Ende", answeredAt: "2026-07-01T12:00:00.000Z", endedAt: null, erwartet: 0 },
  {
    name: "unlesbare Zeit",
    answeredAt: "kaputt",
    endedAt: "2026-07-01T12:00:01.000Z",
    erwartet: 0,
  },
];

for (const { name, answeredAt, endedAt, erwartet } of ANRUF_MINUTEN_FAELLE) {
  test(`feste Beispiele: ein Anruf von ${name} zählt ${erwartet} Sprachminuten`, async () => {
    const voiceMinutesOf = await rechenfunktion("voiceMinutesOf");
    assert.equal(voiceMinutesOf({ answeredAt, endedAt, minutenfaktor: 1 }), erwartet);
  });
}

test("feste Beispiele: ein Anruf von 3:20 Minuten mit Minutenfaktor 3 verbraucht 12 Minuten, erst aufgerundet, dann malgenommen", async () => {
  const voiceMinutesOf = await rechenfunktion("voiceMinutesOf");
  const anruf = { answeredAt: "2026-07-01T12:00:00.000Z", endedAt: "2026-07-01T12:03:20.000Z", minutenfaktor: 3 };
  assert.equal(voiceMinutesOf(anruf), 12);
});

const ABGEHOBEN = "2026-07-01T12:00:00.000Z";
const GESPROCHENE_MINUTEN_FAELLE = [
  { name: "1 Sekunde", answeredAt: ABGEHOBEN, endedAt: "2026-07-01T12:00:01.000Z", erwartet: 1 },
  { name: "genau 3 Minuten", answeredAt: ABGEHOBEN, endedAt: "2026-07-01T12:03:00.000Z", erwartet: 3 },
  { name: "3 Minuten und 1 Millisekunde", answeredAt: ABGEHOBEN, endedAt: "2026-07-01T12:03:00.001Z", erwartet: 4 },
  { name: "3:20 Minuten", answeredAt: ABGEHOBEN, endedAt: "2026-07-01T12:03:20.000Z", erwartet: 4 },
  { name: "nie abgehoben", answeredAt: null, endedAt: "2026-07-01T12:03:20.000Z", erwartet: 0 },
  { name: "läuft noch", answeredAt: ABGEHOBEN, endedAt: null, erwartet: 0 },
  { name: "unlesbare Zeit", answeredAt: "kaputt", endedAt: "2026-07-01T12:03:20.000Z", erwartet: 0 },
  { name: "Ende vor dem Abheben", answeredAt: ABGEHOBEN, endedAt: "2026-07-01T11:58:00.000Z", erwartet: 0 },
];

for (const { name, answeredAt, endedAt, erwartet } of GESPROCHENE_MINUTEN_FAELLE) {
  test(`feste Beispiele: gesprochene Minuten, auf volle Minuten aufgerundet: ${name} → ${erwartet}`, async () => {
    const gesprocheneMinuten = await rechenfunktion("gesprocheneMinuten");
    assert.equal(gesprocheneMinuten({ answeredAt, endedAt }), erwartet);
  });
}

const MINUTENFAKTOR_FAELLE = [
  { preisMikroUsd: 0, faktor: 1 },
  { preisMikroUsd: 40_100, faktor: 1 },
  { preisMikroUsd: 70_000, faktor: 1 },
  { preisMikroUsd: 70_001, faktor: 2 },
  { preisMikroUsd: 70_100, faktor: 2 },
  { preisMikroUsd: 220_000, faktor: 2 },
  { preisMikroUsd: 220_001, faktor: 3 },
  { preisMikroUsd: 250_100, faktor: 3 },
];

for (const { preisMikroUsd, faktor } of MINUTENFAKTOR_FAELLE) {
  test(`feste Beispiele: kostet die Telefonminute ${preisMikroUsd} Mikro-USD, verbraucht eine Gesprächsminute ${faktor} Paketminuten`, async () => {
    const minutenfaktor = await rechenfunktion("minutenfaktor");
    const { MINUTENFAKTOR_SAETZE } = await import("../../src/config.ts");
    assert.equal(minutenfaktor(preisMikroUsd, MINUTENFAKTOR_SAETZE), faktor);
  });
}

test("feste Beispiele: der Abrechnungszeitraum mit Ende 15.07. beginnt am 15.06., mit Ende 31.03. am 28.02.", () => {
  assert.equal(
    periodStartFromEnd(ZEITRAUM_ENDE_SEKUNDEN).toISOString(),
    "2026-06-15T00:00:00.000Z",
  );
  assert.equal(
    periodStartFromEnd(ENDE_31_MAERZ_SEKUNDEN).toISOString(),
    "2026-02-28T00:00:00.000Z",
  );
});

const ZEITRAUM_FAELLE = [
  {
    name: "mit Beginn und Ende",
    eingabe: {
      currentPeriodStart: ZEITRAUM_BEGINN_SEKUNDEN,
      currentPeriodEnd: ENDE_31_MAERZ_SEKUNDEN,
    },
    erwartet: "2026-06-15T00:00:00.000Z",
  },
  {
    name: "nur mit Ende",
    eingabe: { currentPeriodEnd: ZEITRAUM_ENDE_SEKUNDEN },
    erwartet: "2026-06-15T00:00:00.000Z",
  },
  { name: "ohne Angaben", eingabe: {}, erwartet: null },
];

for (const { name, eingabe, erwartet } of ZEITRAUM_FAELLE) {
  test(`feste Beispiele: der Beginn des Abrechnungszeitraums ${name} ist ${erwartet}`, () => {
    assert.equal(resolvePeriodStartIso(eingabe), erwartet);
  });
}

const GEBUCHT_IM_ZEITRAUM = 12;

const KONTINGENT_ANZEIGE_FAELLE = [
  {
    name: "Starter mit 12 Minuten im Zeitraum",
    planSlug: "starter",
    erwartet: {
      includedMinutes: STARTER_MINUTEN,
      usedMinutes: 12,
      remainingMinutes: 18,
      exhausted: false,
    },
    prozent: 40,
  },
  {
    name: "Starter ohne Zeitraum",
    planSlug: "starter",
    ohneZeitraum: true,
    erwartet: {
      includedMinutes: STARTER_MINUTEN,
      usedMinutes: 0,
      remainingMinutes: 0,
      exhausted: true,
    },
    prozent: 100,
  },
  {
    name: "Pro mit 12 Minuten im Zeitraum",
    planSlug: "business",
    erwartet: {
      includedMinutes: PRO_MINUTEN,
      usedMinutes: 12,
      remainingMinutes: 108,
      exhausted: false,
    },
    prozent: 10,
  },
  { name: "unbekannter Tarif", planSlug: "enterprise", erwartet: null, prozent: null },
];

for (const { name, planSlug, ohneZeitraum, erwartet, prozent } of KONTINGENT_ANZEIGE_FAELLE) {
  test(`feste Beispiele: die Kontingentanzeige für ${name} zeigt ${JSON.stringify(erwartet)} und ${prozent} Prozent`, async () => {
    const quotaView = await rechenfunktion("quotaView");
    const planUsagePercent = await rechenfunktion("planUsagePercent");
    const zeitraum = ohneZeitraum ? {} : { currentPeriodEnd: ZEITRAUM_ENDE_SEKUNDEN };
    const anzeige = quotaView({
      usedMinutes: GEBUCHT_IM_ZEITRAUM,
      planSlug,
      ...zeitraum,
      minutenJeTarif: TARIFE,
    });
    assert.deepEqual(anzeige, erwartet);
    assert.equal(planUsagePercent(anzeige), prozent);
  });
}

const KI_MODELL_MIT_FESTEM_PREIS = "claude-haiku-4-5";

test("feste Beispiele: die KI-Kosten von 1000 Eingabe-, 200 Cache-Schreib-, 400 Cache-Lese- und 300 Ausgabe-Tokens bei claude-haiku-4-5 sind 2790 Mikro-USD", async () => {
  const kiKostenMikroUsd = await rechenfunktion("kiKostenMikroUsd");
  const antwort = {
    modell: KI_MODELL_MIT_FESTEM_PREIS,
    eingabeTokens: 1000,
    cacheSchreibTokens: 200,
    cacheLeseTokens: 400,
    ausgabeTokens: 300,
  };
  assert.equal(kiKostenMikroUsd(antwort), 2790);
});

test("feste Beispiele: für ein Modell ohne Preis gibt es keine KI-Kosten", async () => {
  const kiKostenMikroUsd = await rechenfunktion("kiKostenMikroUsd");
  const antwort = {
    modell: "modell-ohne-preis",
    eingabeTokens: 1000,
    cacheSchreibTokens: 0,
    cacheLeseTokens: 0,
    ausgabeTokens: 0,
  };
  assert.equal(kiKostenMikroUsd(antwort), null);
});

const SUCHE_KOSTEN_FAELLE = [
  [0.01, 10_000],
  [0.007, 7000],
  [0.008, 8000],
  [5, 5_000_000],
  [0, 0],
  [0.0000004, 0],
  [-0.01, null],
  ["0.01", null],
  [Number.NaN, null],
  [Number.POSITIVE_INFINITY, null],
  [null, null],
  [undefined, null],
];

test("feste Beispiele: der Exa-Betrag einer Suche in USD wird auf ganze Mikro-USD gerundet, ein unbrauchbarer Betrag ergibt keinen Wert", async () => {
  const sucheKostenMikroUsd = await rechenfunktion("sucheKostenMikroUsd");
  for (const [kostenUsd, erwartet] of SUCHE_KOSTEN_FAELLE) {
    assert.equal(sucheKostenMikroUsd(kostenUsd), erwartet, `${String(kostenUsd)} USD`);
  }
});

test("feste Beispiele: ein abgebrochener KI-Aufruf mit 10 Zeichen Prompt und 256 Höchst-Tokens wird mit 4 Eingabe- und 256 Ausgabe-Tokens geschätzt", async () => {
  const estimatedAbortUsage = await rechenfunktion("estimatedAbortUsage");
  assert.deepEqual(
    estimatedAbortUsage({
      promptChars: 10,
      maxTokens: 256,
      billingModelId: KI_MODELL_MIT_FESTEM_PREIS,
    }),
    {
      inputUncachedTokens: 4,
      inputCacheWriteTokens: 0,
      inputCacheReadTokens: 0,
      outputTokens: 256,
      estimated: true,
      billingModelId: KI_MODELL_MIT_FESTEM_PREIS,
    },
  );
});

const EL_BELEG_FAELLE = [
  {
    name: "cost_fiat 0.1234 (Währungseinheit)",
    metadata: { cost_fiat: 0.1234 },
    erwartet: { mikroCents: 12_340_000 },
  },
  {
    name: "cost_fiat 12 (Währungseinheit)",
    metadata: { cost_fiat: 12 },
    erwartet: { mikroCents: 1_200_000_000 },
  },
  {
    name: "cost_fiat 0 bei 0 Sekunden",
    metadata: { cost_fiat: 0, call_duration_secs: 0 },
    erwartet: { mikroCents: 0 },
  },
  {
    name: "cost_fiat 0 bei 30 Sekunden",
    metadata: { cost_fiat: 0, call_duration_secs: 30 },
    erwartet: { ablehnung: "cost_fiat_null_bei_dauer_groesser_null" },
  },
  {
    name: "cost_fiat 0 ohne Dauer",
    metadata: { cost_fiat: 0 },
    erwartet: { ablehnung: "cost_fiat_null_bei_unbrauchbarer_dauer" },
  },
  { name: "ohne Betrag", metadata: {}, erwartet: { ablehnung: "cost_fiat_fehlt" } },
  {
    name: "Betrag als Text",
    metadata: { cost_fiat: "12" },
    erwartet: { ablehnung: "cost_fiat_kein_float" },
  },
  {
    name: "negativer Betrag",
    metadata: { cost_fiat: -1 },
    erwartet: { ablehnung: "cost_fiat_negativ" },
  },
];

for (const { name, metadata, erwartet } of EL_BELEG_FAELLE) {
  test(`feste Beispiele: der ElevenLabs-Beleg über ${name} ergibt ${JSON.stringify(erwartet)}`, async () => {
    const elBelegBetrag = await rechenfunktion("elBelegBetrag");
    assert.deepEqual(elBelegBetrag(metadata), erwartet);
  });
}

const STARTER_IM_KATALOG = { slug: "starter", amountCents: STARTER_CENT, currency: "eur" };

const PREISURTEIL_FAELLE = [
  {
    name: "gleicher Preis, Währung groß geschrieben",
    messung: { unitAmountCents: STARTER_CENT, currency: "EUR" },
    urteil: "ok",
    detail: "slug=starter katalog=999eur anbieter=999EUR",
  },
  {
    name: "anderer Preis",
    messung: { unitAmountCents: 599, currency: "eur" },
    urteil: "abweichung",
    detail: "slug=starter katalog=999eur anbieter=599eur",
  },
  {
    name: "andere Währung",
    messung: { unitAmountCents: STARTER_CENT, currency: "usd" },
    urteil: "abweichung",
    detail: "slug=starter katalog=999eur anbieter=999usd",
  },
  {
    name: "Preis keine ganze Zahl",
    messung: { unitAmountCents: 4.99, currency: "eur" },
    urteil: "unbekannt",
    detail: "slug=starter anbieter=unlesbar",
  },
  {
    name: "keine Messung",
    messung: null,
    urteil: "unbekannt",
    detail: "slug=starter anbieter=unlesbar",
  },
];

for (const { name, messung, urteil, detail } of PREISURTEIL_FAELLE) {
  test(`feste Beispiele: der Preis-Wächter urteilt bei ${name} „${urteil}“`, async () => {
    const beurteilePreis = await rechenfunktion("beurteilePreis");
    assert.deepEqual(beurteilePreis(STARTER_IM_KATALOG, messung), { urteil, detail });
  });
}

const LOESCHFRIST_JETZT_BELIEBIG = "2030-01-01T00:00:00.000Z";
const LOESCHFRIST_FAELLE = [
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-12-24T10:00:00.000Z", abgelaufen: true, warum: "genau 12 Kalendermonate" },
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-12-24T09:59:59.999Z", abgelaufen: false, warum: "eine Millisekunde vor 12 Kalendermonaten" },
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-12-23T10:00:00.000Z", abgelaufen: false, warum: "einen Tag vor 12 Kalendermonaten" },
  { gesperrtSeit: "2025-12-24T10:00:00.000Z", jetzt: "2026-11-24T10:00:00.000Z", abgelaufen: false, warum: "erst 11 Kalendermonate" },
  { gesperrtSeit: "2025-02-28T00:00:00.000Z", jetzt: "2026-02-28T00:00:00.000Z", abgelaufen: true, warum: "Monatsende ohne Schaltjahr" },
  { gesperrtSeit: "2024-02-29T00:00:00.000Z", jetzt: "2025-02-28T00:00:00.000Z", abgelaufen: true, warum: "29. Februar wird auf das Monatsende gekappt" },
  { gesperrtSeit: "2024-02-29T00:00:00.000Z", jetzt: "2025-02-27T23:59:59.999Z", abgelaufen: false, warum: "vor dem gekappten Monatsende" },
  { gesperrtSeit: "2025-12-24T23:30:00.000Z", jetzt: "2026-12-24T23:29:59.999Z", abgelaufen: false, warum: "in UTC gerechnet, nicht in Ortszeit" },
  { gesperrtSeit: "kaputt", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "unlesbarer Text" },
  { gesperrtSeit: "2025-13-45T00:00:00Z", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "kein gültiger Kalendertag" },
  { gesperrtSeit: "", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "leer" },
  { gesperrtSeit: null, jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "nie gesperrt" },
  { gesperrtSeit: "2025-12-24T10:00:00Z", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "ohne Millisekunden, so schreibt Hermes den Sperrbeginn nicht" },
  { gesperrtSeit: "2025-12-24T10:00:00.000+00:00", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "mit Zeitzonen-Abstand statt Z, so schreibt Hermes den Sperrbeginn nicht" },
  { gesperrtSeit: "2025-12-24", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "nur ein Datum ohne Uhrzeit" },
  { gesperrtSeit: "1", jetzt: LOESCHFRIST_JETZT_BELIEBIG, abgelaufen: false, warum: "eine bloße Zahl ist kein Zeitpunkt, auch wenn JavaScript daraus das Jahr 2001 liest" },
];

for (const fall of LOESCHFRIST_FAELLE) {
  test(`feste Beispiele: Löschfrist, gesperrt seit ${JSON.stringify(fall.gesperrtSeit)}, jetzt ${fall.jetzt} → ${fall.abgelaufen ? "abgelaufen" : "nicht abgelaufen"} (${fall.warum})`, async () => {
    const fristAbgelaufen = await rechenfunktion("fristAbgelaufen");
    assert.equal(fristAbgelaufen(fall.gesperrtSeit, new Date(fall.jetzt)), fall.abgelaufen);
  });
}
