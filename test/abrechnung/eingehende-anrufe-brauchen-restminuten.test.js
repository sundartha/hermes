import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedState, postTelnyxIncoming } from "../helpers.js";
import { starteHermesAufPgliteMitNutzungsereignissen, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { restminuten, restsekunden } from "../../src/billing/restminuten.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_TAG = 86_400;
const JETZT_MS = Date.parse("2027-06-20T10:00:00.000Z");
const GEBUCHT_VOR_SEKUNDEN = 60;
const VORIGE_PERIODE_VOR_SEKUNDEN = 10 * SEKUNDEN_JE_TAG;
const LAUFEND_SEIT_SEKUNDEN = 61;

const BETREIBER_NUMMER = "+4915110000072";
const ANRUFER = "+4915199999971";
const ABSAGE = LOCALES.en.budgetExhaustedHangup;
const STOERUNGSANSAGE = LOCALES.en.turnErrorSpeech;

const seitFuenfTagen = (plan) => ({ stripePlanSlug: plan, stripeCurrentPeriodStart: JETZT_MS / MS_JE_SEKUNDE - 5 * SEKUNDEN_JE_TAG });
const STARTER = seitFuenfTagen("starter");
const BUSINESS = seitFuenfTagen("business");

const KUNDEN = {
  "starter-30": { abo: STARTER, gebucht: 30 },
  "starter-29": { abo: STARTER, gebucht: 29 },
  "starter-35": { abo: STARTER, gebucht: 35 },
  "business-100": { abo: BUSINESS, gebucht: 100 },
  "zahlung-offen": { abo: STARTER, zustand: "zahlung_offen" },
  beendet: { abo: STARTER, zustand: "beendet" },
  "ohne-abo": { abo: STARTER, zustand: "ohne_abo" },
  "ohne-zustand": { abo: STARTER, zustand: null },
  "ohne-periode": { abo: { stripePlanSlug: "starter" } },
  "vorige-periode": { abo: STARTER, gebucht: 30, vorSekunden: VORIGE_PERIODE_VOR_SEKUNDEN },
  "laufend-28": { abo: STARTER, gebucht: 28 },
  "laufend-27": { abo: STARTER, gebucht: 27 },
  "ohne-verbrauch": { abo: STARTER },
  "minuten-unlesbar": { abo: STARTER },
  "sperre-unlesbar": { abo: STARTER },
};
const KENNUNGEN = Object.keys(KUNDEN);

const nummerVon = (kennung) =>
  kennung === BOOTSTRAP_TENANT_ID ? BETREIBER_NUMMER : `+49151100001${String(KENNUNGEN.indexOf(kennung) + 1).padStart(2, "0")}`;

function bestand() {
  const kunden = Object.entries(KUNDEN);
  const saat = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      ...kunden.map(([id, { abo }]) => ({ id, status: "active", idpSubject: `sub-${id}`, ownerName: "Kunde", kycLevel: "card", ...abo })),
    ],
    numbers: [BOOTSTRAP_TENANT_ID, ...KENNUNGEN].map((id) => vorspannSeedNummer({ tenantId: id, nummer: nummerVon(id) })),
  });
  saat.usageEvents = kunden
    .filter(([, { gebucht }]) => gebucht)
    .map(([id, { gebucht, vorSekunden = GEBUCHT_VOR_SEKUNDEN }]) => ({
      id: `ue_${id}`,
      tenantId: id,
      callId: null,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity: gebucht,
      costCents: 0,
      occurredAt: isoVor(vorSekunden, JETZT_MS),
      stripeMeterSent: false,
    }));
  return saat;
}

const aufraeumen = [];
let starter30Business120;
let starter40Business100;
let ohneKontingent;

async function starteMitKontingent({ starter, business }) {
  const start = starteHermesAufPgliteMitNutzungsereignissen({
    env: { MULTI_TENANT: "true", MINUTEN_STARTER: starter, MINUTEN_PRO: business },
    seed: bestand(),
  });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  const srv = await start;
  for (const [id, { zustand = "aktiv" }] of Object.entries(KUNDEN)) {
    await srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = $1", [id, zustand]);
  }
  await srv.uhr.stellen(new Date(JETZT_MS).toISOString());
  return srv;
}

before(async () => {
  [starter30Business120, starter40Business100, ohneKontingent] = await Promise.all([
    starteMitKontingent({ starter: "30", business: "120" }),
    starteMitKontingent({ starter: "40", business: "100" }),
    starteMitKontingent({ starter: "", business: "" }),
  ]);
});

after(() => Promise.all(aufraeumen.map((beenden) => beenden())));

let anrufNr = 0;

async function anrufBei(srv, kennung) {
  anrufNr += 1;
  const antwort = await postTelnyxIncoming(srv, { callSid: `CA-minuten-${anrufNr}`, from: ANRUFER, to: nummerVon(kennung) });
  assert.equal(antwort.status, HTTP_OK);
  return antwort.text();
}

async function hoertAnsageUndAuflegen(srv, kennung, ansage) {
  const texml = await anrufBei(srv, kennung);
  assert.ok(texml.includes(ansage), `der Anrufer hoert „${ansage}“, bekommen:\n${texml}`);
  assert.match(texml, /<Hangup\/>/, "danach wird aufgelegt");
  assert.doesNotMatch(texml, /<Dial\b/, "es wird nicht durchgestellt");
}

const hoertAbsage = (srv, kennung) => hoertAnsageUndAuflegen(srv, kennung, ABSAGE);

async function wirdDurchgestellt(srv, kennung) {
  const texml = await anrufBei(srv, kennung);
  assert.match(texml, /<Dial\b/, `der Anrufer wird durchgestellt, bekommen:\n${texml}`);
  assert.ok(!texml.includes(ABSAGE), "er hoert keine Absage");
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, 1800)`;

const anrufLaeuftInAnderemProzess = (srv, kennung) =>
  srv.sql(LAUFENDER_ANRUF_SQL, [`call-${kennung}`, kennung, `token-${kennung}`, isoVor(LAUFEND_SEIT_SEKUNDEN, JETZT_MS)]);

test("Sind alle Minuten des Tarifs gebucht, hoert der Anrufer die Absage", () => hoertAbsage(starter30Business120, "starter-30"));

test("Ist noch eine Minute frei, wird der Anrufer durchgestellt", () => wirdDurchgestellt(starter30Business120, "starter-29"));

for (const kennung of ["zahlung-offen", "beendet", "ohne-abo", "ohne-zustand"]) {
  test(`Kunde ohne aktives Abo (${kennung}): trotz freier Minuten hoert der Anrufer die Absage`, () => hoertAbsage(starter30Business120, kennung));
}

test("Ist kein Beginn der Abrechnungsperiode bekannt, hoert der Anrufer die Absage", () => hoertAbsage(starter30Business120, "ohne-periode"));

test("Minuten aus der vorigen Periode zaehlen nicht, der Anrufer wird durchgestellt", () => wirdDurchgestellt(starter30Business120, "vorige-periode"));

test("Kontingent 30, 28 gebucht, ein Anruf laeuft seit 61 s in einem anderen Prozess: seine 2 angefangenen Minuten zaehlen, Absage", async () => {
  await anrufLaeuftInAnderemProzess(starter30Business120, "laufend-28");
  await hoertAbsage(starter30Business120, "laufend-28");
});

test("Kontingent 30, 27 gebucht, ein Anruf laeuft seit 61 s in einem anderen Prozess: 1 Restminute, durchgestellt", async () => {
  await anrufLaeuftInAnderemProzess(starter30Business120, "laufend-27");
  await wirdDurchgestellt(starter30Business120, "laufend-27");
});

for (const { was, kennung, muster } of [
  { was: "Sind die gebuchten Minuten", kennung: "minuten-unlesbar", muster: /usage_event/ },
  { was: "Ist das Abo des Kunden", kennung: "sperre-unlesbar", muster: /abo_zustand/ },
]) {
  test(`${was} wegen eines Datenbankfehlers nicht lesbar, hoert der Anrufer die Stoerungsansage statt der Absage, und es entsteht kein Anruf; danach wird er durchgestellt`, async () => {
    const srv = starter30Business120;
    await srv.stoeren.mitFehler(muster);
    try {
      await hoertAnsageUndAuflegen(srv, kennung, STOERUNGSANSAGE);
    } finally {
      await srv.stoeren.aufheben();
    }
    const { rows } = await srv.sql("SELECT id FROM call WHERE tenant_id = $1", [kennung]);
    assert.deepEqual(rows, [], "ohne gelesene Restminuten beginnt kein Gespraech");
    await wirdDurchgestellt(srv, kennung);
  });
}

test("35 gebuchte Minuten im Tarif starter: MINUTEN_STARTER=30 sperrt, 40 laesst durch", async () => {
  await hoertAbsage(starter30Business120, "starter-35");
  await wirdDurchgestellt(starter40Business100, "starter-35");
});

test("100 gebuchte Minuten im Tarif business: MINUTEN_PRO=100 sperrt, 120 laesst durch", async () => {
  await hoertAbsage(starter40Business100, "business-100");
  await wirdDurchgestellt(starter30Business120, "business-100");
});

test("Ist MINUTEN_STARTER leer, hat der Tarif keine Minuten: auch ohne Verbrauch hoert der Anrufer die Absage", () =>
  hoertAbsage(ohneKontingent, "ohne-verbrauch"));

test("Der Betreiber-Mandant ist ausgenommen: ohne Kontingent, Abo und Periode wird sein Anrufer durchgestellt", () =>
  wirdDurchgestellt(ohneKontingent, BOOTSTRAP_TENANT_ID));

test("Ein Start mit MINUTEN_STARTER=abc bricht ab und nennt die Variable", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { MINUTEN_STARTER: "abc" } });
  assert.notEqual(code, 0, `der Start endet mit Fehler, Ausgabe:\n${output}`);
  assert.match(output, /MINUTEN_STARTER/);
});

const MINUTEN_VARIABLEN = ["MINUTEN_STARTER", "MINUTEN_BESTAND_STARTER", "MINUTEN_PLUS", "MINUTEN_PRO"];

async function startfehlerBei(wert, laden) {
  const gemerkt = MINUTEN_VARIABLEN.map((name) => [name, process.env[name]]);
  try {
    for (const name of MINUTEN_VARIABLEN) process.env[name] = wert;
    return (await laden()).configFatalErrors();
  } finally {
    for (const [name, alt] of gemerkt) {
      if (alt === undefined) delete process.env[name];
      else process.env[name] = alt;
    }
  }
}

for (const { wert, laden, gueltig = false } of [
  { wert: "abc", laden: () => import("../../src/config.ts?minuten-text") },
  { wert: "-1", laden: () => import("../../src/config.ts?minuten-negativ") },
  { wert: "2.5", laden: () => import("../../src/config.ts?minuten-bruch") },
  { wert: "0", laden: () => import("../../src/config.ts?minuten-null"), gueltig: true },
]) {
  test(`MINUTEN_STARTER, MINUTEN_BESTAND_STARTER, MINUTEN_PLUS und MINUTEN_PRO gleich ${wert}: ${gueltig ? "kein Startfehler" : "je ein Startfehler"}`, async () => {
    const fehler = await startfehlerBei(wert, laden);
    for (const name of MINUTEN_VARIABLEN) {
      assert.equal(fehler.some((zeile) => zeile.includes(name)), !gueltig, `${name}=${wert}, gemeldet: ${fehler.join(" | ")}`);
    }
  });
}

const abgehobenVor = (sekunden) => ({ answeredAt: isoVor(sekunden, JETZT_MS), minutenfaktor: 1 });

const RESTMINUTEN_TABELLE = [
  { fall: "nichts gebucht, nichts laufend: volles Kontingent", kontingent: 30, gebucht: 0, laufende: [], rest: 30 },
  { fall: "29 von 30 gebucht: 1 Restminute", kontingent: 30, gebucht: 29, laufende: [], rest: 1 },
  { fall: "30 von 30 gebucht: 0", kontingent: 30, gebucht: 30, laufende: [], rest: 0 },
  { fall: "35 von 30 gebucht: nie negativ", kontingent: 30, gebucht: 35, laufende: [], rest: 0 },
  { fall: "28 gebucht, ein Anruf seit 61 s (2 angefangene Minuten): 0", kontingent: 30, gebucht: 28, laufende: [abgehobenVor(61)], rest: 0 },
  { fall: "27 gebucht, ein Anruf seit 61 s: 1", kontingent: 30, gebucht: 27, laufende: [abgehobenVor(61)], rest: 1 },
  { fall: "ein Anruf seit genau 60 s zaehlt 1 Minute", kontingent: 30, gebucht: 0, laufende: [abgehobenVor(60)], rest: 29 },
  { fall: "zwei laufende Anrufe zaehlen beide", kontingent: 30, gebucht: 0, laufende: [abgehobenVor(61), abgehobenVor(1)], rest: 27 },
  { fall: "ein noch nicht abgehobener Anruf zaehlt nicht", kontingent: 30, gebucht: 0, laufende: [{ answeredAt: null, minutenfaktor: 1 }], rest: 30 },
  { fall: "Abheben als Zahl in ms", kontingent: 30, gebucht: 0, laufende: [{ answeredAt: JETZT_MS - 61 * MS_JE_SEKUNDE, minutenfaktor: 1 }], rest: 28 },
  { fall: "Kontingent fehlt: 0", kontingent: undefined, gebucht: 0, laufende: [], rest: 0 },
  { fall: "Kontingent keine ganze Zahl: 0", kontingent: 2.5, gebucht: 0, laufende: [], rest: 0 },
  { fall: "Kontingent NaN: 0", kontingent: Number.NaN, gebucht: 0, laufende: [], rest: 0 },
];

for (const { fall, kontingent, gebucht, laufende, rest } of RESTMINUTEN_TABELLE) {
  test(`restminuten: ${fall}`, () => {
    assert.equal(restminuten({ kontingent, gebuchteMinuten: gebucht, laufende, jetztMs: JETZT_MS }), rest);
  });
}

const RESTSEKUNDEN_TABELLE = [
  { fall: "30 Kontingent, 28 gebucht, ein Anruf seit 61 s: 59 s", kontingent: 30, gebucht: 28, laufende: [abgehobenVor(61)], rest: 59 },
  { fall: "30 Kontingent, 30 gebucht: 0 s", kontingent: 30, gebucht: 30, laufende: [], rest: 0 },
  { fall: "1 Minute frei, ein Anruf seit 90 s: nie negativ", kontingent: 1, gebucht: 0, laufende: [abgehobenVor(90)], rest: 0 },
  { fall: "ein noch nicht abgehobener Anruf zaehlt keine Sekunde", kontingent: 1, gebucht: 0, laufende: [{ answeredAt: null, minutenfaktor: 1 }], rest: 60 },
  { fall: "Kontingent fehlt: 0 s", kontingent: undefined, gebucht: 0, laufende: [], rest: 0 },
];

for (const { fall, kontingent, gebucht, laufende, rest } of RESTSEKUNDEN_TABELLE) {
  test(`restsekunden: ${fall}`, () => {
    assert.equal(restsekunden({ kontingent, gebuchteMinuten: gebucht, laufende, jetztMs: JETZT_MS }), rest);
  });
}
