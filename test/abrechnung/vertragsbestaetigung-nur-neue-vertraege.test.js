import assert from "node:assert/strict";
import { test } from "node:test";

import { mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { kopieVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";
import { ANGENOMMEN, VERTRAG, proAbo, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const ZEITGRENZE = { timeout: 180_000 };
const HTTP_FOUND = 302;
const ERSTER_KAUF_S = Date.UTC(2026, 11, 24, 23, 30) / 1000;
const ZWEITER_KAUF_S = Date.UTC(2027, 2, 10, 12, 0) / 1000;
const WEITERE_LAEUFE = 3;
const RUECKKEHR_PFAD = "/api/self-service/billing/return";

const hermes = await starteMailAblauf(dateiKontext());
const { betreffeAn, kauft, mailsAn, nachbau, sql, stelleZu, stripeEreignis, stripeMeldet, stuendlicherAbgleich } = hermes;

const erstesAbo = (name, felder) => starterAbo(name, { created: ERSTER_KAUF_S, start_date: ERSTER_KAUF_S, ...felder });
const angabenIn = ({ text }) => text.split("\n").filter((zeile) => /^(Tarif|Vertragsschluss|Preis|Enthalten):/.test(zeile));

async function kehreZurueck(name) {
  const { cookie } = await hermes.meldetSichNeuAn(name);
  const { status, location } = await request("GET", `${hermes.adresse}${RUECKKEHR_PFAD}?session_id=cs_vertrag&plan=starter`, { cookie });
  assert.equal(status, HTTP_FOUND, "die Rückkehr leitet weiter");
  return location;
}

async function kontoStatus(name) {
  const { rows } = await sql("SELECT status FROM tenant WHERE id = $1", [mandantVon(name)]);
  return rows[0].status;
}

async function vieleLaeufe() {
  for (let lauf = 0; lauf < WEITERE_LAEUFE; lauf += 1) {
    await stuendlicherAbgleich();
    await hermes.versendeKundenmails();
  }
}

const stripeNenntBeimAbgleich = (abo) =>
  nachbau.bestelle({ methode: "GET", pfad: "/v1/events", status: 200, inhalt: JSON.stringify({ object: "list", has_more: false, data: [stripeEreignis("customer.subscription.updated", abo)] }) });

const WEGE_ZUM_AKTIVWERDEN = [
  {
    weg: "über den stündlichen Abgleich",
    name: "abgleich",
    aktivWerden: async (name) => {
      await stripeNenntBeimAbgleich(erstesAbo(name));
      await stuendlicherAbgleich();
    },
  },
  {
    weg: "über die Rückkehr von der Bezahlseite",
    name: "rueckkehr",
    aktivWerden: async (name) => fuehrtAuf(await kehreZurueck(name), mitTarif(ZIEL.FERTIG, "starter"), "die Rückkehr meldet dem Kunden den gelungenen Kauf"),
  },
];

for (const { weg, name, aktivWerden } of WEGE_ZUM_AKTIVWERDEN) {
  test(`Zuerst offene Zahlung, dann gelungen ${weg}: solange die Zahlung offen ist, kommt keine Vertragsbestätigung; mit dem Aktivwerden kommt genau eine`, ZEITGRENZE, async () => {
    await kauft(name, erstesAbo(name, { status: "incomplete" }));
    assert.deepEqual(await betreffeAn(name), [], "solange die erste Zahlung offen ist");

    await nachbau.legeStripeBestandAn({ abos: [erstesAbo(name)] });
    await aktivWerden(name);

    assert.deepEqual(await betreffeAn(name), [VERTRAG]);
    assert.deepEqual(await betreffeAn(name), [VERTRAG], "nach dem nächsten Versandlauf");
    const [mail] = await mailsAn(name);
    assert.ok(angabenIn(mail).includes("Vertragsschluss: 25.12.2026"), `sie nennt das Datum des Kaufs: ${mail.text}`);
    assert.equal(await kontoStatus(name), "active", "das Konto ist frei");
  });
}

test("Erste Zahlung scheitert endgültig (incomplete → incomplete_expired): es kommt nie eine Vertragsbestätigung", ZEITGRENZE, async () => {
  await kauft("verfallen", erstesAbo("verfallen", { status: "incomplete" }));
  await stripeMeldet(erstesAbo("verfallen", { status: "incomplete_expired" }));

  await vieleLaeufe();

  assert.deepEqual(await betreffeAn("verfallen"), []);
});

test("Bestandskunde: ein Abo, das beim Ausrollen schon lief, bekommt auch nach Meldungen, Abgleich, Rückkehr und vielen Läufen keine Vertragsbestätigung", ZEITGRENZE, async () => {
  await hermes.angemeldeterKunde("bestand", starterBestand("bestand", { abos: [erstesAbo("bestand")] }), kopieVon("bestand"));
  await stripeMeldet(erstesAbo("bestand"));
  await kehreZurueck("bestand");

  await vieleLaeufe();

  assert.deepEqual(await betreffeAn("bestand"), []);
});

test("Neuer Vertrag nach Vertragsende: wer nach dem Ende seines Abos ein neues abschließt, bekommt eine zweite Vertragsbestätigung mit dem Datum des neuen Kaufs", ZEITGRENZE, async () => {
  await kauft("neuer_vertrag", erstesAbo("neuer_vertrag"));
  await stripeMeldet(erstesAbo("neuer_vertrag", { status: "canceled", canceled_at: ZWEITER_KAUF_S - 3600, ended_at: ZWEITER_KAUF_S - 3600 }), { art: "deleted" });
  await stripeMeldet(starterAbo("neuer_vertrag", { id: "sub_zweiter_vertrag", created: ZWEITER_KAUF_S, start_date: ZWEITER_KAUF_S }), { art: "created" });

  assert.deepEqual(await betreffeAn("neuer_vertrag"), [VERTRAG, "Dein Abo ist beendet", VERTRAG]);
  const mails = await mailsAn("neuer_vertrag");
  assert.ok(angabenIn(mails[0]).includes("Vertragsschluss: 25.12.2026"), `die erste nennt das Datum des ersten Kaufs: ${mails[0].text}`);
  assert.ok(angabenIn(mails[2]).includes("Vertragsschluss: 10.03.2027"), `die zweite nennt das Datum des neuen Kaufs: ${mails[2].text}`);
});

test("Tarif beim Aktivwerden: wechselt der Kauf, solange die Zahlung offen ist, von Starter auf Pro, nennt die Vertragsbestätigung Pro mit seinem Preis", ZEITGRENZE, async () => {
  await kauft("wird_pro", erstesAbo("wird_pro", { status: "incomplete" }));
  await stripeMeldet(proAbo("wird_pro", { created: ERSTER_KAUF_S, start_date: ERSTER_KAUF_S }));

  assert.deepEqual(await betreffeAn("wird_pro"), [VERTRAG]);
  const [mail] = await mailsAn("wird_pro");
  assert.deepEqual(angabenIn(mail), ["Tarif: Hermes Pro", "Vertragsschluss: 25.12.2026", "Preis: 9,99 € im Monat", "Enthalten: 1 Rufnummer"]);
});

test("Zwei Instanzen: dieselbe Meldung zum Aktivwerden kommt gleichzeitig auf zwei Instanzen an, der stündliche Abgleich läuft mit, dann laufen zwei Versandläufe gleichzeitig: genau eine Mail", ZEITGRENZE, async () => {
  const zweite = await hermes.startetHermes();
  await kauft("zwei_instanzen", erstesAbo("zwei_instanzen", { status: "incomplete" }));
  const bezahlt = erstesAbo("zwei_instanzen");
  await nachbau.legeStripeBestandAn({ abos: [bezahlt] });
  await stripeNenntBeimAbgleich(bezahlt);
  const meldung = stripeEreignis("customer.subscription.updated", bezahlt);

  const [antwortErste, antwortZweite] = await Promise.all([stelleZu(meldung), stelleZu(meldung, { bei: zweite.adresse }), zweite.stuendlicherAbgleich()]);
  assert.deepEqual([antwortErste, antwortZweite], [ANGENOMMEN, ANGENOMMEN], "beide Instanzen nehmen die Meldung an");
  await Promise.all([hermes.versendeKundenmails(), zweite.versendeKundenmails()]);

  assert.deepEqual(await betreffeAn("zwei_instanzen"), [VERTRAG]);
});
