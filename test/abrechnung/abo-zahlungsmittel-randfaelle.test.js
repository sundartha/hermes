import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import {
  FOLGEPERIODE,
  LAUFENDE_KOPIE,
  MASTERCARD,
  PERIODE,
  PRO,
  STARTER,
  STARTER_MIT_STEUER,
  ZEITPLAN,
  abo,
  mitKunde,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, betreiberLog, pruefeEineZeile } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFRUF, STRIPE_AUFTRAG, STRIPE_ZAHLUNGSAUFRUF, phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { einrichtung } from "../helpers/stripe-zahlungsmittel.js";

const BEGINNEN = "/api/self-service/billing/payment-method";
const UEBERNEHMEN = `${BEGINNEN}/confirm`;
const STAND = "/api/self-service/billing/subscription";

const ERLEDIGT = { status: 200, body: { status: "done" } };
const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };
const EINRICHTUNG = "seti_kunde";
const EINRICHTUNGEN = "/v1/setup_intents";
const NEUE_KARTE = Object.freeze({ id: MASTERCARD.id, type: "card", last4: "5555" });
const MS_PER_S = 1000;
const ZEHN_MINUTEN_S = 600;
const HAENGENDE_ANFRAGE_ABBRECHEN = Object.freeze({ timeout: 15_000 });

const eingerichtet = () => einrichtung({ id: EINRICHTUNG, customer: KUNDE.stripe, status: "succeeded", payment_method: MASTERCARD.id });
const stripeMitAbo = (laufendes = abo(), { objekte = [], ...rest } = {}) =>
  stripeMit({ abos: [laufendes], naechsterBetrag: { [KUNDE.abo]: { amount_due: STARTER_MIT_STEUER }, [ZEITPLAN]: { amount_due: STARTER_MIT_STEUER } }, objekte: [eingerichtet(), ...objekte], ...rest });

const haltUhrAn = (t, jetztS = PERIODE.ende - ZEHN_MINUTEN_S) => t.mock.timers.enable({ apis: ["Date"], now: jetztS * MS_PER_S });
const uebernehme = (h, body = { setupIntentId: EINRICHTUNG }) => h.sende(UEBERNEHMEN, { body });
const kaputt = async () => Response.json({ error: { message: "kaputt" } }, { status: 500 });
const einrichtungenGelesen = (stripe) => stripe.aufrufe.filter(({ name }) => name === STRIPE_ZAHLUNGSAUFRUF.EINRICHTUNG);

async function zeigtKarte(h, mittel) {
  const { status, body } = await h.hole(STAND);
  assert.equal(status, 200, `Antwort: ${JSON.stringify(body)}`);
  assert.deepEqual(body.paymentMethod, mittel, "das Zahlungsmittel im Stand des Abos");
}

test("Beginnen: der Kunde bekommt sofort eine Antwort mit genau dem clientSecret für Stripe.js", HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
  haltUhrAn(t);
  await mitKunde({ stripe: stripeMitAbo() }, async (h) => {
    const { status, body } = await h.sende(BEGINNEN);
    assert.equal(status, 200, `Antwort: ${JSON.stringify(body)}`);
    assert.deepEqual(Object.keys(body), ["clientSecret"]);
  });
});

test("Messwerte: Einrichtung anlegen, Einrichtung lesen und Zahlungsmittel am Abo setzen zählen je einmal unter ihrem Namen", HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
  haltUhrAn(t);
  const vorgaenge = ["abo-zahlungsmittel-setzen", "zahlungsmittel-einrichtung-anlegen", "zahlungsmittel-einrichtung-lesen"];
  const stripe = stripeMitAbo();
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await mitKunde({ stripe }, async (h) => {
      const { status, body } = await h.sende(BEGINNEN);
      assert.equal(status, 200, `Antwort: ${JSON.stringify(body)}`);
      const setupIntentId = stripe.zahlungsmittelEingeben(body.clientSecret, MASTERCARD.id);
      assert.deepEqual(await uebernehme(h, { setupIntentId }), ERLEDIGT);
    });
    await telemetrie.spuele();
    return zaehlerPunkte(exporte);
  });
  assert.deepEqual(
    punkte.filter(({ vorgang }) => vorgaenge.includes(vorgang)),
    vorgaenge.map((vorgang) => ({ anbieter: "stripe", vorgang, ergebnis: "ok", wert: 1 })),
    `der Export enthält: ${JSON.stringify(punkte)}`,
  );
});

for (const { fall, aufruf, schritt, vorgang } of [
  { fall: "beim Anlegen der Einrichtung", aufruf: STRIPE_AUFTRAG.EINRICHTUNG_ANLEGEN, schritt: (h) => h.sende(BEGINNEN), vorgang: "createSetupIntent" },
  { fall: "beim Lesen der Einrichtung", aufruf: STRIPE_ZAHLUNGSAUFRUF.EINRICHTUNG, schritt: (h) => uebernehme(h), vorgang: "retrieveSetupIntent" },
  { fall: "beim Hinterlegen am Abo", aufruf: STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN, schritt: (h) => uebernehme(h), vorgang: "setSubscriptionPaymentMethod" },
]) {
  test(`Zahlungsmittel ändern, Stripe scheitert ${fall} mit HTTP 500: 502, das Log nennt dem Betreiber den Stripe-Aufruf`, HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
    haltUhrAn(t);
    const log = betreiberLog(t);
    await mitKunde({ stripe: stripeMitAbo(abo(), { stoerung: { [aufruf]: kaputt } }) }, async (h) => {
      assert.deepEqual(await schritt(h), NICHT_VERFUEGBAR);
    });
    pruefeEineZeile(log, [vorgang, "HTTP 500"], "der Betreiber sieht, welcher Stripe-Aufruf scheiterte");
  });
}

for (const setupIntentId of ["xseti_abc", "seti_abc/x"]) {
  test(`Übernehmen mit verbogener Kennung ${setupIntentId}: 400, Hermes fragt Stripe nicht nach der Einrichtung`, HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitAbo();
    await mitKunde({ stripe }, async (h) => {
      assert.equal((await uebernehme(h, { setupIntentId })).status, 400);
    });
    assert.deepEqual(stripe.aufrufe.filter(({ pfad }) => pfad.startsWith(EINRICHTUNGEN)), []);
  });
}

test("Übernehmen ohne Kennung: nach der Antwort 400 läuft nichts weiter, kein Protokoll, kein Log, keine Frage an Stripe", HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const stripe = stripeMitAbo();
  await mitKunde({ stripe }, async (h) => {
    assert.equal((await uebernehme(h, {})).status, 400);
    assert.deepEqual(await uebernehme(h), ERLEDIGT, "ein gültiger Auftrag danach, er läuft hinter allem, was der abgewiesene noch täte");
    const eintraege = h.protokoll.filter((zeile) => zeile.includes("outcome="));
    assert.equal(eintraege.length, 1, `nur der gültige Auftrag steht im Protokoll: ${JSON.stringify(h.protokoll)}`);
  });
  assert.equal(einrichtungenGelesen(stripe).length, 1, "nur der gültige Auftrag liest die Einrichtung bei Stripe");
  assert.deepEqual(log.zeilen, []);
});

test("Das Abo ist aktiv, Stripe kann die Liste der Rechnungen gerade nicht liefern: die neue Karte wird trotzdem übernommen", HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
  haltUhrAn(t);
  const stoerung = { [STRIPE_AUFRUF.RECHNUNGEN]: kaputt };
  await mitKunde({ stripe: stripeMitAbo(abo(), { stoerung }) }, async (h) => {
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    delete stoerung[STRIPE_AUFRUF.RECHNUNGEN];
    await zeigtKarte(h, NEUE_KARTE);
  });
});

test("Übernehmen genau in der Sekunde, in der die einzige Phase des Zeitplans am Abo beginnt: die neue Karte gilt, der Zeitplan bleibt unberührt", HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
  haltUhrAn(t, PERIODE.beginn);
  const stripe = stripeMitAbo(abo({ schedule: ZEITPLAN }), { objekte: [zeitplan([phase(STARTER, PERIODE)])] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await uebernehme(h), ERLEDIGT);
    await zeigtKarte(h, NEUE_KARTE);
  });
  assert.deepEqual(stripe.schreibzugriffe().filter(({ name }) => name === STRIPE_AUFTRAG.ZEITPLAN_AENDERN), []);
});

test("Pro mit vorgemerktem Starter, während Hermes die neue Karte hinterlegt, ändert jemand bei Stripe den Zeitplan auf „danach geht Pro weiter“: 409 subscription_unclear, Hermes schreibt den fremden Zeitplan nicht um", HAENGENDE_ANFRAGE_ABBRECHEN, async (t) => {
  haltUhrAn(t);
  const stoerung = {
    [STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN]: async (_adresse, _optionen, antworten) => {
      delete stoerung[STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN];
      const antwort = await antworten();
      stripe.objekt(ZEITPLAN).phases = [phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)];
      return antwort;
    },
  };
  const stripe = stripeMitAbo(abo({ preis: PRO, schedule: ZEITPLAN }), { stoerung, objekte: [zeitplan([phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)])] });
  await mitKunde({ stripe, kopie: { ...LAUFENDE_KOPIE, planSlug: "business" } }, async (h) => {
    assert.deepEqual(await uebernehme(h), { status: 409, body: { error: "subscription_unclear" } });
  });
  assert.deepEqual(stripe.schreibzugriffe().filter(({ name }) => name === STRIPE_AUFTRAG.ZEITPLAN_AENDERN), []);
});
