import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH } from "../gemeinsam/erfundene-geheimnisse.js";
import { aufbau } from "../helpers/kauf-ohne-anmeldung-zwei-instanzen.js";
import { uhrStellen, uhrVorstellen } from "../helpers/test-uhr.js";

const ZEITGRENZE = { timeout: 180_000 };
const ZEITPUNKT = "2026-03-02T10:00:00.000Z";
const ZWEI_MINUTEN_MS = 120_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNGUELTIG = 400;
const HTTP_ZU_VIELE = 429;
const HTTP_NICHT_VERFUEGBAR = 503;
const JE_SERVER = 10;
const KASSE_OEFFNEN = "/api/self-service/billing/checkout-session";
const KNOPF_DRUECKEN = "/api/self-service/billing/checkout-bereit";
const VORAB_PRUEFEN = "/api/self-service/billing/checkout-pruefung";
const STRIPE_KASSEN = "/v1/checkout/sessions";
const KASSE_GEPRUEFT = { status: HTTP_UNGUELTIG, koerper: { error: "plan_required" } };
const KNOPF_GEPRUEFT = { status: HTTP_UNGUELTIG, koerper: { error: "consent_required" } };
const VORAB_GEPRUEFT = { status: HTTP_UNGUELTIG, koerper: { error: "consent_required" } };
const ABGEWIESEN_FUER_15_MINUTEN = { status: HTTP_ZU_VIELE, koerper: { error: "too_many_requests" }, wartenS: "900" };
const ZAEHLUNG_AUSGEFALLEN = { status: HTTP_NICHT_VERFUEGBAR, koerper: { error: "service unavailable" }, wartenS: "5" };

const SELBSTBEDIENUNG = {
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  STRIPE_PUBLISHABLE_KEY: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
  STRIPE_NUMBER_SETUP_PRICE_ID: "price_test_einrichtung_kasse_grenze",
};

async function rufeKasse(server, { von, pfad = KASSE_OEFFNEN, eingabe = {} }) {
  const antwort = await abrufMitFrist(`${server.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": von },
    body: JSON.stringify(eingabe),
  });
  assert.match(antwort.headers.get("content-type") ?? "", /json/, `POST ${pfad} antwortet mit JSON, bekam Status ${antwort.status}`);
  const wartenS = antwort.headers.get("retry-after");
  return { status: antwort.status, koerper: await antwort.json(), ...(wartenS === null ? {} : { wartenS }) };
}

async function meldeAn(server, von) {
  const antwort = await abrufMitFrist(`${server.localUrl}/auth/login`, { redirect: "manual", headers: { "x-forwarded-for": von } });
  await antwort.arrayBuffer();
  return antwort.status;
}

async function zwanzigVersuche({ a, b }, von) {
  const antworten = [];
  for (let versuch = 0; versuch < JE_SERVER; versuch += 1) antworten.push(await rufeKasse(a, { von }));
  for (let versuch = 0; versuch < JE_SERVER; versuch += 1) antworten.push(await rufeKasse(b, { von, pfad: KNOPF_DRUECKEN }));
  return antworten;
}

test("Kasse für Besucher ohne Anmeldung an zwei Servern mit gemeinsamer Datenbank", ZEITGRENZE, async (t) => {
  const welt = await aufbau(t, SELBSTBEDIENUNG);
  if (!welt) return;
  const { a, b, anbieter, sql } = welt;
  for (const server of [a, b]) await uhrStellen(server, ZEITPUNKT);

  await t.test("Öffnet ein Besucher die Kasse 10-mal an einem Server und drückt 10-mal den Knopf am anderen, weisen ihn danach beide Server für 15 Minuten ab", async () => {
    const besucher = "203.0.113.1";

    const erlaubt = await zwanzigVersuche(welt, besucher);

    assert.deepEqual(erlaubt, [...Array(JE_SERVER).fill(KASSE_GEPRUEFT), ...Array(JE_SERVER).fill(KNOPF_GEPRUEFT)], "die ersten 20 Versuche prüft Hermes");
    assert.deepEqual(await rufeKasse(a, { von: besucher }), ABGEWIESEN_FUER_15_MINUTEN, "der nächste Versuch am ersten Server");
    assert.deepEqual(await rufeKasse(b, { von: besucher, pfad: KNOPF_DRUECKEN }), ABGEWIESEN_FUER_15_MINUTEN, "der nächste Versuch am zweiten Server");
  });

  await t.test("Die Vorprüfung zählt in dieselben 20 Versuche wie Öffnen und Knopf: Danach gibt sie 15 Minuten lang an keinem Server mehr Auskunft, und auch der Knopf ist gesperrt", async () => {
    const besucher = "203.0.113.5";
    const mehrmals = async (anzahl, server, pfad) => {
      const antworten = [];
      for (let versuch = 0; versuch < anzahl; versuch += 1) antworten.push(await rufeKasse(server, { von: besucher, pfad }));
      return antworten;
    };

    assert.deepEqual(await mehrmals(4, a, KASSE_OEFFNEN), Array(4).fill(KASSE_GEPRUEFT), "4-mal öffnen");
    assert.deepEqual(await mehrmals(6, a, VORAB_PRUEFEN), Array(6).fill(VORAB_GEPRUEFT), "6-mal vorab prüfen am ersten Server");
    assert.deepEqual(await mehrmals(6, b, VORAB_PRUEFEN), Array(6).fill(VORAB_GEPRUEFT), "6-mal vorab prüfen am zweiten Server");
    assert.deepEqual(await mehrmals(4, b, KNOPF_DRUECKEN), Array(4).fill(KNOPF_GEPRUEFT), "4-mal den Knopf drücken");

    assert.deepEqual(await rufeKasse(a, { von: besucher, pfad: VORAB_PRUEFEN }), ABGEWIESEN_FUER_15_MINUTEN, "die nächste Vorprüfung am ersten Server");
    assert.deepEqual(await rufeKasse(b, { von: besucher, pfad: VORAB_PRUEFEN }), ABGEWIESEN_FUER_15_MINUTEN, "die nächste Vorprüfung am zweiten Server");
    assert.deepEqual(await rufeKasse(b, { von: besucher, pfad: KNOPF_DRUECKEN }), ABGEWIESEN_FUER_15_MINUTEN, "der nächste Knopfdruck");
  });

  await t.test("Hat ein Besucher seine 20 Versuche verbraucht, kommt ein Besucher mit anderer Adresse an beiden Servern weiter an die Kasse", async () => {
    const andererBesucher = "203.0.113.12";
    await zwanzigVersuche(welt, "203.0.113.11");

    assert.deepEqual(await rufeKasse(a, { von: andererBesucher }), KASSE_GEPRUEFT);
    assert.deepEqual(await rufeKasse(b, { von: andererBesucher, pfad: KNOPF_DRUECKEN }), KNOPF_GEPRUEFT);
  });

  await t.test("Hat ein Besucher seine 20 Versuche an der Kasse verbraucht, kann er sich an beiden Servern noch anmelden", async () => {
    const besucher = "203.0.113.21";
    await zwanzigVersuche(welt, besucher);

    assert.deepEqual([await meldeAn(a, besucher), await meldeAn(b, besucher)], [HTTP_WEITERLEITUNG, HTTP_WEITERLEITUNG]);
  });

  await t.test("Meldet sich zwei Minuten nach den 20 Versuchen eines Besuchers jemand anderes an, bleibt der Besucher an der Kasse gesperrt", async () => {
    const besucher = "203.0.113.31";
    await zwanzigVersuche(welt, besucher);
    for (const server of [a, b]) await uhrVorstellen(server, ZWEI_MINUTEN_MS);

    assert.equal(await meldeAn(a, "203.0.113.32"), HTTP_WEITERLEITUNG, "die Anmeldung des anderen läuft durch");

    const antwort = await rufeKasse(a, { von: besucher });
    assert.equal(antwort.status, HTTP_ZU_VIELE, "der 21. Versuch des Besuchers");
  });

  await t.test("Fällt die Zählung der Versuche in der Datenbank aus, weist Hermes den Besucher an der Kasse mit 503 ab und fragt Stripe nicht", async () => {
    const versuch = { von: "203.0.113.41", eingabe: { plan: "starter", sprache: "de" } };
    const kassenBeiStripe = () => anbieter.aufrufe.filter(({ pfad }) => pfad === STRIPE_KASSEN).length;
    const vorher = await rufeKasse(a, versuch);
    assert.equal(vorher.status, HTTP_OK, "Vorbedingung: mit Zählung öffnet sich die Kasse");
    assert.equal(kassenBeiStripe(), 1, "Vorbedingung: dafür fragt Hermes Stripe einmal");
    await sql("ALTER TABLE login_bremse RENAME TO login_bremse_weg");
    try {
      assert.deepEqual(await rufeKasse(a, versuch), ZAEHLUNG_AUSGEFALLEN);
      assert.equal(kassenBeiStripe(), 1, "ohne Zählung kommt keine Anfrage bei Stripe dazu");
    } finally {
      await sql("ALTER TABLE login_bremse_weg RENAME TO login_bremse");
    }
  });
});
