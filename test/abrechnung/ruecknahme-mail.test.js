import assert from "node:assert/strict";
import { after, test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { FOLGEPERIODE, GEKUENDIGT, PRO, gekuendigteKopieVon, postenZu, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ANGENOMMEN, KUENDIGUNG, RUECKNAHME, VERTRAG, proAbo, speichernDesAbos, starteMailAblauf, zeileMit } from "./kundenmail-ablauf.js";
import { offeneKundenAblauf } from "./offene-kunden-ablauf.js";

const ABO_LISTE = Object.freeze({ methode: "GET", pfad: "/v1/subscriptions" });
const NAECHSTER_MONAT = Object.freeze({ items: postenZu(PRO, FOLGEPERIODE) });
const IM_NAECHSTEN_MONAT_GEKUENDIGT = Object.freeze({ ...NAECHSTER_MONAT, cancel_at_period_end: true, cancel_at: FOLGEPERIODE.ende, canceled_at: FOLGEPERIODE.beginn });

const hermes = await starteMailAblauf({ after });
const { angemeldeterKunde, betreffeAn, kauft, mailsAn, nachbau, sql, stelleZu, stripeEreignis, stripeMeldet } = hermes;
const { minutenVergehen } = offeneKundenAblauf(hermes);

const bestandskunde = (name, kopie) => angemeldeterKunde(name, starterBestand(name, { abos: [proAbo(name)] }), gekuendigteKopieVon(name, { planSlug: "business", ...kopie }));
const angabenIn = ({ text }) => text.split("\n").filter((zeile) => /^(Tarif|Preis|Nächste Abbuchung):/.test(zeile));

test("Der Kunde kündigt im Kundenportal von Stripe und nimmt es zurück: genau eine Mail bestätigt die Rücknahme mit Tarif, Preis und nächster Abbuchung", async () => {
  await kauft("portal", proAbo("portal"));
  await stripeMeldet(proAbo("portal", GEKUENDIGT));
  assert.deepEqual(await betreffeAn("portal"), [VERTRAG, KUENDIGUNG]);

  await stripeMeldet(proAbo("portal"));
  assert.deepEqual(await betreffeAn("portal"), [VERTRAG, KUENDIGUNG, RUECKNAHME]);
  assert.deepEqual(angabenIn((await mailsAn("portal")).at(-1)), ["Tarif: Hermes Pro", "Preis: 9,99 € im Monat", "Nächste Abbuchung: 01.01.2030"]);
});

test("Der Kunde nimmt die Kündigung zurück, bevor ihre Bestätigung hinausging: er bekommt nur die Rücknahme", async () => {
  await kauft("vor_dem_versand", proAbo("vor_dem_versand"));
  await stripeMeldet(proAbo("vor_dem_versand", GEKUENDIGT));
  await stripeMeldet(proAbo("vor_dem_versand"));

  assert.deepEqual(await betreffeAn("vor_dem_versand"), [VERTRAG, RUECKNAHME]);
});

test("Zweimal gekündigt und zurückgenommen, jede Meldung kommt doppelt: je Schritt genau eine Mail, und die zweite Rücknahme nennt die neue nächste Abbuchung", async () => {
  await kauft("zweimal", proAbo("zweimal"));
  for (const stand of [GEKUENDIGT, {}, IM_NAECHSTEN_MONAT_GEKUENDIGT, NAECHSTER_MONAT]) {
    await stripeMeldet(proAbo("zweimal", stand), { mal: 2 });
    await mailsAn("zweimal");
  }

  assert.deepEqual(await betreffeAn("zweimal"), [VERTRAG, KUENDIGUNG, RUECKNAHME, KUENDIGUNG, RUECKNAHME]);
  const ruecknahmen = (await mailsAn("zweimal")).filter(({ betreff }) => betreff === RUECKNAHME);
  assert.deepEqual(ruecknahmen.flatMap((mail) => zeileMit(mail, "Nächste Abbuchung")), ["Nächste Abbuchung: 01.01.2030", "Nächste Abbuchung: 01.02.2030"]);
});

test("Hermes kannte die Kündigung schon, ohne sie je bestätigt zu haben: nimmt der Kunde sie zurück, bekommt er genau die Rücknahme", async () => {
  await bestandskunde("bestand");
  await stripeMeldet(proAbo("bestand"), { mal: 2 });

  assert.deepEqual(await betreffeAn("bestand"), [RUECKNAHME]);
});

test("Hermes kannte die Kündigung, aber nicht den Tarif: die Rücknahme nennt den Tarif, den Stripe meldet", async () => {
  await bestandskunde("ohne_tarif", { planSlug: null });
  await stripeMeldet(proAbo("ohne_tarif"), { mal: 2 });

  assert.deepEqual(await betreffeAn("ohne_tarif"), [RUECKNAHME]);
  assert.deepEqual(zeileMit((await mailsAn("ohne_tarif"))[0], "Tarif"), ["Tarif: Hermes Pro"]);
});

test("Hermes kennt ein altes, gekündigtes Abo, bei Stripe läuft ein neues: das ist ein neuer Vertrag, keine Rücknahme", async () => {
  await bestandskunde("neues_abo", { subscriptionId: "sub_altes_abo" });
  await stripeMeldet(proAbo("neues_abo"), { mal: 2 });

  assert.deepEqual(await betreffeAn("neues_abo"), [VERTRAG]);
});

async function nimmtBeiAusfallZurueck(t, name) {
  const stoerung = await stoereDatenbank(t, sql, speichernDesAbos(name));
  await nachbau.legeStripeBestandAn({ abos: [proAbo(name)] });
  const meldung = stripeEreignis("customer.subscription.updated", proAbo(name));
  assert.deepEqual(await stelleZu(meldung), ANGENOMMEN);
  await stoerung.beheben();
  await minutenVergehen(1);
}

test("Die Datenbank fällt beim Speichern der Rücknahme aus, Hermes holt sie eine Minute später nach: der Kunde bekommt genau eine Rücknahme", async (t) => {
  await kauft("ausfall", proAbo("ausfall"));
  await stripeMeldet(proAbo("ausfall", GEKUENDIGT));
  assert.deepEqual(await betreffeAn("ausfall"), [VERTRAG, KUENDIGUNG]);

  await nimmtBeiAusfallZurueck(t, "ausfall");
  assert.deepEqual(await betreffeAn("ausfall"), [VERTRAG, KUENDIGUNG, RUECKNAHME]);
});

test("Dasselbe, bevor die Bestätigung der Kündigung hinausging: sie entfällt, der Kunde bekommt nur die Rücknahme", async (t) => {
  await kauft("ausfall_vorher", proAbo("ausfall_vorher"));
  await stripeMeldet(proAbo("ausfall_vorher", GEKUENDIGT));

  await nimmtBeiAusfallZurueck(t, "ausfall_vorher");
  assert.deepEqual(await betreffeAn("ausfall_vorher"), [VERTRAG, RUECKNAHME]);
});

test("Stripe nennt bei der Rücknahme kein Ende des bezahlten Zeitraums: die Mail kommt ohne nächste Abbuchung, statt ein falsches Datum zu nennen", async () => {
  await bestandskunde("ohne_ende");
  const { price, current_period_start } = postenZu(PRO).data[0];
  const abo = proAbo("ohne_ende", { items: { data: [{ price: { ...PRO, id: price }, current_period_start }] } });
  await nachbau.bestelle({ ...ABO_LISTE, status: 200, inhalt: JSON.stringify({ object: "list", data: [abo], has_more: false }) });

  assert.deepEqual(await stelleZu(stripeEreignis("customer.subscription.updated", abo)), ANGENOMMEN);
  assert.deepEqual(await betreffeAn("ohne_ende"), [RUECKNAHME]);
  assert.deepEqual(angabenIn((await mailsAn("ohne_ende"))[0]), ["Tarif: Hermes Pro", "Preis: 9,99 € im Monat"]);
});
