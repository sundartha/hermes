import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { postenZu, STARTER } from "../gemeinsam/stripe-bestand.js";
import { FEHLER_VON_STRIPE, KASSEN_AUFLISTEN } from "./bezahlseite-ablauf.js";
import { FEHLER_VON_WORKOS, MERKMAL_OHNE_KONTO, starteKaufOhneAnmeldung, WORKOS_NUTZER } from "./kauf-ohne-anmeldung-ablauf.js";

const alarmEingang = await starteBetterStackAttrappe();
after(() => alarmEingang.close());

const {
  aboWird, angemeldeterBesucher, kauft, kontenZu, legeKasseAn, legeStripeKundenAn, legeWorkosNutzerAn, meldetSichAn, nachbau, sql,
  stripeMeldetAbo, stripeMeldetKauf, stuendlicherAbgleich,
} = await starteKaufOhneAnmeldung({ after }, { abrechnung: { betterstackAlertUrl: alarmEingang.url } });

const alarmeZu = ({ customer }) => alarmEingang.meldungen.filter(({ text }) => text.includes(customer));

async function alleAnlaesse(kasse) {
  const antworten = [await stripeMeldetKauf(kasse), await stripeMeldetKauf(kasse), await stripeMeldetAbo(kasse)];
  await stuendlicherAbgleich();
  return [...antworten, await stripeMeldetAbo(kasse, "updated")];
}

function genauEinAlarm(kasse, ursache) {
  const alarme = alarmeZu(kasse);
  assert.deepEqual(alarme.map(({ status }) => status), ["alert"], `genau ein Alarm, bekommen: ${JSON.stringify(alarme)}`);
  const [{ text }] = alarme;
  for (const angabe of [ursache, kasse.customer, kasse.subscription]) assert.match(text, new RegExp(`\\b${angabe}\\b`));
  return text;
}

const workosGestoert = () => nachbau.bestelle({ methode: "POST", pfad: WORKOS_NUTZER, ...FEHLER_VON_WORKOS, anzahl: "alle" });

test("Die bezahlte E-Mail gehört einem anderen Konto: Der Betreiber bekommt genau einen Alarm konto_vergeben mit Stripe-Kunde, Abo und Mandant, ohne E-Mail, auch nach Wiederholung, stündlichem Abgleich und Verlängerung", async () => {
  const { kasse } = await kauft("vergeben");
  await angemeldeterBesucher("vergeben");

  assert.deepEqual(await alleAnlaesse(kasse), [200, 200, 200, 200]);

  const text = genauEinAlarm(kasse, "konto_vergeben");
  assert.match(text, new RegExp(`\\b${mandantVon("vergeben")}\\b`));
  assert.doesNotMatch(JSON.stringify(alarmeZu(kasse)), new RegExp(mailadresseVon("vergeben")));
});

for (const { fall, name, ursache, eintreten } of [
  {
    fall: "WorkOS legt den Nutzer nicht an",
    name: "gescheitert",
    ursache: "konto_gescheitert",
    async eintreten() {
      const bestellung = await workosGestoert();
      return () => nachbau.nimmZurueck(bestellung);
    },
  },
  {
    fall: "der Preis des Abos gehört zu keinem Tarif",
    name: "unklar",
    ursache: "abo_unklar",
    async eintreten(kasse) {
      await aboWird(kasse, { items: postenZu({ id: "price_unbekannt" }) });
      return () => aboWird(kasse, { items: postenZu(STARTER) });
    },
  },
]) {
  test(`Bezahlt, aber ${fall}: genau ein Alarm ${ursache}, egal wie oft Stripe etwas zu ihm meldet, und keiner mehr, sobald das Konto entsteht`, async () => {
    const { kasse } = await kauft(name);
    const beheben = await eintreten(kasse);

    assert.deepEqual(await alleAnlaesse(kasse), [200, 200, 200, 200]);
    genauEinAlarm(kasse, ursache);

    await beheben();
    assert.equal(await stripeMeldetKauf(kasse), 200);
    assert.equal((await kontenZu(mailadresseVon(name))).length, 1);
    genauEinAlarm(kasse, ursache);
  });
}

test("Zu den bezahlten Kassen eines Käufers laufen zwei Abos: Hermes legt sich auf keines fest, es entsteht kein Konto, und der Betreiber bekommt den Alarm abo_unklar mit einem der beiden Abos", async () => {
  const { kasse: erste } = await kauft("zwei_abos");
  const offen = await legeKasseAn(erste.customer, MERKMAL_OHNE_KONTO);
  const zweite = await nachbau.bezahleKasse({ kasse: offen.id, email: mailadresseVon("zwei_abos") });

  assert.equal(await stripeMeldetKauf(zweite), 200);

  assert.deepEqual(await kontenZu(mailadresseVon("zwei_abos")), []);
  const [{ text }, ...weitere] = alarmeZu(erste);
  assert.deepEqual(weitere, [], "genau ein Alarm");
  assert.match(text, /\babo_unklar\b/);
  assert.match(text, new RegExp(`\\babo=(${erste.subscription}|${zweite.subscription})\\b`));
});

test("Stripe nennt zum bezahlten Kauf kein Abo: Es entsteht kein Konto, und der Betreiber bekommt genau einen Alarm abo_unklar mit dem Stripe-Kunden und abo=unbekannt", async () => {
  const { kasse } = await kauft("ohne_abo");
  const kassenOhneAbo = { object: "list", data: [{ ...kasse, subscription: null }], has_more: false };
  await nachbau.bestelle({ ...KASSEN_AUFLISTEN, status: 200, inhalt: JSON.stringify(kassenOhneAbo) });

  assert.equal(await stripeMeldetKauf(kasse), 200);

  genauEinAlarm({ customer: kasse.customer, subscription: "abo=unbekannt" }, "abo_unklar");
  assert.deepEqual(await kontenZu(mailadresseVon("ohne_abo")), []);
});

test("Erst ist WorkOS gestört, dann gehört die E-Mail jemand anderem: Für die neue Ursache kommt genau ein weiterer Alarm, als eigener Vorfall", async () => {
  const { kasse } = await kauft("ursache_wechselt");
  const bestellung = await workosGestoert();
  await alleAnlaesse(kasse);
  genauEinAlarm(kasse, "konto_gescheitert");

  await nachbau.nimmZurueck(bestellung);
  await legeWorkosNutzerAn(mailadresseVon("ursache_wechselt"));
  await alleAnlaesse(kasse);

  const [erster, zweiter, ...weitere] = alarmeZu(kasse);
  assert.match(zweiter.text, /\bkonto_vergeben\b/);
  assert.notEqual(zweiter.id, erster.id, "sonst fasst Better Stack beide Ursachen zusammen");
  assert.deepEqual(weitere, []);
});

test("Der Alarm-Eingang nimmt den Alarm nicht an: Stripe bekommt trotzdem 200, und der stündliche Abgleich holt den Alarm genau einmal nach", async () => {
  const { kasse } = await kauft("eingang_gestoert");
  await legeWorkosNutzerAn(mailadresseVon("eingang_gestoert"));
  alarmEingang.antworteMit(500);
  assert.equal(await stripeMeldetKauf(kasse), 200);
  alarmEingang.antworteMit(200);
  const abgelehnt = alarmeZu(kasse).length;

  await stuendlicherAbgleich();
  await alleAnlaesse(kasse);

  assert.deepEqual({ abgelehnt, danach: alarmeZu(kasse).length - abgelehnt }, { abgelehnt: 1, danach: 1 });
});

test("Stripe nimmt den Vermerk über den gesendeten Alarm nicht an: Der Alarm kommt trotzdem, Stripe bekommt 200, und der wiederholte Alarm gehört zum selben Vorfall", async () => {
  const { kasse } = await kauft("vermerk_gestoert");
  await legeWorkosNutzerAn(mailadresseVon("vermerk_gestoert"));
  await nachbau.bestelle({ methode: "POST", pfad: `/v1/checkout/sessions/${kasse.id}`, ...FEHLER_VON_STRIPE });

  assert.equal(await stripeMeldetKauf(kasse), 200);
  genauEinAlarm(kasse, "konto_vergeben");

  assert.equal(await stripeMeldetKauf(kasse), 200);
  const [erster, zweiter] = alarmeZu(kasse).map(({ id }) => id);
  assert.equal(zweiter, erster);
});

test("Der Käufer hat schon einen Mandanten, an dem aber kein Konto mehr hängt: Die Meldungen sind angenommen, und es kommt genau ein Alarm konto_vergeben", async () => {
  const { kasse } = await kauft("mandant_ohne_konto");
  const email = mailadresseVon("mandant_ohne_konto");
  await legeWorkosNutzerAn(email, { external_id: kasse.customer });
  await meldetSichAn(email);
  await sql("DELETE FROM account WHERE email = $1", [email]);

  assert.deepEqual([await stripeMeldetKauf(kasse), await stripeMeldetKauf(kasse)], [200, 200]);

  genauEinAlarm(kasse, "konto_vergeben");
  assert.deepEqual(await kontenZu(email), []);
});

test("Aus dem bezahlten Kauf entsteht das Konto: Es kommt kein Alarm", async () => {
  const { kasse } = await kauft("alles_gut");

  assert.deepEqual(await alleAnlaesse(kasse), [200, 200, 200, 200]);

  assert.equal((await kontenZu(mailadresseVon("alles_gut"))).length, 1);
  assert.deepEqual(alarmeZu(kasse), []);
});

test("Ein angemeldeter Kunde hat bezahlt, aber Hermes kennt seinen Stripe-Kunden nicht: Das ist kein Kauf ohne Konto, und es kommt kein Alarm", async () => {
  const offen = await legeKasseAn(await legeStripeKundenAn(), { "metadata[tenant_ref]": "t_unbekannt" });
  await legeWorkosNutzerAn(mailadresseVon("angemeldet"));
  const kasse = await nachbau.bezahleKasse({ kasse: offen.id, email: mailadresseVon("angemeldet") });

  assert.deepEqual(await alleAnlaesse(kasse), [200, 200, 200, 200]);

  assert.deepEqual(alarmeZu(kasse), []);
});
