import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { widerrufZustimmung } from "../../src/i18n/eingang.ts";
import { jetztDatum, jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { PAKET_PREISE, PERIODE, PLUS, PRO, STARTER, aboVon, kennungenVon, kopieVon, monatszeile, postenZu, rechnungVon, starterBestand } from "../gemeinsam/stripe-bestand.js";

const { fassung } = widerrufZustimmung("de");
const JETZT_S = Math.floor(jetztMs() / 1000);
const ERSTER_WECHSEL = Object.freeze({ beginn: JETZT_S + 3600, ende: JETZT_S + 2_678_400 });
const ZWEITER_WECHSEL = Object.freeze({ beginn: JETZT_S + 7200, ende: JETZT_S + 2_682_000 });
const MONAT_DANACH = Object.freeze({ beginn: ERSTER_WECHSEL.ende, ende: ERSTER_WECHSEL.ende + 2_678_400 });
const NUTZUNG_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, NULL, $3, $4, 0, $5, false)`;

const { nachbau, angemeldeterKunde, meldeAboAenderung, legeAnrufAn, sql } = await starteHermesMitNachbau({ after });

async function kundeMitStarter(name, felder, periodenbeginn = PERIODE.beginn) {
  const { kunde, karte } = kennungenVon(name);
  const bestand = starterBestand(name, {
    preise: [STARTER, PLUS, PRO, ...Object.values(PAKET_PREISE)],
    zahlungsmittel: [{ id: karte, type: "card", customer: kunde, card: { brand: "visa", exp_month: 12, exp_year: 2031, funding: "credit", last4: "4242" } }],
    rechnungen: [],
    ...felder,
  });
  return angemeldeterKunde(name, bestand, kopieVon(name, { currentPeriodStart: periodenbeginn }));
}

async function kaufe30Minuten(kunde) {
  const { status } = await kunde.sende("/api/self-service/billing/minute-packs", { body: { paket: "medium", auftrag: randomUUID(), sprache: "de", zustimmung: { fassung } } });
  assert.equal(status, 200);
}

const telefoniere = (name, minuten, am = jetztDatum()) => sql(NUTZUNG_SQL, [randomUUID(), mandantVon(name), USAGE_EVENT_KIND.VOICE_MINUTE, minuten, am.toISOString()]);

async function stripeMeldet(name, preis, zeitraum) {
  await nachbau.legeStripeBestandAn({ abos: [aboVon(name, { items: postenZu(preis, zeitraum) })] });
  assert.equal((await meldeAboAenderung(name)).status, 200);
}

async function minutenVon(kunde) {
  const { quota } = (await kunde.hole("/api/self-service/state?sprache=de")).body;
  return { gesamt: quota.includedMinutes, uebrig: quota.remainingMinutes };
}

for (const { fall, name, verbraucht, danach } of [
  { fall: "nichts verbraucht: alle 30 gekauften Minuten kommen mit", name: "nichts", verbraucht: 0, danach: 90 },
  { fall: "die Tarifminuten genau verbraucht: alle 30 gekauften Minuten kommen mit", name: "tarif_leer", verbraucht: 30, danach: 90 },
  { fall: "40 Minuten verbraucht: 20 gekaufte Minuten kommen mit", name: "angebrochen", verbraucht: 40, danach: 80 },
  { fall: "alles verbraucht: es kommt nichts mit", name: "alles_leer", verbraucht: 60, danach: 60 },
  { fall: "mehr verbraucht als erlaubt: der neue Tarif zählt trotzdem voll", name: "ueberzogen", verbraucht: 63, danach: 60 },
]) {
  test(`Starter mit 30 gekauften Minuten wechselt mitten im Monat zu Plus, ${fall}`, async () => {
    const kunde = await kundeMitStarter(name);
    await kaufe30Minuten(kunde);
    await telefoniere(name, verbraucht);

    await stripeMeldet(name, PLUS, ERSTER_WECHSEL);

    assert.deepEqual(await minutenVon(kunde), { gesamt: danach, uebrig: danach });
  });
}

test("Der Kunde wechselt während eines Gesprächs: Die bisher gesprochenen 10 Minuten zählen als verbraucht, 20 gekaufte kommen mit", async () => {
  const kunde = await kundeMitStarter("im_gespraech");
  await kaufe30Minuten(kunde);
  await telefoniere("im_gespraech", 30);
  const abgehoben = new Date(jetztMs() - 570_000).toISOString();
  await legeAnrufAn({ id: "call_im_gespraech", tenantId: mandantVon("im_gespraech"), direction: "outbound", status: "active", from: "+14155550123", to: "+493023125117", startedAt: abgehoben, answeredAt: abgehoben, endedAt: null, maxDurationS: 1800, minutenfaktor: 1 });

  await stripeMeldet("im_gespraech", PLUS, ERSTER_WECHSEL);

  assert.deepEqual(await minutenVon(kunde), { gesamt: 80, uebrig: 80 });
});

test("Meldet Stripe den Wechsel zweimal, zählt der Rest der gekauften Minuten einmal", async () => {
  const kunde = await kundeMitStarter("doppelt");
  await kaufe30Minuten(kunde);

  await stripeMeldet("doppelt", PLUS, ERSTER_WECHSEL);
  await stripeMeldet("doppelt", PLUS, ERSTER_WECHSEL);

  assert.deepEqual(await minutenVon(kunde), { gesamt: 90, uebrig: 90 });
});

test("Ein Kunde wechselt im selben Monat zu Plus und weiter zu Pro: der Rest der gekauften Minuten kommt beide Male mit", async () => {
  const kunde = await kundeMitStarter("zweimal");
  await kaufe30Minuten(kunde);
  await telefoniere("zweimal", 40);
  await stripeMeldet("zweimal", PLUS, ERSTER_WECHSEL);
  await telefoniere("zweimal", 65, new Date((ERSTER_WECHSEL.beginn + 60) * 1000));
  assert.deepEqual(await minutenVon(kunde), { gesamt: 80, uebrig: 15 });

  await stripeMeldet("zweimal", PRO, ZWEITER_WECHSEL);

  assert.deepEqual(await minutenVon(kunde), { gesamt: 135, uebrig: 135 });
});

test("Stripes Meldung zum Wechsel kommt spät, und der Kunde hat im neuen Monat schon 5 Minuten telefoniert: Sie gehen vom neuen Tarif ab, nicht vom mitgenommenen Rest", async () => {
  const kunde = await kundeMitStarter("spaete_meldung");
  await kaufe30Minuten(kunde);
  await telefoniere("spaete_meldung", 40);
  await telefoniere("spaete_meldung", 5, new Date((ERSTER_WECHSEL.beginn + 60) * 1000));

  await stripeMeldet("spaete_meldung", PLUS, ERSTER_WECHSEL);

  assert.deepEqual(await minutenVon(kunde), { gesamt: 80, uebrig: 75 });
});

test("Das Abo endet, und der Kunde schließt im selben Monat ein neues mit Plus ab: Die gekauften Minuten des alten Abos gelten nicht weiter", async () => {
  const kunde = await kundeMitStarter("neues_abo");
  await kaufe30Minuten(kunde);
  const beendet = aboVon("neues_abo", { status: "canceled" });
  const neues = aboVon("neues_abo", { id: "sub_neues_abo_plus", items: postenZu(PLUS, ERSTER_WECHSEL) });
  await nachbau.legeStripeBestandAn({ abos: [beendet, neues] });

  assert.equal((await meldeAboAenderung("neues_abo")).status, 200);

  assert.deepEqual(await minutenVon(kunde), { gesamt: 60, uebrig: 60 });
});

test("Stripe meldet das Abo nach dem Wechsel erneut, während ein Gespräch seit 70 Minuten läuft: Der mitgenommene Rest bleibt gleich", async () => {
  const kunde = await kundeMitStarter("erneut_im_gespraech");
  await kaufe30Minuten(kunde);
  await stripeMeldet("erneut_im_gespraech", PLUS, ERSTER_WECHSEL);
  const abgehoben = new Date(jetztMs() - 4_170_000).toISOString();
  await legeAnrufAn({ id: "call_erneut_im_gespraech", tenantId: mandantVon("erneut_im_gespraech"), direction: "outbound", status: "active", from: "+14155550123", to: "+493023125117", startedAt: abgehoben, answeredAt: abgehoben, endedAt: null, maxDurationS: 5400, minutenfaktor: 1 });

  await stripeMeldet("erneut_im_gespraech", PLUS, ERSTER_WECHSEL);

  assert.equal((await minutenVon(kunde)).gesamt, 90);
});

test("Der mitgenommene Rest verfällt, wenn der Monat nach dem Wechsel endet", async () => {
  const kunde = await kundeMitStarter("verfall");
  await kaufe30Minuten(kunde);
  await stripeMeldet("verfall", PLUS, ERSTER_WECHSEL);

  await stripeMeldet("verfall", PLUS, MONAT_DANACH);

  assert.deepEqual(await minutenVon(kunde), { gesamt: 60, uebrig: 60 });
});

test("Hat der Kunde nur gekaufte Minuten übrig, sind sie beim Abzug vom neuen Preis nicht noch einmal Geld wert", async () => {
  const monat = { beginn: JETZT_S - 864_000, ende: JETZT_S + 1_728_000 };
  const lines = { object: "list", has_more: false, url: "/v1/invoices", data: [monatszeile(STARTER.unit_amount, monat)] };
  const kunde = await kundeMitStarter("kein_geld", {
    abos: [aboVon("kein_geld", { items: postenZu(STARTER, monat) })],
    rechnungen: [rechnungVon("kein_geld", { lines })],
    wechselvorschauen: [{ id: kennungenVon("kein_geld").abo, price: PLUS.id, zahlung: "gelingt" }],
  }, monat.beginn);
  await kaufe30Minuten(kunde);
  await telefoniere("kein_geld", 20);

  const { body: angebot } = await kunde.hole("/api/self-service/billing/subscription/upgrade-preview?plan=plus");

  assert.equal(angebot.creditCents, 166);
});

test("Der Kunde kauft 30 Minuten, verbraucht 40 und wechselt eine Stunde später im Dashboard zu Plus: Von den 40 zählen 30 zum Tarif, also gibt es keinen Abzug vom Preis, und 20 gekaufte Minuten kommen mit", async () => {
  const monat = { beginn: JETZT_S - 864_000, ende: PERIODE.ende };
  const lines = { object: "list", has_more: false, url: "/v1/invoices", data: [monatszeile(STARTER.unit_amount, monat)] };
  const kunde = await kundeMitStarter("dashboard", {
    abos: [aboVon("dashboard", { items: postenZu(STARTER, monat) })],
    rechnungen: [rechnungVon("dashboard", { lines })],
    wechselvorschauen: [{ id: kennungenVon("dashboard").abo, price: PLUS.id, zahlung: "gelingt" }],
  }, monat.beginn);
  steuereTestUhr({ art: "vorstellen", ms: -3_600_000 });
  await kaufe30Minuten(kunde);
  await telefoniere("dashboard", 40);

  const { body: angebot } = await kunde.hole("/api/self-service/billing/subscription/upgrade-preview?plan=plus");
  assert.deepEqual({ abzug: angebot.creditCents, zahlt: angebot.amountCents }, { abzug: 0, zahlt: 1999 });
  const { prorationDate, creditCents } = angebot;
  assert.deepEqual(await kunde.sende("/api/self-service/billing/subscription/upgrade", { body: { plan: "plus", prorationDate, creditCents } }), { status: 200, body: { status: "done" } });

  assert.deepEqual(await minutenVon(kunde), { gesamt: 80, uebrig: 80 });
});
