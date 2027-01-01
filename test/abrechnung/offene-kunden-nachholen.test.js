import assert from "node:assert/strict";
import { after, test } from "node:test";

import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { mailadresseVon, NUMMER_BESTELLT } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { postenZu, PRO } from "../gemeinsam/stripe-bestand.js";
import { ABOS_AUFLISTEN, KASSEN_AUFLISTEN } from "./bezahlseite-ablauf.js";
import { FEHLER_VON_WORKOS, starteKaufOhneAnmeldung, WORKOS_NUTZER } from "./kauf-ohne-anmeldung-ablauf.js";
import { offeneKundenAblauf } from "./offene-kunden-ablauf.js";

const MINUTE_MS = 60_000;
const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const AKTIVIERUNG_WARTET = "[Hermes] Aktivierung wartet auf Provisioning: ";

const alarmEingang = await starteBetterStackAttrappe();
after(() => alarmEingang.close());
const abrechnung = { betterstackAlertUrl: alarmEingang.url };

const hermes = await starteKaufOhneAnmeldung({ after }, { abrechnung });
const {
  aboWird, kauft, kauftUndKehrtZurueck, kontenZu, legeStripeKundenAn, mandantenZu, nachbau, sql, startetHermes, stelleZu,
  stripeEreignis, stripeMeldetAbo, stripeMeldetKauf, vermerkeMeldung,
} = hermes;
const { faelltAus, minutenVergehen, zeitVergeht } = offeneKundenAblauf(hermes);

const alleErledigen = (t) => t.after(() => sql("DELETE FROM stripe_kunde_abgleich"));
const alarmeMit = (text) => alarmEingang.meldungen.map((meldung) => meldung.text).filter((zeile) => zeile.includes(text));
const alarmeZu = ({ customer }) => alarmeMit(customer);
const vorfaelleZu = ({ customer }) => new Set(alarmEingang.meldungen.filter(({ text }) => text.includes(customer)).map(({ id }) => id));
const tarifVon = async ({ customer }) => (await mandantenZu(customer)).map(({ stripe_plan_slug: tarif }) => tarif);
const anfragenBeiStripe = async () => (await nachbau.anfragen()).filter(({ pfad }) => pfad.startsWith("/v1/")).length;

async function zustandVon({ customer }) {
  const [mandant] = await mandantenZu(customer);
  return mandant && { status: mandant.status, zustand: mandant.abo_zustand };
}

test("Stripe ist drei Stunden nicht erreichbar, und in der Zeit wechselt ein Kunde auf Pro: Spätestens 17 Minuten nach der Rückkehr von Stripe hat er Pro, ohne neue Meldung", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauftUndKehrtZurueck("ausfall_bestandskunde");
  await aboWird(kasse, { items: postenZu(PRO) });
  const ausfall = await faelltAus(t, ABOS_AUFLISTEN);
  await stripeMeldetAbo(kasse, "updated");
  await minutenVergehen(180);
  assert.deepEqual(await tarifVon(kasse), ["starter"], "während des Ausfalls kann Hermes den Wechsel nicht lesen");

  await ausfall.beheben();
  await minutenVergehen(17);

  assert.deepEqual(await tarifVon(kasse), ["business"]);
});

test("Stripe ist drei Stunden nicht erreichbar, nachdem ein Käufer ohne Konto bezahlt hat: Spätestens 17 Minuten nach der Rückkehr von Stripe hat er genau ein freigeschaltetes Konto, ohne neue Meldung", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("ausfall_kaeufer");
  const ausfall = await faelltAus(t, KASSEN_AUFLISTEN);
  await stripeMeldetKauf(kasse);
  await minutenVergehen(180);
  assert.deepEqual(await kontenZu(mailadresseVon("ausfall_kaeufer")), [], "während des Ausfalls kann kein Konto entstehen");

  await ausfall.beheben();
  await minutenVergehen(17);

  assert.equal((await kontenZu(mailadresseVon("ausfall_kaeufer"))).length, 1);
  assert.deepEqual(await zustandVon(kasse), { status: "active", zustand: "aktiv" });
});

test("Hermes endet, nachdem er die Meldung zu einem Kauf vermerkt hat: Der nächste Start legt das Konto sofort an, ohne auf den Minutentakt zu warten", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("neustart");
  await vermerkeMeldung(kasse.customer);

  const neuerServer = await startetHermes(undefined, abrechnung);
  await neuerServer.arbeiteEingereihteAb();

  assert.deepEqual(await zustandVon(kasse), { status: "active", zustand: "aktiv" });
});

test("Nach fünf Fehlversuchen wartet Hermes eine Viertelstunde, da wird eine neue Meldung für den Kunden vermerkt: Beim nächsten Minutenlauf ist er an der Reihe, ohne den Rest der Pause abzuwarten", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("meldung_in_der_pause");
  const ausfall = await faelltAus(t, KASSEN_AUFLISTEN);
  for (let meldung = 0; meldung < 5; meldung += 1) await stripeMeldetKauf(kasse);
  await ausfall.beheben();
  await minutenVergehen(1);
  assert.equal(await zustandVon(kasse), undefined, "in der Pause gibt es noch kein Konto");

  await vermerkeMeldung(kasse.customer);
  await minutenVergehen(1);

  assert.deepEqual(await zustandVon(kasse), { status: "active", zustand: "aktiv" });
});

test("Während Hermes einen Kunden nachholt und noch Starter liest, wechselt der auf Pro und eine Meldung wird vermerkt: Hermes liest gleich noch einmal, und der Kunde hat Pro", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauftUndKehrtZurueck("meldung_beim_nachholen");
  await vermerkeMeldung(kasse.customer);
  await hermes.reiheOffeneKundenEin();
  const bisher = (await nachbau.anfragen(ABOS_AUFLISTEN)).length;
  const gehalten = await nachbau.bestelle({ ...ABOS_AUFLISTEN, ausbleibt: true, wirkt: "sofort" });
  const nachholen = hermes.arbeiteEingereihteAb();
  await nachbau.warteAufAnfragen(t, ABOS_AUFLISTEN, bisher + 1);
  await aboWird(kasse, { items: postenZu(PRO) });
  await vermerkeMeldung(kasse.customer);

  await nachbau.nimmZurueck(gehalten);
  await nachholen;

  assert.deepEqual(await tarifVon(kasse), ["business"]);
});

test("Die Uhr der Datenbank springt zurück, und die Meldung eines Kunden liegt dadurch eine Stunde in der Zukunft: Hermes liest seine Abos einmal und wartet dann, statt Stripe ohne Pause zu fragen", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauftUndKehrtZurueck("uhr_springt_zurueck");
  await vermerkeMeldung(kasse.customer);
  await sql("UPDATE stripe_kunde_abgleich SET gemeldet_am = clock_timestamp() + interval '1 hour' WHERE kunde = $1", [kasse.customer]);
  await hermes.reiheOffeneKundenEin();
  const bisher = (await nachbau.anfragen(ABOS_AUFLISTEN)).length;

  await Promise.race([hermes.arbeiteEingereihteAb(), nachbau.warteAufAnfragen(t, ABOS_AUFLISTEN, bisher + 2)]);

  assert.equal((await nachbau.anfragen(ABOS_AUFLISTEN)).length - bisher, 1);
});

test("Ein Kunde wechselt auf Pro, und sein früher gespeichertes Abgleich-Ergebnis stammt aus einer anderen Version und ist nicht mehr lesbar: Hermes gleicht ihn trotzdem ab, und er hat nach einer Minute Pro", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauftUndKehrtZurueck("ergebnis_nicht_lesbar");
  await sql("UPDATE stripe_kunde_abgleich SET ergebnis = $2::jsonb WHERE kunde = $1", [kasse.customer, JSON.stringify({ form: "andere Version" })]);
  await aboWird(kasse, { items: postenZu(PRO) });
  await vermerkeMeldung(kasse.customer);

  await minutenVergehen(1);

  assert.deepEqual(await tarifVon(kasse), ["business"]);
});

test("Ein Kunde ist zum Nachholen eingereiht, wird aber vorher durch eine neue Meldung erledigt: Hermes ruft Stripe für ihn nicht noch einmal auf", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("schon_erledigt");
  await vermerkeMeldung(kasse.customer);
  await hermes.reiheOffeneKundenEin();
  assert.equal(await stripeMeldetKauf(kasse), 200);
  const bisher = await anfragenBeiStripe();

  await hermes.arbeiteEingereihteAb();

  assert.equal((await anfragenBeiStripe()) - bisher, 0);
});

test("Stripe meldet einen Kunden, zu dem es bei Hermes keinen Kauf gibt: Hermes sieht einmal nach und fragt danach nicht wieder", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const kunde = await legeStripeKundenAn();
  assert.deepEqual(await stelleZu(stripeEreignis("customer.updated", { object: "customer", id: kunde })), { status: 200 });
  const bisher = await anfragenBeiStripe();

  await minutenVergehen(20);

  assert.equal((await anfragenBeiStripe()) - bisher, 0);
});

test("Ein Kunde scheitert dauerhaft: Nach zwei Stunden fragt Hermes für ihn viermal je Stunde bei Stripe nach, und auch nach zwei Tagen gibt er nicht auf", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("dauerhaft_gescheitert");
  await faelltAus(t, KASSEN_AUFLISTEN);
  await stripeMeldetKauf(kasse);
  await minutenVergehen(120);
  const nachZweiStunden = await anfragenBeiStripe();

  await minutenVergehen(60);
  const nachDreiStunden = await anfragenBeiStripe();
  await zeitVergeht(48 * 60 * MINUTE_MS);
  await minutenVergehen(1);
  const nachZweiTagen = await anfragenBeiStripe();

  assert.deepEqual({ inEinerStunde: nachDreiStunden - nachZweiStunden, nachZweiTagen: nachZweiTagen - nachDreiStunden }, { inEinerStunde: 4, nachZweiTagen: 1 });
});

test("WorkOS legt für einen bezahlten Kauf zwei Stunden lang kein Konto an: Der Alarm konto_gescheitert kommt trotz vieler Versuche nur einmal", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("alarm_einmal_je_ursache");
  await faelltAus(t, { methode: "POST", pfad: WORKOS_NUTZER }, FEHLER_VON_WORKOS);
  await stripeMeldetKauf(kasse);

  await minutenVergehen(120);

  assert.equal(alarmeZu(kasse).filter((text) => text.includes("konto_gescheitert")).length, 1);
});

test("Schon das Lesen der Kassen scheitert, auch bei neuen Meldungen: Nach vier Versuchen ist es still, nach dem fünften bekommt der Betreiber einen Alarm mit der Kundennummer und danach keinen weiteren", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauft("fuenfter_versuch");
  await faelltAus(t, KASSEN_AUFLISTEN);
  for (let meldung = 0; meldung < 4; meldung += 1) await stripeMeldetKauf(kasse);
  await hermes.reiheOffeneKundenEin();
  const nachVier = alarmeZu(kasse).length;

  await stripeMeldetKauf(kasse);
  await minutenVergehen(1);
  const nachFuenf = alarmeZu(kasse).length;
  await stripeMeldetKauf(kasse);
  await minutenVergehen(60);

  assert.deepEqual({ nachVier, nachFuenf, spaeter: alarmeZu(kasse).length }, { nachVier: 0, nachFuenf: 1, spaeter: 1 });
});

test("Ein Kunde ist nach dem Alarm wieder erfolgreich und scheitert später erneut fünfmal: Der Betreiber bekommt einen zweiten Alarm, und der ist ein eigener Vorfall", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const { kasse } = await kauftUndKehrtZurueck("alarm_nach_erfolg");
  const ersterAusfall = await faelltAus(t, ABOS_AUFLISTEN);
  await stripeMeldetAbo(kasse, "updated");
  await minutenVergehen(60);
  await ersterAusfall.beheben();
  await minutenVergehen(17);
  assert.equal(alarmeZu(kasse).length, 1, "ein Alarm für den ersten Ausfall");

  await faelltAus(t, ABOS_AUFLISTEN);
  await stripeMeldetAbo(kasse, "updated");
  await minutenVergehen(60);

  assert.deepEqual({ alarme: alarmeZu(kasse).length, vorfaelle: vorfaelleZu(kasse).size }, { alarme: 2, vorfaelle: 2 });
});

test("Der Alarm-Eingang nimmt den Alarm über einen gescheiterten Kunden nicht an: Hermes sendet ihn beim nächsten Minutenlauf noch einmal und danach nicht mehr", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  t.after(() => alarmEingang.antworteMit(200));
  const { kasse } = await kauft("alarm_nicht_angenommen");
  await faelltAus(t, KASSEN_AUFLISTEN);
  for (let meldung = 0; meldung < 5; meldung += 1) await stripeMeldetKauf(kasse);
  alarmEingang.antworteMit(500);
  await hermes.reiheOffeneKundenEin();
  const abgelehnt = alarmeZu(kasse).length;

  alarmEingang.antworteMit(200);
  await minutenVergehen(30);

  assert.deepEqual({ abgelehnt, danach: alarmeZu(kasse).length - abgelehnt }, { abgelehnt: 1, danach: 1 });
});

test("40 Kunden scheitern in derselben Minute zum fünften Mal: Der Betreiber bekommt einen einzigen Alarm mit dem Wortlaut aus dem Runbook, der Anzahl 40 und einem Kunden als Beispiel", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  await faelltAus(t, KASSEN_AUFLISTEN);
  for (let nummer = 1; nummer <= 40; nummer += 1) await vermerkeMeldung(`cus_sammelalarm_${nummer}`);

  await minutenVergehen(30);

  const alarme = alarmeMit("cus_sammelalarm_");
  assert.equal(alarme.length, 1, `genau ein Alarm, bekommen: ${JSON.stringify(alarme)}`);
  assert.match(alarme[0], /\[stripe-offen\] Stripe-Kunden nach mindestens 5 Versuchen nicht abgeglichen/);
  assert.match(alarme[0], /\b40\b/);
  assert.equal(alarme[0].match(/cus_sammelalarm_\d+/g).length, 1, `ein Kunde als Beispiel: ${alarme[0]}`);
});

test("Der Auftrag für die Nummer eines Käufers lässt sich einmal nicht speichern: Hermes holt es nach, und der Käufer ist eine Minute später freigeschaltet, ohne neue Meldung und ohne Alarm an den Betreiber", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const ablehnungen = [];
  const server = await startetHermes(async () => ablehnungen.shift() ?? NUMMER_BESTELLT, abrechnung);
  const { kasse } = await kauft("auftrag_nicht_gespeichert", { bei: server.adresse });
  ablehnungen.push({ ok: false, fehler: "persist_error" });
  await stelleZu(stripeEreignis("checkout.session.completed", kasse), { bei: server.adresse });
  assert.deepEqual(await zustandVon(kasse), { status: "suspended", zustand: "aktiv" }, "bezahlt, aber noch nicht freigeschaltet");

  await minutenVergehen(1, server);

  assert.deepEqual(await zustandVon(kasse), { status: "active", zustand: "aktiv" });
  const [{ id: mandant }] = await mandantenZu(kasse.customer);
  assert.deepEqual(alarmeMit(`tenant=${mandant} `), []);
});

test("Ein Käufer hat schon so viele Nummern wie erlaubt: Das ist kein Fehler zum Wiederholen, der Alarm „Aktivierung wartet“ kommt einmal, und Hermes versucht es nicht jede Viertelstunde neu", ZEITGRENZE, async (t) => {
  alleErledigen(t);
  const bestelltFuer = [];
  const server = await startetHermes(async (mandant) => {
    bestelltFuer.push(mandant);
    return { ok: false, fehler: "tenant_cap" };
  }, abrechnung);
  const { kasse } = await kauft("nummerngrenze", { bei: server.adresse });
  await stelleZu(stripeEreignis("checkout.session.completed", kasse), { bei: server.adresse });

  await minutenVergehen(60, server);

  await offeneArbeitAbwarten();
  const [{ id: mandant }] = await mandantenZu(kasse.customer);
  assert.deepEqual({ bestellversuche: bestelltFuer.filter((einer) => einer === mandant).length, alarme: alarmeMit(`tenant=${mandant} `) }, { bestellversuche: 1, alarme: [`${AKTIVIERUNG_WARTET}tenant=${mandant} provision=withheld:tenant_cap`] });
});
