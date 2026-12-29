import assert from "node:assert/strict";
import { after, test } from "node:test";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import {
  FOLGEPERIODE,
  PERIODE,
  PLUS,
  PRO,
  STARTER,
  aboVon,
  bestandMitZeitplan,
  kennungenVon,
  kopieVon,
  mitEingerichteterKarte,
  phaseZu,
  postenZu,
  proBestand,
  proMitVorgemerktemStarter,
  starterBestand,
  wechselvorschauVon,
} from "../gemeinsam/stripe-bestand.js";

const STAND = "/api/self-service/billing/subscription";
const VORSCHAU = `${STAND}/upgrade-preview`;
const NACH_OBEN = `${STAND}/upgrade`;
const NACH_UNTEN = `${STAND}/downgrade`;
const BEIM_TARIF_BLEIBEN = `${STAND}/keep-pro`;
const WECHSEL_ABBRECHEN = `${STAND}/abort-upgrade`;
const KARTE_UEBERNEHMEN = "/api/self-service/billing/payment-method/confirm";
const UEBERSICHT = "/api/self-service/state";

const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const KARTE_ABGELEHNT = Object.freeze({ status: 402, body: { error: "payment_failed" } });
const UNGUELTIG = Object.freeze({ status: 400, body: { error: "invalid_body" } });
const abgewiesen = (error) => ({ status: 409, body: { error } });

const { nachbau, angemeldeterKunde, beiStripe, mailsAn, meldeAboAenderung } = await starteHermesMitNachbau({ after });

const PLUS_POSTEN = Object.freeze({ items: postenZu(PLUS) });
const starterMitVorschau = (name, vorschau) => starterBestand(name, { wechselvorschauen: [wechselvorschauVon(name, vorschau)] });
const plusBestand = (name, bestand) => starterBestand(name, { abos: [aboVon(name, PLUS_POSTEN)], ...bestand });
const plusMitVorgemerktemStarter = (name) => bestandMitZeitplan(name, [phaseZu(PLUS, PERIODE), phaseZu(STARTER, FOLGEPERIODE)], PLUS_POSTEN);
const proMitVorgemerktemPlus = (name) => bestandMitZeitplan(name, [phaseZu(PRO, PERIODE), phaseZu(PLUS, FOLGEPERIODE)], { items: postenZu(PRO) });

const starterKunde = (name, vorschau) => angemeldeterKunde(name, starterMitVorschau(name, vorschau), kopieVon(name));
const plusKunde = (name, bestand) => angemeldeterKunde(name, bestand ?? plusBestand(name), kopieVon(name, { planSlug: "plus" }));
const proKunde = (name, bestand) => angemeldeterKunde(name, bestand ?? proBestand(name), kopieVon(name, { planSlug: "business" }));

async function lies(kunde, pfad) {
  const { status, body } = await kunde.hole(pfad);
  assert.equal(status, 200, `GET ${pfad} antwortet dem Kunden, Antwort: ${JSON.stringify(body)}`);
  return body;
}

const zeigeAngebot = async (kunde, tarif) => {
  const { amountCents, creditCents, prorationDate } = await lies(kunde, `${VORSCHAU}?plan=${tarif}`);
  return { amountCents, creditCents, prorationDate };
};

async function standVon(kunde) {
  const { planSlug: tarif, scheduledChange: danach } = (await lies(kunde, STAND)).subscription;
  const { includedMinutes: minuten } = (await lies(kunde, UEBERSICHT)).quota;
  return { tarif, danach, minuten };
}

const STARTER_LAEUFT = Object.freeze({ tarif: "starter", danach: null, minuten: 30 });
const PLUS_LAEUFT = Object.freeze({ tarif: "plus", danach: null, minuten: 60 });
const PRO_LAEUFT = Object.freeze({ tarif: "business", danach: null, minuten: 120 });
const danach = (planSlug) => ({ danach: { planSlug, at: PERIODE.ende } });

async function abgebucht(name) {
  const { rechnungen } = await beiStripe(name);
  return rechnungen.filter(({ id }) => id !== kennungenVon(name).rechnung).map(({ amount_paid: bezahlt }) => bezahlt).filter((betrag) => betrag > 0);
}

const betreffzeilenAn = async (name) => (await mailsAn(name)).map(({ betreff }) => betreff);

async function monatGehtZuEnde(name) {
  await nachbau.wechsleMonat({ abo: kennungenVon(name).abo, jetzt: PERIODE.ende });
  assert.equal((await meldeAboAenderung(name)).status, 200, "Hermes nimmt die Stripe-Meldung an");
}

for (const { fall, name, kundeMit, plan, betrag, danachLaeuft, mail } of [
  { fall: "Starter zu Plus", name: "starter_zu_plus", kundeMit: (name, vorschau) => starterKunde(name, vorschau), plan: PLUS, betrag: 640, danachLaeuft: PLUS_LAEUFT, mail: "You're now on Hermes Plus" },
  { fall: "Plus zu Pro", name: "plus_zu_pro", kundeMit: (name, vorschau) => plusKunde(name, plusBestand(name, { wechselvorschauen: [wechselvorschauVon(name, vorschau)] })), plan: PRO, betrag: 910, danachLaeuft: PRO_LAEUFT, mail: "You're now on Hermes Pro" },
]) {
  test(`${fall}: der Kunde zahlt sofort genau den angezeigten Betrag, bekommt gleich die neuen Minuten und eine Mail`, async () => {
    const kunde = await kundeMit(name, { price: plan.id, total: betrag, amount_due: betrag });
    const { amountCents, ...angebot } = await zeigeAngebot(kunde, danachLaeuft.tarif);
    assert.equal(amountCents, betrag);

    assert.deepEqual(await kunde.sende(NACH_OBEN, { body: { plan: danachLaeuft.tarif, ...angebot } }), ERLEDIGT);

    assert.deepEqual(await standVon(kunde), danachLaeuft);
    assert.deepEqual(await abgebucht(name), [betrag]);
    assert.deepEqual(await betreffzeilenAn(name), [mail]);
  });
}

for (const { fall, name, anlegen, plan, vorher, danachLaeuft, mail } of [
  { fall: "Pro zu Plus", name: "pro_zu_plus", anlegen: proKunde, plan: "plus", vorher: PRO_LAEUFT, danachLaeuft: PLUS_LAEUFT, mail: "You're now on Hermes Plus" },
  { fall: "Plus zu Starter", name: "plus_zu_starter", anlegen: plusKunde, plan: "starter", vorher: PLUS_LAEUFT, danachLaeuft: STARTER_LAEUFT, mail: "You're now on Hermes Starter" },
]) {
  test(`${fall}: bis zum Ende des bezahlten Monats bleiben Tarif und Minuten, danach gilt der kleinere, ohne Abbuchung für den Wechsel, eine Mail kommt erst dann`, async () => {
    const kunde = await anlegen(name);

    assert.deepEqual(await kunde.sende(NACH_UNTEN, { body: { plan } }), ERLEDIGT);
    assert.deepEqual(await standVon(kunde), { ...vorher, ...danach(plan) });
    assert.deepEqual(await abgebucht(name), []);
    assert.deepEqual(await betreffzeilenAn(name), []);

    await monatGehtZuEnde(name);
    assert.deepEqual(await standVon(kunde), danachLaeuft);
    assert.deepEqual(await betreffzeilenAn(name), [mail]);
  });
}

test("Pro mit vorgemerktem Starter, der Kunde nimmt doch Plus: vorgemerkt ist nur noch Plus", async () => {
  const kunde = await proKunde("umentschieden", proMitVorgemerktemStarter("umentschieden"));

  assert.deepEqual(await kunde.sende(NACH_UNTEN, { body: { plan: "plus" } }), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...PRO_LAEUFT, ...danach("plus") });
});

test("Plus mit vorgemerktem Starter, der Kunde bleibt bei Plus: Plus läuft auch nach dem Monatsende weiter", async () => {
  const kunde = await plusKunde("bleibt_plus", plusMitVorgemerktemStarter("bleibt_plus"));

  assert.deepEqual(await kunde.sende(BEIM_TARIF_BLEIBEN, { body: { plan: "plus" } }), ERLEDIGT);
  await monatGehtZuEnde("bleibt_plus");
  assert.deepEqual(await standVon(kunde), PLUS_LAEUFT);
});

test("Plus mit vorgemerktem Starter, ein zweiter Tab bestellt Pro: 409 upgrade_not_possible, keine Abbuchung, und Starter bleibt vorgemerkt", async () => {
  const kunde = await plusKunde("vorgemerkt_zu_pro", plusMitVorgemerktemStarter("vorgemerkt_zu_pro"));
  const vorher = await beiStripe("vorgemerkt_zu_pro");

  assert.deepEqual(await kunde.sende(NACH_OBEN, { body: { plan: "business", prorationDate: Math.floor(jetztMs() / 1000), creditCents: 0 } }), abgewiesen("upgrade_not_possible"));
  assert.deepEqual(await beiStripe("vorgemerkt_zu_pro"), vorher);
});

test("Plus gilt inzwischen, der Kunde klickt im alten Tab auf „Bei Pro bleiben“: 409 already_on_plan statt einer falschen Zusage", async () => {
  const kunde = await plusKunde("zu_spaet");
  assert.deepEqual(await kunde.sende(BEIM_TARIF_BLEIBEN, { body: { plan: "business" } }), abgewiesen("already_on_plan"));
});

test("Pro läuft, ein alter Tab bestellt Plus als Wechsel nach oben: 409 upgrade_not_possible, und bei Stripe bleibt alles, wie es war", async () => {
  const kunde = await proKunde("nach_unten_bestellt");
  const vorher = await beiStripe("nach_unten_bestellt");

  assert.deepEqual(await kunde.sende(NACH_OBEN, { body: { plan: "plus", prorationDate: Math.floor(jetztMs() / 1000), creditCents: 0 } }), abgewiesen("upgrade_not_possible"));
  assert.deepEqual(await beiStripe("nach_unten_bestellt"), vorher);
});

test("Plus, die Karte wird beim Wechsel zu Pro abgelehnt: 402, und Plus läuft mit seinen Minuten weiter", async () => {
  const kunde = await plusKunde("abgelehnt", plusBestand("abgelehnt", { wechselvorschauen: [wechselvorschauVon("abgelehnt", { zahlung: "abgelehnt" })] }));
  const angebot = await zeigeAngebot(kunde, "business");

  assert.deepEqual(await kunde.sende(NACH_OBEN, { body: { plan: "business", ...angebot } }), KARTE_ABGELEHNT);
  assert.deepEqual(await standVon(kunde), PLUS_LAEUFT);
});

test("Starter, die Karte wird für Plus abgelehnt, der Kunde bestellt in derselben Sekunde Pro: das ist ein eigener Auftrag, und Pro ist einmal bezahlt", async () => {
  steuereTestUhr({ art: "anhalten" });
  const kunde = await starterKunde("gleiche_sekunde", { price: PLUS.id, zahlung: "abgelehnt" });
  const plus = await zeigeAngebot(kunde, "plus");
  assert.deepEqual(await kunde.sende(NACH_OBEN, { body: { plan: "plus", ...plus } }), KARTE_ABGELEHNT);

  await nachbau.legeStripeBestandAn({ wechselvorschauen: [wechselvorschauVon("gleiche_sekunde")] });
  const pro = await zeigeAngebot(kunde, "business");
  assert.equal(pro.prorationDate, plus.prorationDate, "Testaufbau: beide Vorschauen stammen aus derselben Sekunde");

  assert.deepEqual(await kunde.sende(NACH_OBEN, { body: { plan: "business", ...pro } }), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), PRO_LAEUFT);
  assert.deepEqual(await abgebucht("gleiche_sekunde"), [297]);
});

test("Plus mit unbezahltem Wechsel zu Pro, der Kunde bricht ihn ab: die Rechnung dafür ist storniert, Plus läuft weiter", async () => {
  const kunde = await plusKunde("abbrechen", plusBestand("abbrechen", { wechselvorschauen: [wechselvorschauVon("abbrechen", { zahlung: "freigabe" })] }));
  const angebot = await zeigeAngebot(kunde, "business");
  assert.equal((await kunde.sende(NACH_OBEN, { body: { plan: "business", ...angebot } })).body.status, "requires_action");

  assert.deepEqual(await kunde.sende(WECHSEL_ABBRECHEN, { body: { plan: "business" } }), ERLEDIGT);
  const { rechnungen } = await beiStripe("abbrechen");
  assert.deepEqual(rechnungen.map(({ status }) => status).toSorted(), ["paid", "void"]);
  assert.deepEqual(await standVon(kunde), PLUS_LAEUFT);
});

test("Plus ist vorgemerkt, der Kunde hinterlegt eine neue Karte: Plus bleibt vorgemerkt und läuft ab dem nächsten Monat über die neue", async () => {
  const kunde = await proKunde("neue_karte", mitEingerichteterKarte("neue_karte", proMitVorgemerktemPlus("neue_karte")));

  assert.deepEqual(await kunde.sende(KARTE_UEBERNEHMEN, { body: { setupIntentId: kennungenVon("neue_karte").einrichtung } }), ERLEDIGT);
  assert.deepEqual(await standVon(kunde), { ...PRO_LAEUFT, ...danach("plus") });

  await monatGehtZuEnde("neue_karte");
  assert.deepEqual(await standVon(kunde), PLUS_LAEUFT);
  assert.equal((await lies(kunde, STAND)).paymentMethod.last4, "5555");
});

for (const { weg, name, anfrage } of [
  { weg: "die Vorschau", name: "ungueltig_vorschau", anfrage: (kunde) => kunde.hole(`${VORSCHAU}?plan=enterprise`) },
  { weg: "das Bleiben", name: "ungueltig_bleiben", anfrage: (kunde) => kunde.sende(BEIM_TARIF_BLEIBEN, { body: { plan: "enterprise" } }) },
  { weg: "das Abbrechen", name: "ungueltig_abbrechen", anfrage: (kunde) => kunde.sende(WECHSEL_ABBRECHEN, { body: { plan: "enterprise" } }) },
]) {
  test(`Ein Tarif, den es nicht gibt, für ${weg}: 400 statt eines geratenen Tarifs`, async () => {
    assert.deepEqual(await anfrage(await plusKunde(name)), UNGUELTIG);
  });
}
