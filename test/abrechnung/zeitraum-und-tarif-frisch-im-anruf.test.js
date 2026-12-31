import assert from "node:assert/strict";
import { test } from "node:test";

import { seedState, postTelnyxIncoming, PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_NICHT_VERFUEGBAR = 503;
const SEKUNDEN_JE_TAG = 86_400;
const SEKUNDEN_JE_MINUTE = 60;
const MS_JE_SEKUNDE = 1000;

const ANRUFER = "+4915199999981";
const ZIEL = "+4915112345681";

const STARTER_KONTINGENT = 30;
const PRO_KONTINGENT = 120;

const SIGNATUR_WIE_IN_ALLEN_TESTS = { SKIP_TWILIO_SIGNATURE_CHECK: "true", TELNYX_PUBLIC_KEY: "" };
const UMGEBUNG = {
  ...SIGNATUR_WIE_IN_ALLEN_TESTS,
  MULTI_TENANT: "true",
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
  MINUTEN_STARTER: String(STARTER_KONTINGENT),
  MINUTEN_PRO: String(PRO_KONTINGENT),
};

const sekundenVor = (tage) => Math.floor(Date.parse(isoVor(tage * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

const ALTER_ZEITRAUM_SEIT_TAGEN = 40;
const NEUER_ZEITRAUM_SEIT_TAGEN = 5;

const KUNDEN = Object.freeze({
  "eingehend-neuer-zeitraum": { nummer: "+4915110000081", plan: "starter", periodeSeitTagen: ALTER_ZEITRAUM_SEIT_TAGEN, gebucht: [[25, 10], [2, 1]] },
  "ausgehend-neuer-zeitraum": { nummer: "+4915110000082", plan: "starter", periodeSeitTagen: ALTER_ZEITRAUM_SEIT_TAGEN, gebucht: [[STARTER_KONTINGENT, 10]] },
  "ausgehend-tarifwechsel": { nummer: "+4915110000083", plan: "business", periodeSeitTagen: NEUER_ZEITRAUM_SEIT_TAGEN, gebucht: [[100, 1]] },
  "ausgehend-nicht-lesbar": { nummer: "+4915110000084", plan: "starter", periodeSeitTagen: NEUER_ZEITRAUM_SEIT_TAGEN, gebucht: [] },
});

const anmeldungVon = (kunde) => `sub-${kunde}`;

const buchungen = ([kunde, { gebucht }]) =>
  gebucht.map(([menge, vorTagen], stelle) => ({
    id: `ue_${kunde}_${stelle}`,
    tenantId: kunde,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: menge,
    costCents: 0,
    occurredAt: isoVor(vorTagen * SEKUNDEN_JE_TAG),
    stripeMeterSent: false,
  }));

function saat() {
  const kunden = Object.entries(KUNDEN);
  const bestand = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      ...kunden.map(([id, { plan, periodeSeitTagen }]) => ({
        id,
        status: "active",
        idpSubject: anmeldungVon(id),
        ownerName: "Kunde",
        kycLevel: "card",
        stripePlanSlug: plan,
        stripeCurrentPeriodStart: sekundenVor(periodeSeitTagen),
      })),
    ],
    numbers: kunden.map(([tenantId, { nummer }]) => vorspannSeedNummer({ tenantId, nummer })),
    profiles: Object.fromEntries(kunden.map(([id]) => [id, { maxCallsPerHour: null }])),
  });
  bestand.usageEvents = kunden.flatMap(buchungen);
  return bestand;
}

const KONTO_SQL = "INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'member')";
const ZUSTAND_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const ZEITRAUM_SCHREIBEN_SQL = "UPDATE tenant SET stripe_current_period_start = $2 WHERE id = $1";
const TARIF_SCHREIBEN_SQL = "UPDATE tenant SET stripe_plan_slug = $2 WHERE id = $1";
const EINGEHENDE_ANRUFE_SQL = "SELECT max_duration_s FROM call WHERE tenant_id = $1 AND direction = 'inbound'";

async function starteInstanzB(kontext) {
  const attrappe = await starteAbbrechendeAttrappe("zeitraum", [BOOTSTRAP_TENANT_ID, ...Object.keys(KUNDEN)]);
  kontext.after(() => attrappe.close());
  const instanz = await starteHermesAufTestdatenbankMitNutzungsereignissen({ env: { ...attrappe.env, ...UMGEBUNG }, seed: saat() });
  kontext.after(() => instanz.stop());
  for (const kunde of Object.keys(KUNDEN)) {
    await instanz.sql(ZUSTAND_AKTIV_SQL, [kunde]);
    await instanz.sql(KONTO_SQL, [anmeldungVon(kunde), kunde, `${kunde}@zeitraum.invalid`]);
  }
  return instanz;
}

const instanzB = await starteInstanzB(dateiKontext());

const neuerZeitraumAufA = (kunde) => instanzB.sql(ZEITRAUM_SCHREIBEN_SQL, [kunde, sekundenVor(NEUER_ZEITRAUM_SEIT_TAGEN)]);

const fehlerKennung = (body) => {
  try {
    return JSON.parse(body).error;
  } catch {
    return undefined;
  }
};

async function ausgehendVon(kunde) {
  const antwort = await abrufMitFrist(`${instanzB.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": anmeldungVon(kunde) },
    body: JSON.stringify({
      to: ZIEL,
      objective: "Termin vereinbaren",
      opening_sentence: "Here's what I'm calling about: Termin vereinbaren.",
      language: "en",
    }),
  });
  return { status: antwort.status, body: await antwort.text() };
}

async function angelegteAnrufe(kunde) {
  const { calls } = await instanzB.leseSpeicher();
  return calls.filter((anruf) => anruf.tenantId === kunde && anruf.direction === "outbound" && anruf.to === ZIEL).length;
}

test("Hermes laeuft als Instanz B, A schreibt einen neuen Zeitraum. Eingehend: seit 5 Tagen mit 2 gebuchten Minuten ergibt 28 Restminuten, die Hoechstdauer ist 1680 s und nicht 180 s aus dem alten Zeitraum", async () => {
  const kunde = "eingehend-neuer-zeitraum";
  await neuerZeitraumAufA(kunde);

  const antwort = await postTelnyxIncoming(instanzB, { callSid: "CA-zeitraum-eingehend", from: ANRUFER, to: KUNDEN[kunde].nummer });

  assert.equal(antwort.status, HTTP_OK);
  const texml = await antwort.text();
  assert.match(texml, /<Dial\b/, `der Anruf wird durchgestellt, bekommen:\n${texml}`);
  const { rows } = await instanzB.sql(EINGEHENDE_ANRUFE_SQL, [kunde]);
  assert.deepEqual(
    rows.map((zeile) => zeile.max_duration_s),
    [(STARTER_KONTINGENT - 2) * SEKUNDEN_JE_MINUTE],
    "30 Minuten Kontingent, im neuen Zeitraum 2 gebucht: 28 Restminuten = 1680 s (im alten Zeitraum waeren es 30 - 27 = 3 Minuten)",
  );
});

test("Hermes laeuft als Instanz B, A schreibt einen neuen Zeitraum. Ausgehend: im alten Zeitraum sind 30 von 30 Minuten verbraucht, im neuen keine; place_call besteht die Minutengrenze und erreicht den Anrufstart", async () => {
  const kunde = "ausgehend-neuer-zeitraum";
  await neuerZeitraumAufA(kunde);

  const { status, body } = await ausgehendVon(kunde);

  assert.notEqual(fehlerKennung(body), "minutes", `keine Ablehnung wegen der Minuten, bekommen ${status} ${body}`);
  assert.notEqual(status, HTTP_PAYMENT_REQUIRED, `bekommen ${status} ${body}`);
  assert.equal(await angelegteAnrufe(kunde), 1, "der Anruf wird angelegt; er scheitert erst am Anbieter, der im Test nicht erreichbar ist");
});

test("Hermes laeuft als Instanz B, A wechselt den Tarif von business auf starter. Ausgehend: 100 gebuchte Minuten sperren sofort (402 minutes), es wird nicht gewaehlt", async () => {
  const kunde = "ausgehend-tarifwechsel";
  await instanzB.sql(TARIF_SCHREIBEN_SQL, [kunde, "starter"]);

  const { status, body } = await ausgehendVon(kunde);

  assert.equal(status, HTTP_PAYMENT_REQUIRED, `starter hat 30 Minuten, 100 sind gebucht: Ablehnung erwartet, bekommen ${status} ${body}`);
  assert.equal(fehlerKennung(body), "minutes");
  assert.equal(await angelegteAnrufe(kunde), 0, "kein Anruf angelegt");
});

test("Ist das Abo nicht lesbar, wird ein ausgehender Anruf mit 503 gate_error abgelehnt und es wird nicht gewaehlt", async (t) => {
  const kunde = "ausgehend-nicht-lesbar";
  const stoerung = await stoereDatenbank(t, instanzB.sql, { tabelle: "tenant", bei: "lesen", wenn: `gelesen.id = '${kunde}'` });

  const { status, body } = await ausgehendVon(kunde);
  await stoerung.beheben();

  assert.equal(status, HTTP_NICHT_VERFUEGBAR, `erwartet eine Ablehnung vor dem Anrufstart, bekommen ${status} ${body}`);
  assert.equal(fehlerKennung(body), "gate_error");
  assert.equal(await angelegteAnrufe(kunde), 0, "kein Anruf angelegt");
});
