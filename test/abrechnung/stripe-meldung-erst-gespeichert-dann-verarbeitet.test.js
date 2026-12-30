import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { aboVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ABOS_AUFLISTEN } from "./bezahlseite-ablauf.js";
import { offeneKundenAblauf } from "./offene-kunden-ablauf.js";

const STAND = "/api/self-service/billing/status?sprache=de";
const ANGENOMMEN = Object.freeze({ status: 200 });
const ABGELEHNT = Object.freeze({ status: 503 });
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

const hermes = await starteHermesMitNachbau({ after });
const { arbeiteEingereihteAb, gesperrterKunde, nachbau, sql, stelleNurZu, stelleZu, stripeEreignis, warteschlangeNimmtAn } = hermes;
const { minutenVergehen } = offeneKundenAblauf(hermes);

const aboAngelegt = (name) => stripeEreignis("customer.subscription.created", aboVon(name));

async function kontoVon(kunde) {
  const { status, body } = await kunde.hole(STAND);
  assert.equal(status, 200, `GET ${STAND} antwortet dem Kunden: ${JSON.stringify(body)}`);
  return body.status;
}

test("Stripe hängt beim Lesen der Abos: Die Meldung bekommt trotzdem sofort 200, und der Kunde ist freigeschaltet, sobald Stripe wieder antwortet", ZEITGRENZE, async (t) => {
  const kunde = await gesperrterKunde("stripe_haengt", starterBestand("stripe_haengt"));
  const bisher = (await nachbau.anfragen(ABOS_AUFLISTEN)).length;
  const haenger = await nachbau.bestelle({ ...ABOS_AUFLISTEN, ausbleibt: true, wirkt: "sofort" });
  const liestAbos = nachbau.warteAufAnfragen(t, ABOS_AUFLISTEN, bisher + 1).then(() => "Hermes liest die Abos und hat Stripe noch nicht geantwortet");

  const antwort = stelleNurZu(aboAngelegt("stripe_haengt"));
  assert.deepEqual(await Promise.race([antwort, liestAbos]), ANGENOMMEN);

  const verarbeitung = arbeiteEingereihteAb();
  await liestAbos;
  assert.equal(await kontoVon(kunde), "suspended");
  await nachbau.nimmZurueck(haenger);
  await verarbeitung;
  assert.equal(await kontoVon(kunde), "active");
});

test("Hermes kann die Meldung nicht speichern: Stripe bekommt 503, der Kunde bleibt gesperrt, und die nächste Zustellung schaltet ihn frei", ZEITGRENZE, async (t) => {
  const kunde = await gesperrterKunde("nicht_gespeichert", starterBestand("nicht_gespeichert"));
  const meldung = aboAngelegt("nicht_gespeichert");
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "stripe_kunde_abgleich", bei: "INSERT" });

  assert.deepEqual(await stelleZu(meldung), ABGELEHNT);
  assert.equal(await kontoVon(kunde), "suspended");
  await stoerung.beheben();

  assert.deepEqual(await stelleZu(meldung), ANGENOMMEN);
  assert.equal(await kontoVon(kunde), "active");
});

test("Hermes speichert die Meldung, kann den Kunden aber nicht einreihen: Stripe bekommt 200, und eine Minute später holt Hermes den Kunden nach", ZEITGRENZE, async (t) => {
  t.after(() => warteschlangeNimmtAn(true));
  const kunde = await gesperrterKunde("nicht_eingereiht", starterBestand("nicht_eingereiht"));

  warteschlangeNimmtAn(false);
  assert.deepEqual(await stelleZu(aboAngelegt("nicht_eingereiht")), ANGENOMMEN);
  assert.equal(await kontoVon(kunde), "suspended", "ohne Warteschlange ist der Kunde noch nicht verarbeitet");
  warteschlangeNimmtAn(true);
  await minutenVergehen(1);

  assert.equal(await kontoVon(kunde), "active");
});
