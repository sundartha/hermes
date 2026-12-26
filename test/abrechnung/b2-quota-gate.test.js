import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufPgliteMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { kontingentFuerTarif, restminuten } from "../../src/billing/restminuten.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const JETZT_MS = Date.parse("2027-06-20T10:00:00.000Z");
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_TAG = 86_400;
const GEBUCHT_VOR_SEKUNDEN = 60;
const LAUFEND_SEIT_SEKUNDEN = 61;

const GESPERRT = 402;
const NICHT_VERFUEGBAR = 503;
const ANBIETER_BRICHT_AB = 500;

const tageAbJetzt = (tage) => JETZT_MS / MS_JE_SEKUNDE + tage * SEKUNDEN_JE_TAG;
const seitFuenfTagen = (plan) => ({ stripePlanSlug: plan, stripeCurrentPeriodStart: tageAbJetzt(-5) });
const STARTER = seitFuenfTagen("starter");
const BUSINESS = seitFuenfTagen("business");

const KUNDEN = {
  "starter-30": { abo: STARTER, gebucht: 30 },
  "starter-35": { abo: STARTER, gebucht: 35 },
  "business-100": { abo: BUSINESS, gebucht: 100 },
  "laufend-28": { abo: STARTER, gebucht: 28 },
  "laufend-27": { abo: STARTER, gebucht: 27 },
  "ohne-tarif": { abo: { stripeCurrentPeriodStart: tageAbJetzt(-5) } },
  kostendecke: { abo: STARTER, kostenEur: 99 },
  "nur-periodenende": { abo: { stripePlanSlug: "starter", stripeCurrentPeriodEnd: tageAbJetzt(25) } },
  lesefehler: { abo: STARTER },
};
const KENNUNGEN = Object.keys(KUNDEN);

const zweistellig = (kennung) => String(KENNUNGEN.indexOf(kennung) + 1).padStart(2, "0");
const zielVon = (kennung) => `+49151123456${zweistellig(kennung)}`;
const anmeldungVon = (kennung) => (kennung === BOOTSTRAP_TENANT_ID ? {} : { "X-Internal-Identity": `sub-${kennung}` });

function bestand() {
  const kunden = Object.entries(KUNDEN);
  const saat = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      ...kunden.map(([id, { abo }]) => ({ id, status: "active", idpSubject: `sub-${id}`, ownerName: "Alice", kycLevel: "card", ...abo })),
    ],
    numbers: kunden.map(([id]) => vorspannSeedNummer({ tenantId: id, nummer: `+49151100000${zweistellig(id)}` })),
    profiles: Object.fromEntries(kunden.map(([id]) => [id, { maxCallsPerHour: null }])),
  });
  saat.usage = Object.fromEntries(
    kunden.filter(([, { kostenEur }]) => kostenEur).map(([id, { kostenEur }]) => [id, { inputTokens: 0, outputTokens: 0, costEur: kostenEur, calls: 1 }]),
  );
  saat.usageEvents = kunden
    .filter(([, { gebucht }]) => gebucht)
    .map(([id, { gebucht }]) => ({
      id: `ue_${id}`,
      tenantId: id,
      callId: null,
      kind: USAGE_EVENT_KIND.VOICE_MINUTE,
      quantity: gebucht,
      costCents: 0,
      occurredAt: isoVor(GEBUCHT_VOR_SEKUNDEN, JETZT_MS),
      stripeMeterSent: false,
    }));
  return saat;
}

const aufraeumen = [];
let starter30Business120;
let starter40Business100;

async function starteMitKontingent(attrappe, { starter, business }) {
  const start = starteHermesAufPgliteMitNutzungsereignissen({
    env: { ...attrappe.env, MULTI_TENANT: "true", MINUTEN_STARTER: starter, MINUTEN_PRO: business },
    seed: bestand(),
  });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  const srv = await start;
  await srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", [KENNUNGEN]);
  await srv.uhr.stellen(new Date(JETZT_MS).toISOString());
  return srv;
}

before(async () => {
  const attrappe = await starteAbbrechendeAttrappe("quota", [BOOTSTRAP_TENANT_ID, ...KENNUNGEN]);
  aufraeumen.push(() => attrappe.close());
  [starter30Business120, starter40Business100] = await Promise.all([
    starteMitKontingent(attrappe, { starter: "30", business: "120" }),
    starteMitKontingent(attrappe, { starter: "40", business: "100" }),
  ]);
});

after(() => Promise.all(aufraeumen.map((beenden) => beenden())));

async function anrufVon(srv, kennung) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...anmeldungVon(kennung) },
    body: JSON.stringify({
      to: zielVon(kennung),
      objective: "Termin vereinbaren",
      opening_sentence: "Here's what I'm calling about: Termin vereinbaren.",
      language: "en",
    }),
  });
  return { status: antwort.status, body: await antwort.text() };
}

async function anrufeAnZiel(srv, kennung) {
  const { rows } = await srv.sql("SELECT id FROM call WHERE tenant_id = $1 AND direction = 'outbound' AND to_e164 = $2", [kennung, zielVon(kennung)]);
  return rows.length;
}

async function wirdGesperrt(srv, kennung) {
  const { status, body } = await anrufVon(srv, kennung);
  assert.equal(status, GESPERRT, `keine Restminuten, also gesperrt, bekommen ${status} ${body}`);
  assert.equal(JSON.parse(body).error, "minutes", "die Antwort nennt die Minuten als Grund");
  assert.equal(await anrufeAnZiel(srv, kennung), 0, "es entsteht kein Anruf");
}

async function wirdDurchgelassen(srv, kennung) {
  const { status, body } = await anrufVon(srv, kennung);
  assert.equal(status, ANBIETER_BRICHT_AB, `alle Sperren passiert, erst der abbrechende Anbieter beendet den Anruf, bekommen ${status} ${body}`);
  assert.equal(await anrufeAnZiel(srv, kennung), 1, "es entsteht genau ein Anruf");
}

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, 1800)`;

const anrufLaeuftInAnderemProzess = (srv, kennung) =>
  srv.sql(LAUFENDER_ANRUF_SQL, [`call-${kennung}`, kennung, `token-${kennung}`, isoVor(LAUFEND_SEIT_SEKUNDEN, JETZT_MS)]);

test("Sind alle Minuten des Tarifs gebucht, wird der ausgehende Anruf gesperrt", () => wirdGesperrt(starter30Business120, "starter-30"));

test("35 gebuchte Minuten im Tarif starter: Kontingent 30 sperrt, Kontingent 40 laesst durch", async () => {
  await wirdGesperrt(starter30Business120, "starter-35");
  await wirdDurchgelassen(starter40Business100, "starter-35");
});

test("100 gebuchte Minuten im Tarif business: Kontingent 100 sperrt, Kontingent 120 laesst durch", async () => {
  await wirdGesperrt(starter40Business100, "business-100");
  await wirdDurchgelassen(starter30Business120, "business-100");
});

test("Kontingent 30, 28 gebucht, ein Anruf laeuft seit 61 s in einem anderen Prozess: seine 2 angefangenen Minuten zaehlen, gesperrt", async () => {
  await anrufLaeuftInAnderemProzess(starter30Business120, "laufend-28");
  await wirdGesperrt(starter30Business120, "laufend-28");
});

test("Kontingent 30, 27 gebucht, ein Anruf laeuft seit 61 s in einem anderen Prozess: 1 Restminute, durchgelassen", async () => {
  await anrufLaeuftInAnderemProzess(starter30Business120, "laufend-27");
  await wirdDurchgelassen(starter30Business120, "laufend-27");
});

test("Ein aktiver Kunde mit Periode, aber ohne Tarif hat keine Minuten und wird gesperrt", () => wirdGesperrt(starter30Business120, "ohne-tarif"));

test("Der Betreiber-Mandant wird ohne Tarif und ohne Minuten durchgelassen", () => wirdDurchgelassen(starter30Business120, BOOTSTRAP_TENANT_ID));

test("Verbrauchte Kostendecke sperrt nicht, solange Minuten frei sind", () => wirdDurchgelassen(starter30Business120, "kostendecke"));

test("Ist nur das Periodenende bekannt und nichts gebucht, wird der Anruf durchgelassen", async () => {
  await starter30Business120.sql("UPDATE tenant SET stripe_current_period_start = NULL WHERE id = $1", ["nur-periodenende"]);
  await wirdDurchgelassen(starter30Business120, "nur-periodenende");
});

test("Sind die gebuchten Minuten nicht lesbar, geht trotz freier Minuten kein Anruf raus; danach wird derselbe Kunde durchgelassen", async () => {
  const srv = starter30Business120;
  await srv.stoeren.mitFehler(/usage_event/);
  try {
    const { status, body } = await anrufVon(srv, "lesefehler");
    assert.ok([GESPERRT, NICHT_VERFUEGBAR].includes(status), `Lesefehler lehnt ab, bekommen ${status} ${body}`);
  } finally {
    await srv.stoeren.aufheben();
  }
  assert.equal(await anrufeAnZiel(srv, "lesefehler"), 0, "es entsteht kein Anruf");
  await wirdDurchgelassen(srv, "lesefehler");
});

test("Ohne Wert in MINUTEN_STARTER hat der Tarif starter keine Minuten", () => {
  const startfehler = [];
  const tarife = minutenJeTarif({ MINUTEN_STARTER: "", MINUTEN_PRO: "120" }, umgebungMit(startfehler, {}));
  const kontingent = kontingentFuerTarif(tarife, "starter");
  assert.equal(restminuten({ kontingent, gebuchteMinuten: 0, laufende: [], jetztMs: JETZT_MS }), 0);
  assert.deepEqual(startfehler, [], "ein leerer Wert ist kein Startfehler");
});
