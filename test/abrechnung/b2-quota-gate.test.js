import test from "node:test";
import assert from "node:assert/strict";
import { seedState, PLAN_PRICE_BOOT_ENV, BASE_ENV } from "../helpers.js";
import { starteHermesAufPgliteMitNutzungsereignissen } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { resolvePeriodStartIso, periodStartFromEnd } from "../../src/begriffe/period.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAbbrechendeAttrappe, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { isoVor } from "../_iel-inbound-harness.js";

const TO = "+4915112345678";

const A = "tenant-a",
  SUB_A = "sub-a",
  NUM_A = "+4915110000001";

const STARTER_MIN = Number(BASE_ENV.MINUTEN_STARTER);

const SECONDS_PER_DAY = 86400;
const nowSec = Math.floor(Date.now() / 1000);
const fiveDaysAgoSec = nowSec - 5 * SECONDS_PER_DAY;
const twentyFiveDaysAheadSec = nowSec + 25 * SECONDS_PER_DAY;

const activeNumber = (id, e164, tenantId, status = "active") => ({
  ...vorspannSeedNummer({ tenantId, nummer: e164, id }),
  status,
});

const voiceMinuteEvent = (tenantId, quantity, idSuffix = "") => ({
  id: `ue_${tenantId}${idSuffix}`,
  tenantId,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity,
  costCents: 0,
  occurredAt: new Date().toISOString(),
  stripeMeterSent: false,
});

const bucket = (costEur) => ({ inputTokens: 0, outputTokens: 0, costEur, calls: costEur ? 1 : 0 });

const PROVISIONED_PROFILE = { maxCallsPerHour: null };

function seedQuota({ subscription = {}, usageEvents = [], usage } = {}) {
  const s = seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: A,
        status: "active",
        idpSubject: SUB_A,
        ownerName: "Alice",
        kycLevel: "card",
        ...subscription,
      },
    ],
    numbers: [activeNumber("num_a", NUM_A, A)],
    profiles: { [A]: PROVISIONED_PROFILE },
  });
  s.usageEvents = usageEvents;
  if (usage) s.usage = usage;
  return s;
}

const STARTER_SUB = { stripePlanSlug: "starter", stripeCurrentPeriodStart: fiveDaysAgoSec };

const PAY_ENV = {
  MULTI_TENANT: "true",
  ALLOWED_NUMBERS: TO,
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test_x",
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
};
const PAY_OFF_ENV = { MULTI_TENANT: "true", ALLOWED_NUMBERS: TO };

function placeCall(srv, identity, body = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TO, objective: "Termin vereinbaren", opening_sentence: "Here's what I'm calling about: Termin vereinbaren.", language: "en", ...body }),
  });
}

const outboundCallsTo = async (srv) =>
  (await srv.leseSpeicher()).calls.filter((c) => c.direction === "outbound" && c.to === TO);

const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";

const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'inbound', 'active', $4, $4, 1800)`;

const anrufLaeuftInAnderemProzess = ({ kennung, seitSekunden }) => (srv) =>
  srv.sql(LAUFENDER_ANRUF_SQL, [kennung, A, `token-${kennung}`, isoVor(seitSekunden)]);

const tryOutbound = (env, seed, identity) => versucheAusgehend({ env, seed, identity });

async function versucheAusgehend({ env, seed, identity, vorher }) {
  const attrappe = await starteAbbrechendeAttrappe("quota", seed.tenants.map((eintrag) => eintrag.id));
  const srv = await starteHermesAufPgliteMitNutzungsereignissen({ env: { ...attrappe.env, ...env }, seed });
  try {
    await srv.sql(KOPIE_SETZEN_SQL, [A, "aktiv"]);
    if (vorher) await vorher(srv);
    const res = await placeCall(srv, identity);
    return { status: res.status, body: await res.text(), callCount: (await outboundCallsTo(srv)).length };
  } finally {
    await srv.stop();
    await attrappe.close();
  }
}

test("erschoepfte Plan-Minuten blocken den Outbound (402 grund=minutes), KEIN Call", async () => {
  const seed = seedQuota({
    subscription: STARTER_SUB,
    usageEvents: [voiceMinuteEvent(A, STARTER_MIN)],
  });
  const { status, body, callCount } = await tryOutbound(PAY_ENV, seed, SUB_A);
  assert.equal(status, 402, "Minuten erschoepft -> geblockt");
  assert.equal(JSON.parse(body).error, "minutes", "error ist die Kennung der Minuten-Sperre (eigene Achse)");
  assert.equal(callCount, 0, "Block VOR createCall -> kein Call-Record");
});

test("Nur die Minuten sperren: verbrauchte Kostendecke mit freien Minuten passiert, aufgebrauchte Minuten -> 402 minutes", async () => {
  const budgetSeed = seedQuota({
    subscription: STARTER_SUB,
    usageEvents: [],
    usage: { [BOOTSTRAP_TENANT_ID]: bucket(0), [A]: bucket(99) },
  });
  const budgetRes = await tryOutbound(PAY_ENV, budgetSeed, SUB_A);
  assert.equal(budgetRes.status, 500, `Kostendecke verbraucht, Minuten frei -> passiert die Kette, scheitert erst am Offline-Originate, bekommen ${budgetRes.status} ${budgetRes.body}`);
  assert.equal(budgetRes.callCount, 1, "Call wird erzeugt (keine Sperre wegen der Kostendecke)");

  const minutesSeed = seedQuota({
    subscription: STARTER_SUB,
    usageEvents: [voiceMinuteEvent(A, STARTER_MIN)],
  });
  const minutesRes = await tryOutbound(PAY_ENV, minutesSeed, SUB_A);
  assert.equal(minutesRes.status, 402, "Minuten erschoepft -> geblockt");
  assert.equal(JSON.parse(minutesRes.body).error, "minutes", "eigenes Minuten-Gate, getrenntes if");
});

test("Owner/Bootstrap nie minuten-gesperrt (kein Plan) -> erreicht Originate (500)", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [voiceMinuteEvent(A, STARTER_MIN)] });
  const { status, callCount } = await tryOutbound(PAY_ENV, seed, null);
  assert.equal(status, 500, "Owner uebergeht das Gate, scheitert erst am Offline-Originate");
  assert.equal(callCount, 1, "Owner-Call wird erzeugt (nicht geblockt)");
});

test("fail-closed: aktiver Subscriber OHNE Plan -> 402 grund=minutes (absichtlich)", async () => {
  const seed = seedQuota({ subscription: {}, usageEvents: [] });
  const { status, body, callCount } = await tryOutbound(PAY_ENV, seed, SUB_A);
  assert.equal(status, 402, "kein Plan -> fail-closed blocken");
  assert.equal(JSON.parse(body).error, "minutes", "fail-closed ueber das Minuten-Gate");
  assert.equal(callCount, 0, "kein Call");
});

test("Bestands-Tenant NULL current_period_start + gueltiges currentPeriodEnd -> NICHT gesperrt", async () => {
  const seed = seedQuota({
    subscription: { stripePlanSlug: "starter", stripeCurrentPeriodEnd: twentyFiveDaysAheadSec },
    usageEvents: [],
  });
  const { status } = await tryOutbound(PAY_ENV, seed, SUB_A);
  assert.equal(status, 500, "abgeleiteter Anker, used 0 < Kontingent -> passiert das Gate");
});

test("PAYMENT_ENABLED=false: erschoepfte Plan-Minuten blocken den Outbound trotzdem (402 grund=minutes), KEIN Call", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [voiceMinuteEvent(A, STARTER_MIN)] });
  const { status, body, callCount } = await tryOutbound(PAY_OFF_ENV, seed, SUB_A);
  assert.equal(status, 402, "die Minuten-Sperre gilt auch mit PAYMENT_ENABLED=false in der Umgebung");
  assert.equal(JSON.parse(body).error, "minutes", "Ablehnung kommt aus dem Minuten-Gate");
  assert.equal(callCount, 0, "kein Call");
});

test("PAYMENT_ENABLED=false: Mandant OHNE Plan -> 402 grund=minutes, KEIN Call", async () => {
  const seed = seedQuota({ subscription: {}, usageEvents: [] });
  const { status, body, callCount } = await tryOutbound(PAY_OFF_ENV, seed, SUB_A);
  assert.equal(status, 402, "ohne Plan kein Kontingent, auch mit PAYMENT_ENABLED=false in der Umgebung");
  assert.equal(JSON.parse(body).error, "minutes", "Ablehnung kommt aus dem Minuten-Gate");
  assert.equal(callCount, 0, "kein Call");
});

test("PAYMENT_ENABLED=false: Owner/Bootstrap nie minuten-gesperrt -> erreicht Originate (500)", async () => {
  const seed = seedQuota({ subscription: {}, usageEvents: [] });
  const { status, callCount } = await tryOutbound(PAY_OFF_ENV, seed, null);
  assert.equal(status, 500, "Owner uebergeht das Gate, scheitert erst am Offline-Originate");
  assert.equal(callCount, 1, "Owner-Call wird erzeugt (nicht geblockt)");
});

test("PAYMENT_ENABLED=false: Mandant mit Plan, Periodenbeginn und freien Minuten -> erreicht Originate (500)", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [] });
  const { status, callCount } = await tryOutbound(PAY_OFF_ENV, seed, SUB_A);
  assert.equal(status, 500, "freie Minuten -> passiert das Gate, scheitert erst am Offline-Originate");
  assert.equal(callCount, 1, "Call wird erzeugt (nicht geblockt)");
});

const GEBUCHT_VOR_SEKUNDEN = 60;
const LAUFEND_SEIT_SEKUNDEN = 61;
const gebuchtInDieserPeriode = (menge) => ({ ...voiceMinuteEvent(A, menge), occurredAt: isoVor(GEBUCHT_VOR_SEKUNDEN) });

test("Kontingent 30, gebucht 28, ein laufender Anruf seit 61 s in einem anderen Prozess (2 angefangene Minuten): ausgehend 402 grund=minutes, KEIN Call", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [gebuchtInDieserPeriode(28)] });
  const { status, body, callCount } = await versucheAusgehend({
    env: PAY_ENV,
    seed,
    identity: SUB_A,
    vorher: anrufLaeuftInAnderemProzess({ kennung: "call_laufend_aus_61", seitSekunden: LAUFEND_SEIT_SEKUNDEN }),
  });
  assert.equal(status, 402, `30 - 28 gebucht - 2 laufende Minuten = 0 Restminuten, erwartet 402 minutes, bekommen ${status} ${body}`);
  assert.equal(JSON.parse(body).error, "minutes", "der laufende Anruf zaehlt in die Minuten-Sperre");
  assert.equal(callCount, 0, "kein Call");
});

test("Kontingent 30, gebucht 27, ein laufender Anruf seit 61 s (2 angefangene Minuten): 1 Restminute, ausgehend erreicht Originate (500)", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [gebuchtInDieserPeriode(27)] });
  const { status, callCount } = await versucheAusgehend({
    env: PAY_ENV,
    seed,
    identity: SUB_A,
    vorher: anrufLaeuftInAnderemProzess({ kennung: "call_laufend_aus_61b", seitSekunden: LAUFEND_SEIT_SEKUNDEN }),
  });
  assert.equal(status, 500, "1 Restminute -> passiert das Minuten-Gate, scheitert erst am Offline-Originate");
  assert.equal(callCount, 1, "Call wird erzeugt");
});

test("MINUTEN_STARTER bestimmt das Kontingent ausgehend: bei 35 gebuchten Minuten sperrt 30 und laesst 40 durch", async () => {
  const seed = () => seedQuota({ subscription: STARTER_SUB, usageEvents: [gebuchtInDieserPeriode(35)] });
  const gesperrt = await tryOutbound({ ...PAY_ENV, MINUTEN_STARTER: "30" }, seed(), SUB_A);
  assert.equal(gesperrt.status, 402, "MINUTEN_STARTER=30, 35 gebucht -> gesperrt");
  assert.equal(JSON.parse(gesperrt.body).error, "minutes");
  const frei = await tryOutbound({ ...PAY_ENV, MINUTEN_STARTER: "40" }, seed(), SUB_A);
  assert.equal(frei.status, 500, `MINUTEN_STARTER=40, 35 gebucht -> 5 Restminuten, erwartet Originate (500), bekommen ${frei.status} ${frei.body}`);
  assert.equal(frei.callCount, 1, "MINUTEN_STARTER=40: Call wird erzeugt");
});

test("MINUTEN_PRO bestimmt das Kontingent des Tarifs business ausgehend: bei 100 gebuchten Minuten sperrt 100 und laesst 120 durch", async () => {
  const subscription = { stripePlanSlug: "business", stripeCurrentPeriodStart: fiveDaysAgoSec };
  const seed = () => seedQuota({ subscription, usageEvents: [gebuchtInDieserPeriode(100)] });
  const gesperrt = await tryOutbound({ ...PAY_ENV, MINUTEN_PRO: "100", MINUTEN_STARTER: "500" }, seed(), SUB_A);
  assert.equal(gesperrt.status, 402, `MINUTEN_PRO=100, 100 gebucht -> 0 Restminuten, erwartet 402 minutes, bekommen ${gesperrt.status} ${gesperrt.body}`);
  assert.equal(JSON.parse(gesperrt.body).error, "minutes");
  assert.equal(gesperrt.callCount, 0, "MINUTEN_PRO=100: kein Call");
  const frei = await tryOutbound({ ...PAY_ENV, MINUTEN_PRO: "120", MINUTEN_STARTER: "0" }, seed(), SUB_A);
  assert.equal(frei.status, 500, "MINUTEN_PRO=120, 100 gebucht -> passiert das Minuten-Gate");
});

test("Im Test ohne MINUTEN_STARTER gilt Kontingent 0: aktiver Starter-Kunde ohne Verbrauch wird ausgehend mit 402 grund=minutes abgelehnt", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [] });
  const { status, body, callCount } = await tryOutbound({ ...PAY_ENV, MINUTEN_STARTER: "" }, seed, SUB_A);
  assert.equal(status, 402, `MINUTEN_STARTER leer -> Kontingent 0, erwartet 402 minutes, bekommen ${status} ${body}`);
  assert.equal(JSON.parse(body).error, "minutes");
  assert.equal(callCount, 0, "kein Call");
});

const NUTZUNG_LESEN_WEG_FUNKTION = `CREATE FUNCTION nutzung_lesen_weg() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Datenbank weg'; END $$`;
const NUTZUNG_LESEN_WEG_REGEL = "CREATE POLICY nutzung_lesen_weg ON usage_event AS RESTRICTIVE FOR SELECT USING (nutzung_lesen_weg())";

const ABLEHNUNG_BEI_LESEFEHLER = [402, 503];

async function gebuchteMinutenNichtLesbar(srv) {
  await srv.sql(NUTZUNG_LESEN_WEG_FUNKTION);
  await srv.sql(NUTZUNG_LESEN_WEG_REGEL);
}

test("Scheitert das Lesen der gebuchten Minuten in der Datenbank, lehnt der ausgehende Anruf ab, KEIN Call", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [gebuchtInDieserPeriode(STARTER_MIN)] });
  const { status, body, callCount } = await versucheAusgehend({ env: PAY_ENV, seed, identity: SUB_A, vorher: gebuchteMinutenNichtLesbar });
  assert.ok(ABLEHNUNG_BEI_LESEFEHLER.includes(status), `Lesefehler -> Ablehnung mit 402 minutes oder 503, bekommen ${status} ${body}`);
  assert.equal(callCount, 0, "kein Call, obwohl die gebuchten Minuten nicht lesbar sind");
});

test("Inbound minuten-gegated: aktiver Kunde mit erschoepften Minuten -> Absage-Ansage und Hangup (200)", async () => {
  const seed = seedQuota({ subscription: STARTER_SUB, usageEvents: [voiceMinuteEvent(A, STARTER_MIN)] });
  const srv = await starteHermesAufPgliteMitNutzungsereignissen({ env: PAY_ENV, seed });
  try {
    await srv.sql("UPDATE tenant SET abo_zustand = $2 WHERE id = $1", [A, "aktiv"]);
    const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CAtest", From: "+4915199999999", To: NUM_A }),
    });
    assert.equal(res.status, 200, "Inbound antwortet mit TeXML");
    const texml = await res.text();
    assert.ok(texml.includes(LOCALES.en.budgetExhaustedHangup), `erschoepfte Minuten -> Absage-Ansage budgetExhaustedHangup: ${texml}`);
    assert.match(texml, /<Hangup\/>/, "erschoepfte Minuten -> aufgelegt");
    assert.doesNotMatch(texml, /<Dial\b/, "erschoepfte Minuten -> keine Uebergabe an ElevenLabs");
  } finally {
    await srv.stop();
  }
});

test("resolvePeriodStartIso: persistierter Start hat Vorrang, sonst End-Ableitung, sonst null", () => {
  const startSec = 1_700_000_000;
  const endSec = 1_703_000_000;
  assert.equal(
    resolvePeriodStartIso({ currentPeriodStart: startSec }),
    new Date(startSec * 1000).toISOString(),
    "persistierter Start -> ISO davon",
  );
  assert.equal(
    resolvePeriodStartIso({ currentPeriodStart: startSec, currentPeriodEnd: endSec }),
    new Date(startSec * 1000).toISOString(),
    "Start hat Vorrang vor End (Praezedenz 1 vor 2)",
  );
  assert.equal(
    resolvePeriodStartIso({ currentPeriodEnd: endSec }),
    periodStartFromEnd(endSec).toISOString(),
    "nur End -> abgeleiteter Anker (Bestands-Fallback)",
  );
  assert.equal(
    resolvePeriodStartIso({ currentPeriodStart: 0 }),
    new Date(0).toISOString(),
    "0 ist ein Wert, kein fehlender Anker (!= null, nicht falsy)",
  );
  assert.equal(resolvePeriodStartIso({ currentPeriodStart: null, currentPeriodEnd: null }), null, "beide null -> null");
  assert.equal(resolvePeriodStartIso(), null, "leeres Arg -> null (fail-closed an den Aufrufer)");
});
