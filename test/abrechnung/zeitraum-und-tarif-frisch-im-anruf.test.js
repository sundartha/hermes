import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { seedState, postTelnyxIncoming, PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { starteHermesAufTestdatenbankMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { isoVor } from "../_iel-inbound-harness.js";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const HTTP_NICHT_VERFUEGBAR = 503;
const GLEICHZEITIGE_SERVER = 3;
const SEKUNDEN_JE_TAG = 86_400;
const SEKUNDEN_JE_MINUTE = 60;
const MS_JE_SEKUNDE = 1000;

const KUNDE = "tenant-zeitraum-frisch";
const ANMELDUNG = "sub-zeitraum-frisch";
const KUNDEN_NUMMER = "+4915110000081";
const ANRUFER = "+4915199999981";
const ZIEL = "+4915112345681";

const STARTER_KONTINGENT = 30;
const PRO_KONTINGENT = 120;

const UMGEBUNG = {
  MULTI_TENANT: "true",
  ALLOWED_NUMBERS: ZIEL,
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
  MINUTEN_STARTER: String(STARTER_KONTINGENT),
  MINUTEN_PRO: String(PRO_KONTINGENT),
};

const STOERUNGSANSAGE = LOCALES.en.turnErrorSpeech;

const sekundenVor = (tage) => Math.floor(Date.parse(isoVor(tage * SEKUNDEN_JE_TAG)) / MS_JE_SEKUNDE);

const ALTER_ZEITRAUM_SEIT_TAGEN = 40;
const NEUER_ZEITRAUM_SEIT_TAGEN = 5;

let laufendeNummer = 0;

function gebucht(menge, vorTagen) {
  laufendeNummer += 1;
  return {
    id: `ue_${KUNDE}_${laufendeNummer}`,
    tenantId: KUNDE,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: menge,
    costCents: 0,
    occurredAt: isoVor(vorTagen * SEKUNDEN_JE_TAG),
    stripeMeterSent: false,
  };
}

function saat({ plan, periodeSeitTagen, buchungen }) {
  const bestand = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Antonio" },
      {
        id: KUNDE,
        status: "active",
        idpSubject: ANMELDUNG,
        ownerName: "Kunde",
        kycLevel: "card",
        stripePlanSlug: plan,
        stripeCurrentPeriodStart: sekundenVor(periodeSeitTagen),
      },
    ],
    numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: KUNDEN_NUMMER })],
    profiles: { [KUNDE]: { maxCallsPerHour: null } },
  });
  bestand.usageEvents = buchungen;
  return bestand;
}

const ZUSTAND_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const ZEITRAUM_SCHREIBEN_SQL = "UPDATE tenant SET stripe_current_period_start = $2 WHERE id = $1";
const TARIF_SCHREIBEN_SQL = "UPDATE tenant SET stripe_plan_slug = $2 WHERE id = $1";
const EINGEHENDE_ANRUFE_SQL = "SELECT max_duration_s FROM call WHERE tenant_id = $1 AND direction = 'inbound'";
const ABO_LESEN = /^\s*SELECT\b(?=[\s\S]*\babo_zustand\b)(?=[\s\S]*\bstripe_current_period_start\b)[\s\S]*\bFROM\s+tenant\s+WHERE\s+id\s*=/i;

const neuerZeitraumAufA = (srv) => srv.sql(ZEITRAUM_SCHREIBEN_SQL, [KUNDE, sekundenVor(NEUER_ZEITRAUM_SEIT_TAGEN)]);
const tarifAufA = (plan) => (srv) => srv.sql(TARIF_SCHREIBEN_SQL, [KUNDE, plan]);
const aboNichtLesbar = (srv) => srv.stoeren.mitFehler(ABO_LESEN);

async function eingehendAufB({ seed, nachDemStart }) {
  const srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({ env: UMGEBUNG, seed });
  try {
    await srv.sql(ZUSTAND_AKTIV_SQL, [KUNDE]);
    await nachDemStart(srv);
    const res = await postTelnyxIncoming(srv, { callSid: `CA-zeitraum-${laufendeNummer}`, from: ANRUFER, to: KUNDEN_NUMMER });
    assert.equal(res.status, HTTP_OK);
    const texml = await res.text();
    await srv.stoeren.aufheben();
    const { rows } = await srv.sql(EINGEHENDE_ANRUFE_SQL, [KUNDE]);
    return { texml, hoechstdauern: rows.map((zeile) => zeile.max_duration_s) };
  } finally {
    await srv.stop();
  }
}

function ausgehendAn(srv) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Identity": ANMELDUNG },
    body: JSON.stringify({
      to: ZIEL,
      objective: "Termin vereinbaren",
      opening_sentence: "Here's what I'm calling about: Termin vereinbaren.",
      language: "en",
    }),
  });
}

async function ausgehendAufB({ seed, nachDemStart }) {
  const attrappe = await starteAbbrechendeAttrappe("zeitraum", seed.tenants.map((eintrag) => eintrag.id));
  const srv = await starteHermesAufTestdatenbankMitNutzungsereignissen({ env: { ...attrappe.env, ...UMGEBUNG }, seed });
  try {
    await srv.sql(ZUSTAND_AKTIV_SQL, [KUNDE]);
    await nachDemStart(srv);
    const res = await ausgehendAn(srv);
    const body = await res.text();
    await srv.stoeren.aufheben();
    const anrufe = (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound" && c.to === ZIEL);
    return { status: res.status, body, anrufe: anrufe.length };
  } finally {
    await srv.stop();
    await attrappe.close();
  }
}

const fehlerKennung = (body) => {
  try {
    return JSON.parse(body).error;
  } catch {
    return undefined;
  }
};

describe("Hermes laeuft als Instanz B; was Instanz A nach dem Start von B in die Zeile tenant schreibt (hier per SQL), gilt sofort im Anruf", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("Eingehend: neuer Zeitraum seit 5 Tagen mit 2 gebuchten Minuten ergibt 28 Restminuten, die Hoechstdauer ist 1680 s und nicht 180 s aus dem alten Zeitraum", async () => {
    const seed = saat({
      plan: "starter",
      periodeSeitTagen: ALTER_ZEITRAUM_SEIT_TAGEN,
      buchungen: [gebucht(25, 10), gebucht(2, 1)],
    });

    const { texml, hoechstdauern } = await eingehendAufB({ seed, nachDemStart: neuerZeitraumAufA });

    assert.match(texml, /<Dial\b/, `der Anruf wird durchgestellt, bekommen:\n${texml}`);
    assert.deepEqual(
      hoechstdauern,
      [(STARTER_KONTINGENT - 2) * SEKUNDEN_JE_MINUTE],
      "30 Minuten Kontingent, im neuen Zeitraum 2 gebucht: 28 Restminuten = 1680 s (im alten Zeitraum waeren es 30 - 27 = 3 Minuten)",
    );
  });

  test("Ausgehend: im alten Zeitraum sind 30 von 30 Minuten verbraucht, im neuen Zeitraum keine; place_call besteht die Minutengrenze und erreicht den Anrufstart", async () => {
    const seed = saat({ plan: "starter", periodeSeitTagen: ALTER_ZEITRAUM_SEIT_TAGEN, buchungen: [gebucht(STARTER_KONTINGENT, 10)] });

    const { status, body, anrufe } = await ausgehendAufB({ seed, nachDemStart: neuerZeitraumAufA });

    assert.notEqual(fehlerKennung(body), "minutes", `keine Ablehnung wegen der Minuten, bekommen ${status} ${body}`);
    assert.notEqual(status, HTTP_PAYMENT_REQUIRED, `bekommen ${status} ${body}`);
    assert.equal(anrufe, 1, "der Anruf wird angelegt; er scheitert erst am Anbieter, der im Test nicht erreichbar ist");
  });

  test("Ausgehend: wechselt der Tarif von business auf starter, sperren 100 gebuchte Minuten sofort (402 minutes), es wird nicht gewaehlt", async () => {
    const seed = saat({ plan: "business", periodeSeitTagen: NEUER_ZEITRAUM_SEIT_TAGEN, buchungen: [gebucht(100, 1)] });

    const { status, body, anrufe } = await ausgehendAufB({ seed, nachDemStart: tarifAufA("starter") });

    assert.equal(status, HTTP_PAYMENT_REQUIRED, `starter hat 30 Minuten, 100 sind gebucht: Ablehnung erwartet, bekommen ${status} ${body}`);
    assert.equal(fehlerKennung(body), "minutes");
    assert.equal(anrufe, 0, "kein Anruf angelegt");
  });
});

describe("Ist das Abo nicht lesbar, wird nicht telefoniert", { concurrency: GLEICHZEITIGE_SERVER }, () => {
  test("Eingehend: der Anrufer hoert die Stoerungsansage, es wird nicht durchgestellt und kein Anruf mit Hoechstdauer angelegt", async () => {
    const seed = saat({ plan: "starter", periodeSeitTagen: NEUER_ZEITRAUM_SEIT_TAGEN, buchungen: [] });

    const { texml, hoechstdauern } = await eingehendAufB({ seed, nachDemStart: aboNichtLesbar });

    assert.ok(texml.includes(STOERUNGSANSAGE), `erwartet die Ansage turnErrorSpeech, bekommen:\n${texml}`);
    assert.doesNotMatch(texml, /<Dial\b/, "es wird nicht durchgestellt");
    assert.deepEqual(hoechstdauern, [], "ohne gelesenes Abo wird kein eingehender Anruf angelegt");
  });

  test("Ausgehend: der Anruf wird mit 503 gate_error abgelehnt und es wird nicht gewaehlt", async () => {
    const seed = saat({ plan: "starter", periodeSeitTagen: NEUER_ZEITRAUM_SEIT_TAGEN, buchungen: [] });

    const { status, body, anrufe } = await ausgehendAufB({ seed, nachDemStart: aboNichtLesbar });

    assert.equal(status, HTTP_NICHT_VERFUEGBAR, `erwartet eine Ablehnung vor dem Anrufstart, bekommen ${status} ${body}`);
    assert.equal(fehlerKennung(body), "gate_error");
    assert.equal(anrufe, 0, "kein Anruf angelegt");
  });
});
