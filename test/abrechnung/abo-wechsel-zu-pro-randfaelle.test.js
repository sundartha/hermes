import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import {
  FOLGEPERIODE,
  LAUFENDE_KOPIE,
  PERIODE,
  PRO,
  PRO_MIT_STEUER,
  STARTER,
  ZEITPLAN,
  abo,
  mitKunde,
  rechnung,
  stripeMit,
  zeitplan,
} from "../helpers/abo-verwalten-bestand.js";
import { KUNDE, betreiberLog, pruefeEineZeile } from "../helpers/abo-verwalten-server.js";
import { STRIPE_AUFTRAG, STRIPE_ZAHLUNGSAUFRUF, phase } from "../helpers/stripe-mit-gedaechtnis.js";
import { ZAHLUNG } from "../helpers/stripe-wechsel-zahlung.js";

const AUFTRAG = "/api/self-service/billing/subscription/upgrade";
const ERLEDIGT = { status: 200, body: { status: "done" } };
const LAEUFT_NOCH = { status: 200, body: { status: "processing" } };
const ABGELEHNT = { status: 402, body: { error: "payment_failed" } };
const UNKLAR = { status: 409, body: { error: "subscription_unclear" } };
const WECHSEL_ABGELEHNT = { status: 409, body: { error: "upgrade_rejected" } };
const NICHT_VERFUEGBAR = { status: 502, body: { error: "billing_unavailable" } };

const JETZT = 1782907200;
const MS_PER_S = 1000;
const VORIGE_RECHNUNG = "in_voriger_wechsel";
const WECHSELBETRAG = Object.freeze({ total: PRO_MIT_STEUER, amount_due: PRO_MIT_STEUER });

const haltUhrAn = (t) => t.mock.timers.enable({ apis: ["Date"], now: JETZT * MS_PER_S });
const beauftrage = (h, prorationDate = JETZT) => h.sende(AUFTRAG, { body: { prorationDate } });
const stripeMitStarter = ({ felder, ...rest } = {}) => stripeMit({ abos: [abo(felder)], wechselBetrag: WECHSELBETRAG, ...rest });
const auftraegeAnStripe = (stripe) => stripe.schreibzugriffe().map(({ name }) => name);
const antwortet = (status, error) => async () => Response.json({ error }, { status });

function stripeMitOffenemWechsel(versuche) {
  const zahlungen = versuche.map(({ statusDerZahlung }, i) => ({ id: `pi_versuch_${i + 1}`, object: "payment_intent", status: statusDerZahlung }));
  const data = versuche.map(({ statusAnRechnung }, i) => ({
    id: `inpay_versuch_${i + 1}`,
    object: "invoice_payment",
    status: statusAnRechnung,
    payment: { type: "payment_intent", payment_intent: zahlungen[i].id },
  }));
  return stripeMitStarter({
    felder: {
      pending_update: { expires_at: FOLGEPERIODE.beginn, subscription_items: [{ id: "si_kunde", price: PRO.id }] },
      latest_invoice: VORIGE_RECHNUNG,
    },
    rechnungen: [rechnung({ id: VORIGE_RECHNUNG, status: "open", ...WECHSELBETRAG, payments: { object: "list", has_more: false, data } })],
    objekte: zahlungen,
  });
}

test("Wechsel zu Pro, die letzte Monatsrechnung ist bezahlt: der Wechsel geht durch und stellt genau eine Rechnung", async (t) => {
  haltUhrAn(t);
  const bezahlte = rechnung();
  const stripe = stripeMitStarter({ felder: { latest_invoice: bezahlte.id }, rechnungen: [bezahlte] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), ERLEDIGT);
  });
  assert.equal(stripe.wechselrechnungen().length, 1);
});

test("Wechsel zu Pro, die Zahlung des vorigen Versuchs ist abgebrochen: der neue Auftrag geht durch", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitOffenemWechsel([{ statusAnRechnung: "open", statusDerZahlung: "canceled" }]);
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), ERLEDIGT);
  });
  assert.equal(stripe.wechselrechnungen().length, 1);
});

test("Wechsel zu Pro, der erste Zahlungsversuch ist abgebrochen und der zweite läuft: „processing“, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitOffenemWechsel([
    { statusAnRechnung: "canceled", statusDerZahlung: "canceled" },
    { statusAnRechnung: "open", statusDerZahlung: "processing" },
  ]);
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), LAEUFT_NOCH);
  });
  assert.deepEqual(auftraegeAnStripe(stripe), [], "solange eine Zahlung läuft, startet Hermes keine zweite");
});

test("Wechsel zu Pro, Pro gilt schon, aber danach ist ein unbekannter Preis vorgemerkt: 409 subscription_unclear statt Erfolg, bei Stripe ändert sich nichts", async (t) => {
  haltUhrAn(t);
  const unbekannt = { ...STARTER, id: "price_unbekannt" };
  const stripe = stripeMitStarter({
    felder: { preis: PRO, schedule: ZEITPLAN },
    objekte: [unbekannt, zeitplan([phase(PRO, PERIODE), phase(unbekannt, FOLGEPERIODE)])],
  });
  await mitKunde({ stripe, kopie: { ...LAUFENDE_KOPIE, planSlug: "business" } }, async (h) => {
    assert.deepEqual(await beauftrage(h), UNKLAR);
  });
  assert.deepEqual(auftraegeAnStripe(stripe), []);
});

test("Wechsel zu Pro, zur offenen Rechnung gibt es keine Zahlung: 502, bei Stripe ändert sich nichts, das Log nennt die Rechnung", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const stripe = stripeMitOffenemWechsel([]);
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), NICHT_VERFUEGBAR);
  });
  assert.deepEqual(auftraegeAnStripe(stripe), []);
  pruefeEineZeile(log, [VORIGE_RECHNUNG], "der Betreiber findet die Rechnung bei Stripe");
});

test("Stripe nimmt den Wechsel an, das Abo zeigt danach weder Pro noch eine Rechnung: 502, das Log nennt den Grund", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const nimmtAnOhneWirkung = async () => Response.json(abo());
  const stripe = stripeMitStarter({ stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: nimmtAnOhneWirkung } });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), NICHT_VERFUEGBAR);
  });
  pruefeEineZeile(log, ["ohne Rechnung"], "der Betreiber sieht, was fehlt");
});

test("Karte abgelehnt, derselbe Auftrag kommt noch einmal: die Rechnung wird nur einmal storniert, das Log meldet kein gescheitertes Storno", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.ABGELEHNT] });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), ABGELEHNT);
    assert.deepEqual(await beauftrage(h), ABGELEHNT);
  });
  const stornos = auftraegeAnStripe(stripe).filter((name) => name === STRIPE_AUFTRAG.RECHNUNG_STORNIEREN);
  assert.equal(stornos.length, 1, "eine stornierte Rechnung storniert Hermes nicht noch einmal");
  assert.deepEqual(log.zeilenMit("voidInvoice"), []);
});

test("Messwerte: Tarifwechsel und Lesen der Rechnung zählen beim Wechsel zu Pro je einmal unter ihrem Namen", async (t) => {
  haltUhrAn(t);
  const vorgaenge = ["rechnung-lesen", "tarifwechsel"];
  const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.LAEUFT] });
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await beauftrage(h), LAEUFT_NOCH);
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

const KAPUTT = antwortet(500, { message: "kaputt" });
const UNZULAESSIG = Object.freeze({ type: "invalid_request_error", message: "No such price" });

for (const { fall, stoerung, antwort, imLog } of [
  {
    fall: "beim Tarifwechsel mit HTTP 500",
    stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: KAPUTT },
    antwort: NICHT_VERFUEGBAR,
    imLog: ["changeSubscriptionPlan", "HTTP 500"],
  },
  {
    fall: "beim Lesen der Rechnung mit HTTP 500",
    stoerung: { [STRIPE_ZAHLUNGSAUFRUF.RECHNUNG]: KAPUTT },
    antwort: NICHT_VERFUEGBAR,
    imLog: ["retrieveInvoice", "HTTP 500"],
  },
  {
    fall: "beim Tarifwechsel mit HTTP 400 samt Feld und Meldung",
    stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: antwortet(400, { ...UNZULAESSIG, param: "items[0][price]" }) },
    antwort: WECHSEL_ABGELEHNT,
    imLog: ["param=items[0][price] No such price"],
  },
  {
    fall: "beim Tarifwechsel mit HTTP 400 nur mit Meldung",
    stoerung: { [STRIPE_AUFTRAG.TARIF_WECHSELN]: antwortet(400, UNZULAESSIG) },
    antwort: WECHSEL_ABGELEHNT,
    imLog: ["type=invalid_request_error No such price"],
  },
]) {
  test(`Wechsel zu Pro, Stripe scheitert ${fall}: das Log nennt dem Betreiber den Grund`, async (t) => {
    haltUhrAn(t);
    const log = betreiberLog(t);
    const stripe = stripeMitStarter({ zahlungen: [ZAHLUNG.FREIGABE], stoerung });
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await beauftrage(h), antwort);
    });
    pruefeEineZeile(log, imLog, "der Betreiber sieht, was bei Stripe scheiterte");
  });
}

test("Wechsel zu Pro mit ungültiger Eingabe: nach der Antwort 400 läuft kein Auftrag weiter", async (t) => {
  const log = betreiberLog(t);
  const stripe = stripeMitStarter();
  await mitKunde({ stripe }, async (h) => {
    assert.equal((await beauftrage(h, "gestern")).status, 400);
    assert.deepEqual(h.protokoll, [], "ein abgewiesener Auftrag steht nicht im Protokoll");
  });
  assert.deepEqual(stripe.aufrufe.filter(({ pfad }) => pfad.startsWith("/v1/subscriptions")), [], "Hermes liest das Abo nicht");
  assert.deepEqual(log.zeilen, []);
});

for (const liftsCancellation of ["ja", 1, null]) {
  test(`Wechsel zu Pro mit ungültigem liftsCancellation ${JSON.stringify(liftsCancellation)}: 400 invalid_body, nichts wird bestellt`, async (t) => {
    haltUhrAn(t);
    const stripe = stripeMitStarter();
    await mitKunde({ stripe }, async (h) => {
      assert.deepEqual(await h.sende(AUFTRAG, { body: { prorationDate: JETZT, liftsCancellation } }), { status: 400, body: { error: "invalid_body" } });
      assert.deepEqual(h.protokoll, [], "ein abgewiesener Auftrag steht nicht im Protokoll");
    });
    assert.deepEqual(auftraegeAnStripe(stripe), []);
  });
}

test("Pro läuft schon und ist gekündigt, bei Stripe steht das Merkmal des ersten Auftrags „mit Kündigung“, derselbe Auftrag kommt noch einmal: die Kündigung ist weg, Pro läuft weiter", async (t) => {
  haltUhrAn(t);
  const stripe = stripeMitStarter({
    felder: {
      preis: PRO,
      cancel_at_period_end: true,
      cancel_at: PERIODE.ende,
      canceled_at: PERIODE.beginn,
      metadata: { pro_auftrag: `${JETZT}:gekuendigt` },
    },
  });
  await mitKunde({ stripe, kopie: { ...LAUFENDE_KOPIE, planSlug: "business", cancelAtPeriodEnd: true, endetAm: PERIODE.ende } }, async (h) => {
    assert.deepEqual(await beauftrage(h), ERLEDIGT);
    const { status, body } = await h.hole("/api/self-service/billing/subscription");
    assert.equal(status, 200);
    assert.deepEqual(
      { planSlug: body.subscription.planSlug, cancelAt: body.subscription.cancelAt },
      { planSlug: "business", cancelAt: null },
      "Pro läuft ohne Kündigung weiter",
    );
  });
  assert.equal(stripe.objekt(KUNDE.abo).cancel_at_period_end, false, "die Kündigung ist bei Stripe aufgehoben");
});

test("Wechsel zu Pro, Stripe lehnt das Merkmal des Auftrags mit HTTP 500 ab: 502, kein Tarifwechsel, das Log nennt den Vorgang", async (t) => {
  haltUhrAn(t);
  const log = betreiberLog(t);
  const stripe = stripeMitStarter({ stoerung: { [STRIPE_AUFTRAG.ABO_MERKMAL]: KAPUTT } });
  await mitKunde({ stripe }, async (h) => {
    assert.deepEqual(await beauftrage(h), NICHT_VERFUEGBAR);
  });
  assert.deepEqual(auftraegeAnStripe(stripe).filter((name) => name === STRIPE_AUFTRAG.TARIF_WECHSELN), [], "Hermes stellt den Tarif nicht um");
  pruefeEineZeile(log, ["setSubscriptionMetadata", "HTTP 500"], "der Betreiber sieht, welcher Vorgang bei Stripe scheiterte");
});
