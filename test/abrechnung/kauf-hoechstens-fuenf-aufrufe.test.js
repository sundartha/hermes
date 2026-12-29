import assert from "node:assert/strict";
import { after, test } from "node:test";

import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { halteDatenbankAn, hermesImSelbenProzess, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { postenZu, PRO } from "../gemeinsam/stripe-bestand.js";
import { ZIEL } from "../helpers/rueckkehr-ziel.js";
import { KASSEN_AUFLISTEN } from "./bezahlseite-ablauf.js";
import { starteKaufOhneAnmeldung } from "./kauf-ohne-anmeldung-ablauf.js";

const ALARM = "[Hermes] Aktivierung wartet auf Provisioning: ";
const MELDUNG_VERMERKEN = Object.freeze({ tabelle: "stripe_kunde_abgleich", bei: "INSERT", wenn: "NEW.gemeldet_am IS NOT NULL" });
const NAME_EINTRAGEN = Object.freeze({ tabelle: "tenant", bei: "UPDATE", wenn: "OLD.owner_name IS DISTINCT FROM NEW.owner_name" });

const {
  aboWird, kauft, kehrtZurueck, kundenbereich, mandantenZu, meldetAn, meldetNichtAn, nachbau,
  sql, stelleZu, stripeEreignis, stripeMeldetAbo, stripeMeldetKauf, weiteresHermes,
} = await starteKaufOhneAnmeldung({ after });

const halte = (t, bestellung) => halteDatenbankAn(t, hermesImSelbenProzess(sql), bestellung);

async function aufrufeBeiStripe() {
  const anfragen = await nachbau.anfragen();
  return anfragen.filter(({ pfad }) => pfad.startsWith("/v1/")).map(({ methode, pfad }) => `${methode} ${pfad}`);
}

async function aufrufeWaehrend(ablauf) {
  const bisher = (await aufrufeBeiStripe()).length;
  const ergebnis = await ablauf();
  return { ergebnis, aufrufe: (await aufrufeBeiStripe()).slice(bisher) };
}

const tarifImKonto = async (sitzung) => (await kundenbereich(sitzung)).subscription.planSlug;

async function haltAntwortZurueck(t, weg) {
  const bisher = (await nachbau.anfragen(weg)).length;
  const bestellung = await nachbau.bestelle({ ...weg, ausbleibt: true, wirkt: "sofort" });
  return {
    gelesen: () => nachbau.warteAufAnfragen(t, weg, bisher + 1),
    antworte: () => nachbau.nimmZurueck(bestellung),
  };
}

test("Der Käufer kommt zurück, bevor Stripe den Kauf meldet: Vom Öffnen der Kasse bis zur Anmeldung ruft Hermes Stripe viermal auf", async () => {
  const { ergebnis: kasse, aufrufe } = await aufrufeWaehrend(async () => {
    const kauf = await kauft("rueckkehr_zuerst");
    meldetAn(await kehrtZurueck(kauf));
    return kauf.kasse.id;
  });

  assert.deepEqual(aufrufe, ["POST /v1/checkout/sessions", `POST /v1/checkout/sessions/${kasse}`, `GET /v1/checkout/sessions/${kasse}`, "GET /v1/checkout/sessions"]);
});

test("Stripe hat den Kauf schon gemeldet, wenn der Käufer zurückkommt: Vom Öffnen der Kasse bis zur Anmeldung ruft Hermes Stripe fünfmal auf", async () => {
  const { ergebnis: kasse, aufrufe } = await aufrufeWaehrend(async () => {
    const kauf = await kauft("meldung_zuerst");
    assert.equal(await stripeMeldetKauf(kauf.kasse), 200);
    meldetAn(await kehrtZurueck(kauf));
    return kauf.kasse.id;
  });

  assert.deepEqual(aufrufe, [
    "POST /v1/checkout/sessions",
    `POST /v1/checkout/sessions/${kasse}`,
    "GET /v1/checkout/sessions",
    `GET /v1/checkout/sessions/${kasse}`,
    "GET /v1/subscriptions",
  ]);
});

test("Hermes hat die Meldung vermerkt, und die Rückkehr des Käufers liest danach sein Abo: Für diese Meldung ruft Hermes Stripe nicht noch einmal auf", async (t) => {
  const kauf = await kauft("rueckkehr_liest_fuer_meldung");
  const vermerkt = await halte(t, MELDUNG_VERMERKEN);
  const meldung = stripeMeldetKauf(kauf.kasse);
  await vermerkt.erreicht(t);
  meldetAn(await kehrtZurueck(kauf));

  const { ergebnis: status, aufrufe } = await aufrufeWaehrend(async () => {
    vermerkt.freigeben();
    return meldung;
  });

  assert.deepEqual({ status, aufrufe }, { status: 200, aufrufe: [] });
});

test("Die Rückkehr legt das Konto an, aber es lässt sich keine Nummer bestellen: Der Betreiber bekommt den Alarm „Aktivierung wartet“ mit der Meldung, auch wenn Hermes dafür nicht mehr bei Stripe liest", async (t) => {
  const alarmeingang = await starteBetterStackAttrappe();
  t.after(() => alarmeingang.close());
  const ohneNummern = await weiteresHermes({ betterstackAlertUrl: alarmeingang.url }, async () => ({ ok: false, fehler: "tenant_cap" }));
  const kauf = await kauft("keine_nummer", { bei: ohneNummern });
  const vermerkt = await halte(t, MELDUNG_VERMERKEN);
  const meldung = stelleZu(stripeEreignis("checkout.session.completed", kauf.kasse), { bei: ohneNummern });
  await vermerkt.erreicht(t);
  await kehrtZurueck(kauf);

  const { aufrufe } = await aufrufeWaehrend(async () => {
    vermerkt.freigeben();
    assert.deepEqual(await meldung, { status: 200 });
  });

  const [{ id: mandant }] = await mandantenZu(kauf.kasse.customer);
  await offeneArbeitAbwarten();
  const alarme = alarmeingang.meldungen.map(({ text }) => text);
  assert.deepEqual({ alarme, aufrufe }, { alarme: [`${ALARM}tenant=${mandant} provision=withheld:tenant_cap`], aufrufe: [] });
});

test("Der Tarif wechselt von Starter auf Pro, während die Rückkehr des Käufers noch Starter liest, und Stripe meldet das: Hermes liest noch einmal, und der Kunde sieht Pro", async (t) => {
  const kauf = await kauft("wechselt_beim_lesen");
  const lesen = await haltAntwortZurueck(t, KASSEN_AUFLISTEN);
  const rueckkehr = kehrtZurueck(kauf);
  await lesen.gelesen();
  await aboWird(kauf.kasse, { items: postenZu(PRO) });
  const vermerkt = await halte(t, MELDUNG_VERMERKEN);
  const meldung = stripeMeldetAbo(kauf.kasse, "updated");
  await vermerkt.erreicht(t);

  await lesen.antworte();
  const sitzung = meldetAn(await rueckkehr);
  vermerkt.freigeben();

  assert.equal(await meldung, 200);
  assert.equal(await tarifImKonto(sitzung), "business");
});

test("Die Rückkehr hat Starter gelesen und das Konto eingetragen, und bevor sie abgleicht, liest eine Meldung schon Pro: Das Konto bleibt bei Pro", async (t) => {
  const kauf = await kauft("neuerer_stand_bleibt");
  const kontoEingetragen = await halte(t, NAME_EINTRAGEN);
  const rueckkehr = kehrtZurueck(kauf);
  await kontoEingetragen.erreicht(t);
  await aboWird(kauf.kasse, { items: postenZu(PRO) });
  assert.equal(await stripeMeldetAbo(kauf.kasse, "updated"), 200);

  kontoEingetragen.freigeben();

  assert.equal(await tarifImKonto(meldetAn(await rueckkehr)), "business");
});

test("Die Rückkehr liest das Abo, kann es aber nicht speichern: Die schon vermerkte Meldung liest noch einmal, und der Käufer ist freigeschaltet", async (t) => {
  const kauf = await kauft("anwenden_scheitert");
  const vermerkt = await halte(t, MELDUNG_VERMERKEN);
  const meldung = stripeMeldetKauf(kauf.kasse);
  await vermerkt.erreicht(t);
  const speichern = await stoereDatenbank(t, sql, { tabelle: "tenant", bei: "UPDATE", wenn: "OLD.abo_zustand IS DISTINCT FROM NEW.abo_zustand" });
  meldetNichtAn(await kehrtZurueck(kauf), ZIEL.GLEICH, "das Abo ist noch nicht gespeichert");
  await speichern.beheben();

  vermerkt.freigeben();

  assert.equal(await meldung, 200);
  const [{ status, abo_zustand: zustand }] = await mandantenZu(kauf.kasse.customer);
  assert.deepEqual({ status, zustand }, { status: "active", zustand: "aktiv" });
});

test("Hermes kann eine Meldung nicht vermerken: Stripe bekommt 503, und die nächste Zustellung wirkt", async (t) => {
  const { kasse } = await kauft("vermerken_scheitert");
  const vermerken = await stoereDatenbank(t, sql, MELDUNG_VERMERKEN);

  assert.equal(await stripeMeldetKauf(kasse), 503);
  await vermerken.beheben();
  assert.equal(await stripeMeldetKauf(kasse), 200);

  const [{ status, abo_zustand: zustand }] = await mandantenZu(kasse.customer);
  assert.deepEqual({ status, zustand }, { status: "active", zustand: "aktiv" });
});
