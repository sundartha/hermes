import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const JETZT_MS = Date.parse("2027-06-20T10:00:00.000Z");
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_TAG = 86_400;
const GEBUCHT_VOR_SEKUNDEN = 60;

const GESPERRT = 402;
const ANBIETER_BRICHT_AB = 500;

const tageAbJetzt = (tage) => JETZT_MS / MS_JE_SEKUNDE + tage * SEKUNDEN_JE_TAG;
const STARTER = { stripePlanSlug: "starter", stripeCurrentPeriodStart: tageAbJetzt(-5) };

const KUNDEN = {
  "starter-30": { abo: STARTER, gebucht: 30 },
  kostendecke: { abo: STARTER, kostenEur: 99 },
  "nur-periodenende": { abo: { stripePlanSlug: "starter", stripeCurrentPeriodEnd: tageAbJetzt(25) } },
  lesefehler: { abo: STARTER, gebucht: 1 },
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
let srv;

async function starteMitKontingent30(attrappe) {
  const start = starteHermesAufTestdatenbankMitNutzungsereignissen({
    env: { ...attrappe.env, MULTI_TENANT: "true", MINUTEN_STARTER: "30" },
    seed: bestand(),
  });
  aufraeumen.push(() => start.then((srv) => srv.stop(), () => undefined));
  srv = await start;
  await srv.sql("UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", [KENNUNGEN]);
  await srv.uhr.stellen(new Date(JETZT_MS).toISOString());
}

before(async () => {
  const attrappe = await starteAbbrechendeAttrappe("quota", [BOOTSTRAP_TENANT_ID, ...KENNUNGEN]);
  aufraeumen.push(() => attrappe.close());
  await starteMitKontingent30(attrappe);
});

after(() => Promise.all(aufraeumen.map((beenden) => beenden())));

async function anrufVon(kennung) {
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

async function anrufeAnZiel(kennung) {
  const { rows } = await srv.sql("SELECT id FROM call WHERE tenant_id = $1 AND direction = 'outbound' AND to_e164 = $2", [kennung, zielVon(kennung)]);
  return rows.length;
}

async function wirdGesperrt(kennung) {
  const { status, body } = await anrufVon(kennung);
  assert.equal(status, GESPERRT, `keine Restminuten, also gesperrt, bekommen ${status} ${body}`);
  assert.equal(JSON.parse(body).error, "minutes", "die Antwort nennt die Minuten als Grund");
  assert.equal(await anrufeAnZiel(kennung), 0, "es entsteht kein Anruf");
}

async function wirdDurchgelassen(kennung) {
  const { status, body } = await anrufVon(kennung);
  assert.equal(status, ANBIETER_BRICHT_AB, `alle Sperren passiert, erst der abbrechende Anbieter beendet den Anruf, bekommen ${status} ${body}`);
  assert.equal(await anrufeAnZiel(kennung), 1, "es entsteht genau ein Anruf");
}

test("Sind alle Minuten des Tarifs gebucht, wird der ausgehende Anruf gesperrt", () => wirdGesperrt("starter-30"));

test("Der Betreiber-Mandant wird ohne Tarif und ohne Minuten durchgelassen", () => wirdDurchgelassen(BOOTSTRAP_TENANT_ID));

test("Verbrauchte Kostendecke sperrt nicht, solange Minuten frei sind", () => wirdDurchgelassen("kostendecke"));

test("Ist nur das Periodenende bekannt und nichts gebucht, wird der Anruf durchgelassen", async () => {
  await srv.sql("UPDATE tenant SET stripe_current_period_start = NULL WHERE id = $1", ["nur-periodenende"]);
  await wirdDurchgelassen("nur-periodenende");
});

test("Sind die gebuchten Minuten nicht lesbar, geht trotz freier Minuten kein Anruf raus; danach wird derselbe Kunde durchgelassen", async (t) => {
  const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "usage_event", bei: "lesen", wenn: `gelesen.tenant_id = 'lesefehler' AND ${liestNur("usage_event")}` });
  await wirdGesperrt("lesefehler");
  await stoerung.beheben();
  await wirdDurchgelassen("lesefehler");
});
