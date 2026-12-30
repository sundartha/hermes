import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { WORKOS_VERWALTUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { aboVon, kennungenVon, postenZu, STARTER } from "../gemeinsam/stripe-bestand.js";
import { FEHLER_VON_WORKOS, MERKMAL_OHNE_KONTO, starteKaufOhneAnmeldung, WORKOS_NUTZER } from "./kauf-ohne-anmeldung-ablauf.js";
import { offeneKundenAblauf } from "./offene-kunden-ablauf.js";

const NUTZER_ANLEGEN = Object.freeze({ methode: "POST", pfad: WORKOS_NUTZER });

const hermes = await starteKaufOhneAnmeldung({ after });
const {
  aboWird, angemeldeterBesucher, kauft, kontenZu, kundenbereich, legeKasseAn, legeStripeKundenAn, legeWorkosNutzerAn, mailsAn, mandantenZu,
  meldetSichAn, nachbau, neuerBrowser, nummerBestelltFuer, protokoll, sql, stripeMeldetAbo, stripeMeldetKauf, stuendlicherAbgleich, workos,
} = hermes;
const { minutenVergehen } = offeneKundenAblauf(hermes);

const auftraegeAnWorkos = async (name) =>
  (await nachbau.anfragen(NUTZER_ANLEGEN)).map(({ inhalt }) => JSON.parse(inhalt)).filter(({ email }) => email === mailadresseVon(name));

const willkommensmails = async (name) => (await mailsAn(name)).filter(({ betreff }) => /willkommen|welcome/i.test(betreff)).length;

const aboAm = ({ status, abo_zustand: zustand, stripe_plan_slug: tarif, stripe_subscription_id: abo }) => ({ status, zustand, tarif, abo });

async function hatGenauEinKonto(name, { customer, subscription }) {
  const [mandant, ...weitere] = await mandantenZu(customer);
  assert.deepEqual(weitere, [], "genau ein Mandant");
  assert.deepEqual(aboAm(mandant), { status: "active", zustand: "aktiv", tarif: "starter", abo: subscription });
  const { id } = await workos(`/external_id/${customer}`);
  assert.deepEqual(await kontenZu(mailadresseVon(name)), [{ sub: id, mandant: mandant.id }], "das Konto gehört dem WorkOS-Nutzer des Käufers");
  assert.ok(nummerBestelltFuer.includes(mandant.id), "seine Nummer ist bestellt");
  return mandant;
}

async function hatNichtsBekommen(name, { customer }) {
  assert.deepEqual({ mandanten: await mandantenZu(customer), konten: await kontenZu(mailadresseVon(name)) }, { mandanten: [], konten: [] });
}

test("Ein Besucher bezahlt und kommt nicht zurück: Mit der Meldung von Stripe entstehen Konto, Nummer und Willkommensmail auf den angegebenen Namen, und nach der ersten Anmeldung sieht er sein Abo", async () => {
  const { kasse } = await kauft("kommt_nicht_zurueck", { name: "Erika Beispiel", individual_name: "Max Muster" });

  assert.equal(await stripeMeldetKauf(kasse), 200);

  const mandant = await hatGenauEinKonto("kommt_nicht_zurueck", kasse);
  assert.deepEqual([mandant.owner_name, mandant.first_name], ["Max Muster", "Max"]);
  const [{ email_verified: bestaetigt, ...nutzer }, ...weitere] = await auftraegeAnWorkos("kommt_nicht_zurueck");
  assert.deepEqual([nutzer, ...weitere], [{ email: mailadresseVon("kommt_nicht_zurueck"), first_name: "Max", last_name: "Muster", external_id: kasse.customer }]);
  assert.notEqual(bestaetigt, true, "eine nur eingetippte E-Mail gilt nicht als bestätigt");
  assert.equal(await willkommensmails("kommt_nicht_zurueck"), 1);
  const { subscription } = await kundenbereich(await meldetSichAn(mailadresseVon("kommt_nicht_zurueck")));
  assert.deepEqual({ tarif: subscription.planSlug, zustand: subscription.zustand }, { tarif: "starter", zustand: "aktiv" });
});

test("Ein Besucher bezahlt und kommt nicht zurück: Für sein Konto ruft Hermes Stripe nur einmal auf, für die Kassen samt Abo", async () => {
  const aufrufeBeiStripe = async () => (await nachbau.anfragen()).filter(({ pfad }) => pfad.startsWith("/v1/")).map(({ methode, pfad }) => `${methode} ${pfad}`);
  const { kasse } = await kauft("ein_aufruf");
  const bisher = (await aufrufeBeiStripe()).length;

  assert.equal(await stripeMeldetKauf(kasse), 200);

  assert.deepEqual((await aufrufeBeiStripe()).slice(bisher), ["GET /v1/checkout/sessions"]);
  await hatGenauEinKonto("ein_aufruf", kasse);
});

test("Die Meldung von Stripe zum Kauf geht verloren: Der stündliche Abgleich legt das Konto an", async () => {
  const { kasse } = await kauft("meldung_verloren");

  await stuendlicherAbgleich();

  await hatGenauEinKonto("meldung_verloren", kasse);
  assert.equal(await willkommensmails("meldung_verloren"), 1);
});

test("Stripe meldet den Kauf doppelt und danach das Abo: Es bleibt bei einem Konto und einer Willkommensmail", async () => {
  const { kasse } = await kauft("doppelt_gemeldet");

  assert.deepEqual([await stripeMeldetKauf(kasse), await stripeMeldetKauf(kasse), await stripeMeldetAbo(kasse)], [200, 200, 200]);

  await hatGenauEinKonto("doppelt_gemeldet", kasse);
  assert.equal(await willkommensmails("doppelt_gemeldet"), 1);
  assert.equal((await auftraegeAnWorkos("doppelt_gemeldet")).length, 1);
});

test("Stripe meldet ein Abo, bevor die Kasse des Besuchers abgeschlossen ist: Es entsteht noch kein Konto", async () => {
  const { kunde, abo } = kennungenVon("kasse_noch_offen");
  await nachbau.legeStripeBestandAn({ kunden: [{ id: kunde, email: mailadresseVon("kasse_noch_offen") }], abos: [aboVon("kasse_noch_offen")] });
  await legeKasseAn(kunde, MERKMAL_OHNE_KONTO);

  assert.equal(await stripeMeldetAbo({ customer: kunde, subscription: abo }), 200);

  await hatNichtsBekommen("kasse_noch_offen", { customer: kunde });
});

test("Ein angemeldeter Kunde hat bezahlt, aber Hermes kennt seinen Stripe-Kunden nicht: Weder die Meldung noch der stündliche Abgleich legen ein neues Konto an", async () => {
  const kunde = await legeStripeKundenAn();
  const offen = await legeKasseAn(kunde, { "metadata[tenant_ref]": "t_unbekannt" });
  const kasse = await nachbau.bezahleKasse({ kasse: offen.id, email: mailadresseVon("angemeldet_unbekannt") });

  assert.equal(await stripeMeldetKauf(kasse), 200);
  await stuendlicherAbgleich();

  await hatNichtsBekommen("angemeldet_unbekannt", kasse);
  assert.deepEqual(await auftraegeAnWorkos("angemeldet_unbekannt"), []);
});

test("WorkOS antwortet mit 500: Die Meldung ist angenommen, es entsteht nichts Halbes, der Schlüssel steht nicht im Protokoll, und eine Minute später holt Hermes das Konto selbst nach", async (t) => {
  const zeilen = [];
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, (...teile) => zeilen.push(teile.join(" ")));
  const { kasse } = await kauft("workos_gestoert");
  await nachbau.bestelle({ ...NUTZER_ANLEGEN, enthaelt: mailadresseVon("workos_gestoert"), ...FEHLER_VON_WORKOS });

  assert.equal(await stripeMeldetKauf(kasse), 200);
  await hatNichtsBekommen("workos_gestoert", kasse);
  assert.equal([...zeilen, ...protokoll].join("\n").includes(WORKOS_VERWALTUNG_SCHLUESSEL), false);

  await minutenVergehen(1);
  await hatGenauEinKonto("workos_gestoert", kasse);
});

test("WorkOS legt den Nutzer an, aber die Antwort geht verloren: Beim nächsten Versuch benutzt Hermes diesen Nutzer für das Konto", async () => {
  const { kasse } = await kauft("antwort_verloren");
  await nachbau.bestelle({ ...NUTZER_ANLEGEN, enthaelt: mailadresseVon("antwort_verloren"), ...FEHLER_VON_WORKOS, wirkt: "sofort" });

  assert.equal(await stripeMeldetKauf(kasse), 200);
  await hatNichtsBekommen("antwort_verloren", kasse);
  await minutenVergehen(1);

  await hatGenauEinKonto("antwort_verloren", kasse);
});

async function speichernScheitert(t, name) {
  const { kasse } = await kauft(name);
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "account", bei: "INSERT", wenn: `NEW.email = '${mailadresseVon(name)}'` });
  assert.equal(await stripeMeldetKauf(kasse), 200, "die Meldung ist gespeichert, Stripe muss sie nicht erneut zustellen");
  await hatNichtsBekommen(name, kasse);
  await stoerung.beheben();
  return kasse;
}

test("Hermes kann das Konto nicht speichern, nachdem WorkOS den Nutzer angelegt hat: Es bleibt nichts Halbes zurück, und eine Minute später benutzt Hermes denselben Nutzer für das Konto", async (t) => {
  const kasse = await speichernScheitert(t, "speichern_scheitert");

  await minutenVergehen(1);

  await hatGenauEinKonto("speichern_scheitert", kasse);
  assert.equal((await auftraegeAnWorkos("speichern_scheitert")).length, 1);
});

test("Der Käufer meldet sich nach einem gescheiterten Speichern selbst an: Sein Kauf landet in genau dem Konto, das er dabei bekommen hat, ohne zweite Willkommensmail", async (t) => {
  const kasse = await speichernScheitert(t, "meldet_sich_selbst_an");
  await meldetSichAn(mailadresseVon("meldet_sich_selbst_an"));
  const [{ mandant: vorher }] = await kontenZu(mailadresseVon("meldet_sich_selbst_an"));

  await minutenVergehen(1);

  assert.equal((await hatGenauEinKonto("meldet_sich_selbst_an", kasse)).id, vorher);
  assert.equal(await willkommensmails("meldet_sich_selbst_an"), 1);
});

for (const { wem, name, vorbereiten } of [
  { wem: "einem Nutzer, den nur WorkOS kennt", name: "nur_bei_workos", vorbereiten: () => legeWorkosNutzerAn(mailadresseVon("nur_bei_workos")) },
  { wem: "einem Hermes-Konto, das WorkOS nicht kennt", name: "nur_bei_hermes", vorbereiten: () => angemeldeterBesucher("nur_bei_hermes") },
  {
    wem: "einem Hermes-Konto, das WorkOS nicht kennt, während der Käufer dort schon einen Nutzer hat",
    name: "hermes_und_kaeufer",
    async vorbereiten({ customer }) {
      await angemeldeterBesucher("hermes_und_kaeufer");
      await legeWorkosNutzerAn(mailadresseVon("hermes_und_kaeufer"), { external_id: customer });
    },
  },
  {
    wem: "dem Käufer selbst, dessen Konto aber schon einen anderen Stripe-Kunden hat",
    name: "anderer_stripe_kunde",
    async vorbereiten({ customer }) {
      const email = mailadresseVon("anderer_stripe_kunde");
      await legeWorkosNutzerAn(email, { external_id: customer });
      await meldetSichAn(email);
      await sql("UPDATE tenant SET stripe_customer_id = 'cus_schon_da' WHERE id = (SELECT tenant_id FROM account WHERE email = $1)", [email]);
    },
  },
]) {
  test(`Die bezahlte E-Mail gehört ${wem}: Stripe bekommt 200, das Bestehende bleibt, wie es war, und es entsteht kein weiteres Konto, auch nicht bei WorkOS`, async () => {
    const { kasse } = await kauft(name);
    await vorbereiten(kasse);
    const alles = async () => ({
      konten: await kontenZu(mailadresseVon(name)),
      mandanten: (await sql("SELECT * FROM tenant ORDER BY id")).rows,
      beiWorkos: (await workos(`?${new URLSearchParams({ email: mailadresseVon(name) })}`)).data,
      bestellt: [...nummerBestelltFuer],
    });
    const vorher = await alles();

    assert.deepEqual([await stripeMeldetKauf(kasse), await stripeMeldetAbo(kasse)], [200, 200]);

    assert.deepEqual(await alles(), vorher);
  });
}

test("Die bezahlte E-Mail gehört nur zu einem geschlossenen Konto: Der Käufer bekommt ein neues, und das alte bleibt geschlossen", async () => {
  await angemeldeterBesucher("altes_geschlossen");
  await sql("UPDATE tenant SET status = 'closed' WHERE id = $1", [mandantVon("altes_geschlossen")]);
  const { kasse } = await kauft("altes_geschlossen");

  assert.equal(await stripeMeldetKauf(kasse), 200);

  const [neu] = await mandantenZu(kasse.customer);
  assert.equal(neu.status, "active");
  assert.notEqual(neu.id, mandantVon("altes_geschlossen"));
  const { rows } = await sql("SELECT status, stripe_customer_id AS kunde FROM tenant WHERE id = $1", [mandantVon("altes_geschlossen")]);
  assert.deepEqual({ ...rows[0] }, { status: "closed", kunde: null });
});

test("Der Preis des bezahlten Abos gehört zu keinem Tarif: Es entsteht kein Konto, und sobald der Preis stimmt, legt Hermes es beim nächsten Versuch an", async () => {
  const { kasse } = await kauft("preis_unbekannt");
  await aboWird(kasse, { items: postenZu({ id: "price_unbekannt" }) });

  assert.equal(await stripeMeldetKauf(kasse), 200);
  await hatNichtsBekommen("preis_unbekannt", kasse);

  await aboWird(kasse, { items: postenZu(STARTER) });
  await minutenVergehen(1);
  await hatGenauEinKonto("preis_unbekannt", kasse);
});

test("An der bezahlten Kasse fehlt die Zustimmung: Der Käufer bekommt sein Konto trotzdem, denn er hat bezahlt", async () => {
  const { koerper } = await neuerBrowser().oeffneKasse();
  const kasse = await nachbau.bezahleKasse({ kasse: koerper.kasse, email: mailadresseVon("ohne_zustimmung") });

  assert.equal(await stripeMeldetKauf(kasse), 200);

  await hatGenauEinKonto("ohne_zustimmung", kasse);
});

test("Die Zahlung ist nach dem Kauf noch offen: Das Konto gibt es schon, eine Nummer bestellt Hermes noch nicht", async () => {
  const { kasse } = await kauft("zahlung_offen");
  await aboWird(kasse, { status: "incomplete" });

  assert.equal(await stripeMeldetKauf(kasse), 200);

  const [mandant] = await mandantenZu(kasse.customer);
  assert.deepEqual(aboAm(mandant), { status: "suspended", zustand: "zahlung_offen", tarif: "starter", abo: kasse.subscription });
  assert.equal(nummerBestelltFuer.includes(mandant.id), false);
});
