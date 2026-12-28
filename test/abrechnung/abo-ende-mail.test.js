import { test } from "node:test";
import assert from "node:assert/strict";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KAUF, aboAngelegt, aboBeendet, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MINUTE_MS = 60 * 1000;
const NACH_DER_RESERVIERUNG_MS = 5 * MINUTE_MS + 1000;
const UEBER_DIE_STUNDE_MS = 61 * MINUTE_MS;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const ENDE_S = Date.UTC(2027, 0, 24, 10, 0) / 1000;
const ALARM_PRAEFIX = "[Hermes] Kundenmail nicht zugestellt: ";
const BETREFF_DE = "Dein Abo ist beendet";
const BETREFF_EN = "Your subscription has ended";
const ZEILEN_ABO_ENDE = "SELECT * FROM kundenmail WHERE tenant_id = $1 AND anlass = 'abo_ende' ORDER BY id";
const MANDANT_SQL = "SELECT status, suspended_at, number_release_pending FROM tenant WHERE id = $1";

const laufendesPro = (weiteres = {}) => gekauftesAbo({ tarif: "business", abgeschlossen: KAUF_S, ...weiteres });
const beendetesPro = (weiteres = {}) => laufendesPro({ status: "canceled", ended_at: ENDE_S, canceled_at: ENDE_S, ...weiteres });
const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });

function angenommen(antwort, meldung) {
  assert.equal(antwort.status, HTTP_OK, meldung);
}

async function proGekauft(hermes, sprache = "de") {
  const abo = laufendesPro({ sprache });
  hermes.stripeMeldet([abo]);
  angenommen(await hermes.sende(aboAngelegt(abo)), "Testaufbau: der Kauf wird angenommen");
  await hermes.kundenmailLauf();
  assert.equal(hermes.mailsAnKunden().length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");
}

async function stripeBeendet(hermes, abo) {
  hermes.stripeMeldet([abo]);
  angenommen(await hermes.sende(aboBeendet(abo)), "Stripe bekommt 200 auf die Meldung zum Abo-Ende");
}

const mailsNachDemKauf = (hermes) => hermes.mailsAnKunden().slice(1);
async function abfrage({ db }, sql) {
  const { rows } = await db.query(sql, [KAUF.tenant]);
  return rows;
}
const aboEndeZeilen = (hermes) => abfrage(hermes, ZEILEN_ABO_ENDE);
const mandant = async (hermes) => (await abfrage(hermes, MANDANT_SQL))[0];
const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));

for (const { sprache, betreff, vertrag, beendet, datum, saetze } of [
  {
    sprache: "de",
    betreff: BETREFF_DE,
    vertrag: "Vertrag: Hermes Pro",
    beendet: "Beendet am: 24.01.2027",
    datum: "24.01.2027",
    saetze: [
      "Hallo,",
      "dein Vertrag mit Hermes ist zu Ende. Dein Assistent führt keine Anrufe mehr, und es wird nichts mehr abgebucht.",
      "Deine Hermes-Nummer wird freigegeben. Leitest du dein Handy noch auf sie um, schalt die Umleitung jetzt aus: Wähl ##61# oder ändere sie in der Telefon-App.",
      "Du kannst dich weiter anmelden und wieder ein Abo abschließen. Du bekommst dann eine neue Nummer.",
    ],
  },
  {
    sprache: "en",
    betreff: BETREFF_EN,
    vertrag: "Contract: Hermes Pro",
    beendet: "Ended on: 24 Jan 2027",
    datum: "24 Jan 2027",
    saetze: [
      "Hello,",
      "your contract with Hermes has ended. Your assistant no longer makes calls, and nothing more will be charged.",
      "Your Hermes number is being released. If your phone still forwards calls to it, switch the forwarding off now: dial ##61# or change it in your phone app.",
      "You can still sign in and take out a new subscription. You will then get a new number.",
    ],
  },
]) {
  test(`Abo-Ende (${sprache}): Stripe meldet das Ende eines laufenden Pro-Abos, nach dem Versandlauf hat der Kunde genau eine Mail „${betreff}“ mit Vertrag und Enddatum, Büste marcus und ohne Schild`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await proGekauft(hermes, sprache);

      await stripeBeendet(hermes, beendetesPro({ sprache }));
      await hermes.kundenmailLauf();

      const mails = mailsNachDemKauf(hermes);
      assert.equal(mails.length, 1, `nach dem Abo-Ende kommt genau eine Mail; gekommen: ${betreffe(mails)}`);
      const [mail] = mails;
      assert.deepEqual(mail.to, [KAUF.mail], "die Mail geht an die Kontoadresse");
      assert.equal(mail.subject, betreff, "der Betreff sagt, dass das Abo beendet ist");
      assert.ok(mail.text.includes(vertrag), `der Text nennt den Vertrag „${vertrag}“: ${mail.text}`);
      assert.ok(mail.text.split("\n").includes(beendet), `der Text hat die Zeile „${beendet}“, das Enddatum ohne Uhrzeit: ${mail.text}`);
      assert.ok(mail.html, "die Mail geht auch als HTML hinaus");
      assert.ok(mail.html.includes(`>${datum}</td>`), `das HTML nennt das Enddatum „${datum}“ ohne Uhrzeit: ${mail.html}`);
      for (const satz of saetze) {
        assert.ok(mail.text.includes(satz), `der Text enthält „${satz}“: ${mail.text}`);
        assert.ok(mail.html.includes(satz), `das HTML enthält „${satz}“: ${mail.html}`);
      }
      assert.ok(mail.html.includes("bueste-marcus.png"), "das HTML zeigt die Büste marcus");
      assert.ok(!mail.html.includes('class="schild"'), "das HTML hat kein Schild");
    });
  });
}

test("Abo-Ende doppelt gemeldet: dieselbe Meldung zweimal, dazu der stündliche Abgleich und zwei Versandläufe ergeben eine Zeile abo_ende und eine Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    const beendet = beendetesPro();
    hermes.stripeMeldet([beendet]);
    const meldung = aboBeendet(beendet);
    angenommen(await hermes.sende(meldung), "die erste Meldung wird angenommen");
    angenommen(await hermes.sende(meldung), "die wiederholte Meldung wird angenommen");
    await hermes.stuendlicherAbgleich();
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    assert.equal((await aboEndeZeilen(hermes)).length, 1, "genau eine Zeile abo_ende in der Ausgangsliste");
    const mails = mailsNachDemKauf(hermes);
    assert.equal(mails.length, 1, `genau eine Mail zum Abo-Ende; gekommen: ${betreffe(mails)}`);
    assert.equal(mails[0].subject, BETREFF_DE);
  });
});

test("Abo-Ende nach offener Zahlung (active → past_due → canceled): es kommt dieselbe Mail zum Abo-Ende, ohne von Kündigung oder Zahlung zu reden", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    const offen = laufendesPro({ status: "past_due" });
    hermes.stripeMeldet([offen]);
    angenommen(await hermes.sende(aboGeaendert(offen)), "die Meldung zur offenen Zahlung wird angenommen");
    await hermes.kundenmailLauf();
    const vorDemEnde = hermes.mailsAnKunden().length;

    await stripeBeendet(hermes, beendetesPro());
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().slice(vorDemEnde);
    assert.equal(mails.length, 1, `nach dem Ende kommt genau eine Mail; gekommen: ${betreffe(mails)}`);
    const [mail] = mails;
    assert.equal(mail.subject, BETREFF_DE, "es ist die Mail zum Abo-Ende");
    assert.ok(mail.text.includes("Vertrag: Hermes Pro"), "sie nennt den Vertrag");
    assert.ok(mail.text.includes("Beendet am: 24.01.2027"), "sie nennt das Enddatum");
    for (const wort of ["Kündigung", "Zahlung"]) {
      assert.ok(!`${mail.subject}\n${mail.text}`.includes(wort), `die Mail redet nicht von „${wort}“: ${mail.text}`);
    }
  });
});

for (const { fall, kopie } of [
  { fall: "die Kopie ist schon beendet", kopie: { zustand: "beendet", subscriptionId: KAUF.abo, planSlug: "business" } },
  { fall: "die Kopie hat keinen Zustand", kopie: { subscriptionId: KAUF.abo, planSlug: "business" } },
]) {
  test(`Bestandskunde beim Ausrollen, ${fall}: Meldung und stündlicher Abgleich zum beendeten Abo lösen keine Mail aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await hermes.anmelden();
      await hermes.store.setTenantSubscription(KAUF.tenant, kopie);
      const beendet = beendetesPro();
      hermes.stripeMeldet([beendet]);
      angenommen(await hermes.sende(aboBeendet(beendet)), "die Meldung wird angenommen");
      await hermes.stuendlicherAbgleich();
      await hermes.kundenmailLauf();
      await hermes.kundenmailLauf();

      assert.equal(hermes.mailsAnKunden().length, 0, `der Bestandskunde bekommt keine Mail; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
      assert.equal((await aboEndeZeilen(hermes)).length, 0, "es liegt keine Zeile abo_ende in der Ausgangsliste");
    });
  });
}

async function pruefeSperreUndNummernfreigabe(hermes) {
  const { status, suspended_at: gesperrtSeit, number_release_pending: nummerOffen } = await mandant(hermes);
  assert.equal(status, "suspended", "das Konto ist gesperrt");
  assert.ok(gesperrtSeit, "der Zeitpunkt der Sperre ist gesetzt");
  assert.equal(nummerOffen, true, "die Freigabe der Nummer ist vermerkt");
}

test("Abo-Ende, Brevo antwortet 500: der Mandant ist trotzdem gesperrt, die Nummernfreigabe ist vermerkt, und der nächste Lauf nach der Störung schickt die Mail genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    hermes.anbieter.brevoScheitert("serverfehler");

    await stripeBeendet(hermes, beendetesPro());
    await pruefeSperreUndNummernfreigabe(hermes);

    await hermes.kundenmailLaufOhneWarten();
    assert.equal(mailsNachDemKauf(hermes).length, 0, "Testaufbau: während der Störung kommt keine Mail an");

    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();

    const mails = mailsNachDemKauf(hermes);
    assert.equal(mails.length, 1, `nach der Störung kommt die Mail zum Abo-Ende genau einmal; gekommen: ${betreffe(mails)}`);
    assert.equal(mails[0].subject, BETREFF_DE);
  });
});

test("Abo-Ende ohne Konto: der Mandant ist trotzdem gesperrt, und die Nummernfreigabe ist vermerkt", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await hermes.kontoAdresseEntfernen();

    await stripeBeendet(hermes, beendetesPro());

    await pruefeSperreUndNummernfreigabe(hermes);
  });
});

test("Alarm: eine Mail zum Abo-Ende, die über eine Stunde liegen bleibt, löst genau einen Alarm „Kundenmail nicht zugestellt“ mit anlass=abo_ende aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    hermes.anbieter.brevoScheitert(...Array.from({ length: 40 }, () => "serverfehler"));
    await stripeBeendet(hermes, beendetesPro());
    await hermes.kundenmailLaufOhneWarten();

    vorstellen(UEBER_DIE_STUNDE_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();

    const alarme = hermes.alarme.filter((alarm) => String(alarm.prefix ?? "") === ALARM_PRAEFIX);
    assert.equal(alarme.length, 1, `genau ein Alarm mit dem Präfix „${ALARM_PRAEFIX}“; alle Alarme: ${JSON.stringify(hermes.alarme)}`);
    const [{ id }] = await aboEndeZeilen(hermes);
    assert.ok(String(alarme[0].detail).includes(`id=${id}`), `der Alarm nennt die Zeile: ${alarme[0].detail}`);
    assert.ok(String(alarme[0].detail).includes("anlass=abo_ende"), `der Alarm nennt den Anlass abo_ende: ${alarme[0].detail}`);
    assert.ok(!String(alarme[0].detail).includes(KAUF.mail), "der Alarm nennt die Adresse nicht");
  });
});

for (const status of ["incomplete_expired", "canceled"]) {
  test(`Nie gelaufen: ein erstes Abo bleibt incomplete und endet dann mit ${status}; es kommt keine Mail und keine Zeile abo_ende, der Mandant ist gesperrt`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      const offen = laufendesPro({ status: "incomplete" });
      hermes.stripeMeldet([offen]);
      angenommen(await hermes.sende(aboAngelegt(offen)), "der Kauf mit offener Zahlung wird angenommen");
      await hermes.kundenmailLauf();
      assert.equal(hermes.mailsAnKunden().length, 0, "Testaufbau: solange die erste Zahlung offen ist, kommt keine Mail");

      await stripeBeendet(hermes, beendetesPro({ status }));
      await hermes.stuendlicherAbgleich();
      await hermes.kundenmailLauf();
      await hermes.kundenmailLauf();

      assert.equal(hermes.mailsAnKunden().length, 0, `zu einem Abo, das nie lief, kommt keine Mail; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
      assert.equal((await aboEndeZeilen(hermes)).length, 0, "es liegt keine Zeile abo_ende in der Ausgangsliste");
      const { status: kontoStatus, suspended_at: gesperrtSeit } = await mandant(hermes);
      assert.equal(kontoStatus, "suspended", "das Konto ist gesperrt");
      assert.ok(gesperrtSeit, "der Zeitpunkt der Sperre ist gesetzt");
    });
  });
}

test("Abo-Ende mit einem Preis, den Hermes keinem Tarif zuordnet: die Mail nennt den Tarif aus der Kopie, „Vertrag: Hermes Pro“", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    const ohneTarif = beendetesPro();
    ohneTarif.items = { data: [{ ...ohneTarif.items.data[0], price: { id: "price_alt_unbekannt" } }] };

    await stripeBeendet(hermes, ohneTarif);
    await hermes.kundenmailLauf();

    const mails = mailsNachDemKauf(hermes);
    assert.equal(mails.length, 1, `genau eine Mail zum Abo-Ende; gekommen: ${betreffe(mails)}`);
    assert.ok(mails[0].text.includes("Vertrag: Hermes Pro"), `die Mail nennt den Tarif aus der Kopie: ${mails[0].text}`);
  });
});
