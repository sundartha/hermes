import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { PLUS, PRO, STARTER, aboVon, kennungenVon, kopieVon, monatszeile, postenZu, rechnungVon, starterBestand } from "../gemeinsam/stripe-bestand.js";

const STAND = "/api/self-service/billing/subscription";
const VORSCHAU = `${STAND}/upgrade-preview`;
const NACH_OBEN = `${STAND}/upgrade`;
const UEBERSICHT = "/api/self-service/state";
const TAG_S = 86_400;
const ERLEDIGT = Object.freeze({ status: 200, body: { status: "done" } });
const abgewiesen = (error) => ({ status: 409, body: { error } });
const PRO_FUER_36_99 = Object.freeze({ ...PRO, unit_amount: 3699 });

const { nachbau, angemeldeterKunde, beiStripe, sql } = await starteHermesMitNachbau({ after });

const jetztS = () => Math.floor(jetztMs() / 1000);
const zehnTageAlterMonat = () => ({ beginn: jetztS() - 10 * TAG_S, ende: jetztS() + 20 * TAG_S });
const zielpreis = (name, { id: price }, vorgabe) => ({ wechselvorschauen: [{ id: kennungenVon(name).abo, price, ...vorgabe }] });

async function verbrauche(name, minuten, vorS = 3600) {
  await sql(
    `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
     VALUES ($1, $2, NULL, $3, $4, 0, $5, false)`,
    [randomUUID(), mandantVon(name), USAGE_EVENT_KIND.VOICE_MINUTE, minuten, new Date(jetztMs() - vorS * 1000).toISOString()],
  );
}

const anrufSeit = (name, abgehobenVorS) =>
  sql(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at)
     VALUES ($1, $2, $1, 'outbound', 'active', $3, $4)`,
    [randomUUID(), mandantVon(name), new Date(jetztMs() - 120_000).toISOString(), abgehobenVorS === null ? null : new Date(jetztMs() - abgehobenVorS * 1000).toISOString()],
  );

async function starterKunde(name, { monat = zehnTageAlterMonat(), zeile = {}, rechnung = {}, zahlung = "gelingt" } = {}) {
  const lines = { object: "list", has_more: false, url: "/v1/invoices", data: [{ ...monatszeile(STARTER.unit_amount, monat), ...zeile }] };
  const bestand = starterBestand(name, {
    preise: [STARTER, PLUS, PRO_FUER_36_99],
    abos: [aboVon(name, { items: postenZu(STARTER, monat) })],
    rechnungen: [rechnungVon(name, { lines, ...rechnung })],
    ...zielpreis(name, PLUS, { zahlung }),
  });
  return angemeldeterKunde(name, bestand, kopieVon(name, { currentPeriodStart: monat.beginn, currentPeriodEnd: monat.ende }));
}

async function lies(kunde, pfad) {
  const { status, body } = await kunde.hole(pfad);
  assert.equal(status, 200, `GET ${pfad} antwortet dem Kunden, Antwort: ${JSON.stringify(body)}`);
  return body;
}

const zeigeAngebot = (kunde, plan) => lies(kunde, `${VORSCHAU}?plan=${plan}`);
const bestelle = (kunde, plan, { prorationDate, creditCents }) => kunde.sende(NACH_OBEN, { body: { plan, prorationDate, creditCents } });

async function minutenVon(kunde) {
  const { includedMinutes: enthalten, remainingMinutes: uebrig } = (await lies(kunde, UEBERSICHT)).quota;
  return { enthalten, uebrig };
}

async function abgebucht(name) {
  const { rechnungen } = await beiStripe(name);
  return rechnungen.filter(({ id }) => id !== kennungenVon(name).rechnung).map(({ amount_paid: bezahlt }) => bezahlt);
}

for (const { fall, name, verbraucht, zeile, abzug, zahlt } of [
  { fall: "nach 10 von 30 Tagen ohne einen Anruf bekommt er zwei Drittel von 4,99 € abgezogen", name: "zeit_zaehlt", verbraucht: 0, abzug: 333, zahlt: 1666 },
  { fall: "nach 10 von 30 Tagen mit 20 von 30 Minuten bekommt er nur ein Drittel abgezogen", name: "minuten_zaehlen", verbraucht: 20, abzug: 166, zahlt: 1833 },
  { fall: "sind alle 30 Minuten verbraucht, zahlt er den vollen Preis", name: "alles_verbraucht", verbraucht: 30, abzug: 0, zahlt: 1999 },
  { fall: "war der laufende Monat durch einen Gutschein kostenlos, wird nichts abgezogen", name: "gutschein", verbraucht: 0, zeile: { discount_amounts: [{ amount: 499, discount: "di_gutschein" }] }, abzug: 0, zahlt: 1999 },
]) {
  test(`Starter zu Plus für 19,99 €: ${fall}, genau das wird abgebucht, und er hat sofort 60 frische Minuten`, async () => {
    const kunde = await starterKunde(name, { zeile });
    await verbrauche(name, verbraucht);

    const angebot = await zeigeAngebot(kunde, "plus");
    assert.deepEqual({ abzug: angebot.creditCents, zahlt: angebot.amountCents }, { abzug, zahlt });

    assert.deepEqual(await bestelle(kunde, "plus", angebot), ERLEDIGT);
    assert.deepEqual(await abgebucht(name), [zahlt]);
    assert.deepEqual(await minutenVon(kunde), { enthalten: 60, uebrig: 60 });
  });
}

test("30 Minuten aus dem Vormonat zählen nicht mit: nach 10 von 30 Tagen ohne einen Anruf in diesem Monat bleibt es bei zwei Dritteln Abzug", async () => {
  const kunde = await starterKunde("vormonat");
  await verbrauche("vormonat", 30, 11 * TAG_S);

  assert.equal((await zeigeAngebot(kunde, "plus")).creditCents, 333);
});

test("Starter zu Plus am zehnten Tag: der neue Monat beginnt heute und endet nicht mehr mit dem alten", async () => {
  const kunde = await starterKunde("neuer_monat");
  const vorher = jetztS();

  assert.deepEqual(await bestelle(kunde, "plus", await zeigeAngebot(kunde, "plus")), ERLEDIGT);

  const { currentPeriodEnd } = (await lies(kunde, STAND)).subscription;
  const tage = Math.round((currentPeriodEnd - vorher) / TAG_S);
  assert.ok(tage >= 28 && tage <= 31, `der bezahlte Monat endet in 28 bis 31 Tagen, bekam ${tage}`);
});

test("Zwischen Angebot und Klick verbraucht der Kunde 20 Minuten: 409 preview_expired, nichts wird abgebucht, das neue Angebot nennt den kleineren Abzug", async () => {
  const kunde = await starterKunde("anruf_dazwischen");
  const altesAngebot = await zeigeAngebot(kunde, "plus");
  await verbrauche("anruf_dazwischen", 20);

  assert.deepEqual(await bestelle(kunde, "plus", altesAngebot), abgewiesen("preview_expired"));
  assert.deepEqual(await abgebucht("anruf_dazwischen"), []);
  assert.equal((await zeigeAngebot(kunde, "plus")).creditCents, 166);
});

test("Der Kunde schickt einen höheren Abzug, als ihm zusteht: 409 preview_expired, und Starter läuft unverändert weiter", async () => {
  const kunde = await starterKunde("abzug_gefaelscht");
  const angebot = await zeigeAngebot(kunde, "plus");
  const vorher = await beiStripe("abzug_gefaelscht");

  assert.deepEqual(await bestelle(kunde, "plus", { ...angebot, creditCents: 499 }), abgewiesen("preview_expired"));
  assert.deepEqual(await beiStripe("abzug_gefaelscht"), vorher);
});

test("Starter zu Plus und am selben Tag weiter zu Pro: vom Pro-Preis geht der volle Preis von Plus ab, nicht noch einmal der von Starter", async () => {
  const kunde = await starterKunde("zweimal");
  assert.deepEqual(await bestelle(kunde, "plus", await zeigeAngebot(kunde, "plus")), ERLEDIGT);

  await nachbau.legeStripeBestandAn(zielpreis("zweimal", PRO_FUER_36_99));
  const angebot = await zeigeAngebot(kunde, "business");
  assert.deepEqual({ abzug: angebot.creditCents, zahlt: angebot.amountCents }, { abzug: 1999, zahlt: 1700 });

  assert.deepEqual(await bestelle(kunde, "business", angebot), ERLEDIGT);
  assert.deepEqual((await abgebucht("zweimal")).toSorted((a, b) => a - b), [1666, 1700]);
  assert.deepEqual(await minutenVon(kunde), { enthalten: 120, uebrig: 120 });
});

test("Die Karte wird abgelehnt: der alte Monat läuft weiter, mit den Minuten, die noch übrig waren", async () => {
  const monat = zehnTageAlterMonat();
  const kunde = await starterKunde("abgelehnt", { monat, zahlung: "abgelehnt" });
  await verbrauche("abgelehnt", 12);

  const { status } = await bestelle(kunde, "plus", await zeigeAngebot(kunde, "plus"));

  assert.equal(status, 402);
  assert.equal((await lies(kunde, STAND)).subscription.currentPeriodEnd, monat.ende);
  assert.deepEqual(await minutenVon(kunde), { enthalten: 30, uebrig: 18 });
});

async function kundeOhneBezahltenMonat(name) {
  const monat = zehnTageAlterMonat();
  return starterKunde(name, { monat, zeile: { period: { start: monat.beginn - 30 * TAG_S, end: monat.beginn } } });
}

test("Für den laufenden Monat liegt noch keine bezahlte Rechnung vor: 409 upgrade_not_possible statt eines geratenen Abzugs", async () => {
  const kunde = await kundeOhneBezahltenMonat("unbezahlt");

  assert.deepEqual(await kunde.hole(`${VORSCHAU}?plan=plus`), abgewiesen("upgrade_not_possible"));
});

test("Die Rechnung des laufenden Monats ist gestellt, aber noch offen: 409 upgrade_not_possible, denn was nicht bezahlt ist, wird nicht abgezogen", async () => {
  const kunde = await starterKunde("rechnung_offen", { rechnung: { status: "open", amount_remaining: STARTER.unit_amount } });

  assert.deepEqual(await kunde.hole(`${VORSCHAU}?plan=plus`), abgewiesen("upgrade_not_possible"));
});

test("Stripe nennt kein Ende des laufenden Monats: 409 upgrade_not_possible, statt dem Kunden den Abzug still zu streichen", async () => {
  const kunde = await starterKunde("ohne_ende");
  const abo = aboVon("ohne_ende", { items: { data: [{ id: "si_ohne_ende", price: STARTER, current_period_start: zehnTageAlterMonat().beginn }] } });
  await nachbau.bestelle({ methode: "GET", pfad: "/v1/subscriptions", status: 200, inhalt: JSON.stringify({ object: "list", data: [abo], has_more: false }) });

  assert.deepEqual(await kunde.hole(`${VORSCHAU}?plan=plus`), abgewiesen("upgrade_not_possible"));
});

test("Bestellt der Kunde trotzdem, obwohl für den laufenden Monat keine bezahlte Rechnung vorliegt: 409 upgrade_not_possible, nichts wird abgebucht", async () => {
  const kunde = await kundeOhneBezahltenMonat("unbezahlt_bestellt");

  assert.deepEqual(await bestelle(kunde, "plus", { prorationDate: jetztS(), creditCents: 0 }), abgewiesen("upgrade_not_possible"));
  assert.deepEqual(await abgebucht("unbezahlt_bestellt"), []);
});

test("Während der Kunde telefoniert, geht der Wechsel nicht: 409 call_in_progress, nichts wird abgebucht, denn der Rest des Gesprächs zählte sonst in keinem der beiden Monate", async () => {
  const kunde = await starterKunde("telefoniert");
  await anrufSeit("telefoniert", 30);

  assert.deepEqual(await bestelle(kunde, "plus", await zeigeAngebot(kunde, "plus")), abgewiesen("call_in_progress"));
  assert.deepEqual(await abgebucht("telefoniert"), []);
});

test("Es klingelt erst, niemand hat abgehoben: der Wechsel geht, das Gespräch zählt dann im neuen Monat", async () => {
  const kunde = await starterKunde("klingelt");
  await anrufSeit("klingelt", null);

  assert.deepEqual(await bestelle(kunde, "plus", await zeigeAngebot(kunde, "plus")), ERLEDIGT);
  assert.deepEqual(await abgebucht("klingelt"), [1666]);
});
