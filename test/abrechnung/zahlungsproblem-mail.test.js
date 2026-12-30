import { test } from "node:test";
import assert from "node:assert/strict";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { KAUF, aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MINUTE_MS = 60 * 1000;
const NACH_DER_RESERVIERUNG_MS = 5 * MINUTE_MS + 1000;
const UEBER_DIE_STUNDE_MS = 61 * MINUTE_MS;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const BETREFF_DE = "Deine Zahlung hat nicht geklappt";
const BETREFF_EN = "Your payment didn't go through";
const ALARM_PRAEFIX = "[Hermes] Kundenmail nicht zugestellt: ";
const EMPFAENGER_SUCHEN = /\bFROM\s+account\s+WHERE\s+tenant_id\b/i;
const ZAHLUNG_ZEILEN = "SELECT * FROM kundenmail WHERE tenant_id = $1 AND thema = 'zahlung' ORDER BY id";

const abo = (weiteres = {}) => gekauftesAbo({ tarif: "business", abgeschlossen: KAUF_S, ...weiteres });
const offen = (rechnung, weiteres = {}) => abo({ status: "past_due", latest_invoice: rechnung, ...weiteres });
const bezahlt = (weiteres = {}) => abo({ latest_invoice: "in_bezahlt", ...weiteres });
const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));
const zahlungsmails = (hermes) =>
  hermes.mailsAnKunden().filter((mail) => mail.subject === BETREFF_DE || mail.subject === BETREFF_EN);
async function zahlungsZeilen({ db }) {
  const { rows } = await db.query(ZAHLUNG_ZEILEN, [KAUF.tenant]);
  return rows;
}
async function kopie({ store }) {
  const { abo: gelesen } = await store.aboGelesen(KAUF.tenant);
  return gelesen.zustand;
}

function angenommen(antwort, meldung) {
  assert.equal(antwort.status, HTTP_OK, meldung);
}

async function proGekauft(hermes, sprache = "de") {
  const kauf = bezahlt({ sprache });
  hermes.stripeMeldet([kauf]);
  angenommen(await hermes.sende(aboAngelegt(kauf)), "Testaufbau: der Kauf wird angenommen");
  await hermes.kundenmailLauf();
  assert.equal(hermes.mailsAnKunden().length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");
}

async function stripeMeldet(hermes, stand, { meldungen = 1, abgleich = false } = {}) {
  hermes.stripeMeldet([stand]);
  for (let i = 0; i < meldungen; i += 1) {
    angenommen(await hermes.sende(aboGeaendert(stand)), `Stripe bekommt 200 auf die Meldung ${stand.status}`);
  }
  if (abgleich) await hermes.stuendlicherAbgleich();
}

for (const { sprache, betreff, saetze, keineAnrufe, tarif, knopf } of [
  {
    sprache: "de",
    betreff: BETREFF_DE,
    saetze: [
      "wir konnten den Betrag für dein Abo nicht abbuchen. Bis die Zahlung da ist, führt dein Assistent keine Anrufe.",
      "Sobald die Zahlung eingeht, geht es von selbst weiter.",
    ],
    keineAnrufe: "Bis die Zahlung da ist, führt dein Assistent keine Anrufe.",
    tarif: "Tarif: Hermes Pro",
    knopf: "Zahlungsmittel prüfen",
  },
  {
    sprache: "en",
    betreff: BETREFF_EN,
    saetze: [
      "we couldn't collect the amount for your subscription. Until the payment arrives, your assistant makes no calls.",
      "As soon as the payment arrives, everything continues automatically.",
    ],
    keineAnrufe: "Until the payment arrives, your assistant makes no calls.",
    tarif: "Plan: Hermes Pro",
    knopf: "Check payment method",
  },
]) {
  test(`Zahlungsproblem (${sprache}): ein laufendes Pro-Abo wird bei Stripe past_due, der Kunde bekommt genau eine Mail „${betreff}“: keine Anrufe bis zur Zahlung, Tarif, Knopf zum Zahlungsmittel, Büste marcus ohne Schild`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await proGekauft(hermes, sprache);

      await stripeMeldet(hermes, offen("in_1", { sprache }));
      await hermes.kundenmailLauf();

      const mails = hermes.mailsAnKunden().slice(1);
      assert.equal(mails.length, 1, `nach der gescheiterten Zahlung kommt genau eine Mail; gekommen: ${betreffe(mails)}`);
      const [mail] = mails;
      assert.deepEqual(mail.to, [KAUF.mail], "die Mail geht an die Kontoadresse");
      assert.equal(mail.subject, betreff);
      for (const satz of saetze) assert.ok(mail.text.includes(satz), `der Text enthält „${satz}“: ${mail.text}`);
      assert.ok(mail.html.includes(keineAnrufe), `das HTML sagt „${keineAnrufe}“`);
      assert.ok(mail.text.includes(tarif), `der Text nennt „${tarif}“: ${mail.text}`);
      assert.ok(mail.text.includes(`${knopf}:\nhttps://app.sundartha.com/app`), `der Text führt mit „${knopf}“ zum Kundenbereich: ${mail.text}`);
      assert.ok(mail.html.includes(knopf), `das HTML hat den Knopf „${knopf}“`);
      assert.ok(mail.html.includes('href="https://app.sundartha.com/app"'), "der Knopf im HTML führt zum Kundenbereich");
      for (const fassung of [mail.text, mail.html]) {
        assert.ok(!fassung.includes("https://sundartha.com/app"), "kein Link führt mehr auf die Fehlerseite https://sundartha.com/app");
      }
      assert.ok(mail.html.includes("bueste-marcus.png"), "das HTML zeigt die Büste marcus");
      assert.ok(!mail.html.includes('class="schild"'), "das HTML hat kein Schild");
    });
  });
}

test("Zahlungsproblem, weitere Versuche: nach der ersten Mail melden Stripe mehrfach past_due und unpaid zur selben Rechnung, dazu der Abgleich; es bleibt bei einer Zahlungsmail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, offen("in_1"), { meldungen: 2 });
    await hermes.kundenmailLauf();

    await stripeMeldet(hermes, offen("in_1"), { meldungen: 2, abgleich: true });
    await stripeMeldet(hermes, offen("in_1", { status: "unpaid" }), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    assert.equal(zahlungsmails(hermes).length, 1, `genau eine Zahlungsmail; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
  });
});

test("Zahlungsproblem, Erholung und neuer Ausfall: past_due (in_1) → active → past_due (in_2) mit Versandlauf dazwischen ergibt zwei Zahlungsmails", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, offen("in_1"), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await stripeMeldet(hermes, bezahlt({ latest_invoice: "in_1" }), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await stripeMeldet(hermes, offen("in_2"), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().slice(1);
    assert.deepEqual(mails.map((mail) => mail.subject), [BETREFF_DE, BETREFF_DE], `je Ausfall eine Zahlungsmail, bei der Erholung keine; gekommen: ${betreffe(mails)}`);
  });
});

for (const { fall, vorher } of [
  { fall: "beim ersten Ausfall", vorher: async () => {} },
  {
    fall: "beim zweiten Ausfall desselben Abos",
    vorher: async (hermes) => {
      await stripeMeldet(hermes, offen("in_0"));
      await hermes.kundenmailLauf();
      await stripeMeldet(hermes, bezahlt({ latest_invoice: "in_0" }));
      await hermes.kundenmailLauf();
      assert.equal(zahlungsmails(hermes).length, 1, "Testaufbau: der erste Ausfall hat seine Zahlungsmail bekommen");
    },
  },
]) {
  test(`Zahlung kommt vor dem Versand (${fall}): past_due → active, bevor der Versandlauf kam; die Zahlungsmail entfällt, auch nach über einer Stunde kein Alarm`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    steuereTestUhr({ art: "anhalten" });
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await proGekauft(hermes);
      await vorher(hermes);
      const zahlungsmailsVorher = zahlungsmails(hermes).length;

      await stripeMeldet(hermes, offen("in_1"));
      await stripeMeldet(hermes, bezahlt({ latest_invoice: "in_1" }), { meldungen: 2, abgleich: true });
      await hermes.kundenmailLauf();
      vorstellen(UEBER_DIE_STUNDE_MS);
      await hermes.kundenmailLauf();
      vorstellen(NACH_DER_RESERVIERUNG_MS);
      await hermes.kundenmailLauf();

      const neue = zahlungsmails(hermes).slice(zahlungsmailsVorher);
      assert.equal(neue.length, 0, `die Zahlung war schon da, es kommt keine Zahlungsmail; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
      const zeilen = await zahlungsZeilen(hermes);
      const letzte = zeilen.at(-1);
      assert.ok(letzte, "der Ausfall wurde in der Ausgangsliste vermerkt");
      assert.ok(letzte.entfallen_at, `die Zeile des Ausfalls ist als entfallen markiert: ${JSON.stringify(letzte)}`);
      assert.equal(letzte.versendet_at, null, "die entfallene Zeile ist nicht versendet");
      const alarme = hermes.alarme.filter((alarm) => String(alarm.prefix ?? "") === ALARM_PRAEFIX);
      assert.equal(alarme.length, 0, `eine entfallene Mail löst keinen Alarm aus; Alarme: ${JSON.stringify(hermes.alarme)}`);
    });
  });
}

test("Zahlung kommt nach einem gescheiterten Versandversuch: Brevo antwortet 500, dann zahlt der Kunde; auch spätere Läufe schicken keine Zahlungsmail und alarmieren nicht, der Kunde ist wieder freigeschaltet", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    hermes.anbieter.brevoScheitert("serverfehler");
    await stripeMeldet(hermes, offen("in_1"));
    assert.equal(await kopie(hermes), "zahlung_offen", "die Abo-Kopie steht auf Zahlung offen, auch wenn die Mail hängt");
    await hermes.kundenmailLaufOhneWarten();
    assert.equal(zahlungsmails(hermes).length, 0, "Testaufbau: während der Störung kommt keine Mail an");

    await stripeMeldet(hermes, bezahlt({ latest_invoice: "in_1" }));
    assert.equal(await kopie(hermes), "aktiv", "nach der Zahlung ist die Abo-Kopie wieder aktiv");
    assert.equal(await hermes.kontoStatus(), "active", "nach der Zahlung ist das Konto freigeschaltet");
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(UEBER_DIE_STUNDE_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();

    assert.equal(zahlungsmails(hermes).length, 0, `nach der Zahlung kommt keine Zahlungsmail mehr; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    const alarme = hermes.alarme.filter((alarm) => String(alarm.prefix ?? "") === ALARM_PRAEFIX);
    assert.equal(alarme.length, 0, `kein Alarm für die entfallene Mail; Alarme: ${JSON.stringify(hermes.alarme)}`);
  });
});

test("Zahlung kommt, während der Versandlauf die Zahlungsmail gerade vorbereitet: Stripe meldet active, nachdem die Zeile reserviert ist und bevor die Mail festgeschrieben wird; Brevo bekommt nichts, auch spätere Läufe schicken keine Zahlungsmail und alarmieren nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, offen("in_1"));
    const [zeile] = await zahlungsZeilen(hermes);
    assert.ok(zeile, "Testaufbau: der Ausfall liegt in der Ausgangsliste");
    const zahlung = bezahlt({ latest_invoice: "in_1" });
    let statusDerZahlung = null;
    hermes.vorDemBefehlEinmal(EMPFAENGER_SUCHEN, async () => {
      hermes.stripeMeldet([zahlung]);
      statusDerZahlung = (await hermes.sende(aboGeaendert(zahlung))).status;
    });

    await hermes.kundenmailLaufOhneWarten();

    assert.equal(statusDerZahlung, HTTP_OK, "Testaufbau: die Zahlung kam mitten im Versandlauf an und wurde angenommen");
    assert.equal(await kopie(hermes), "aktiv", "Testaufbau: nach der Zahlung ist die Abo-Kopie wieder aktiv");
    const schluessel = `kundenmail-${zeile.id}`;
    assert.ok(!hermes.anbieter.brevoAnfragen.some((anfrage) => anfrage.schluessel === schluessel), `Brevo bekommt keine Anfrage für die Zahlungsmail; Anfragen: ${JSON.stringify(hermes.anbieter.brevoAnfragen)}`);
    assert.equal(zahlungsmails(hermes).length, 0, `der Kunde hat gerade bezahlt und bekommt keine Zahlungsmail; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    const [danach] = await zahlungsZeilen(hermes);
    assert.ok(danach.entfallen_at, `die Zahlungszeile ist als entfallen markiert: ${JSON.stringify(danach)}`);
    assert.equal(danach.versendet_at, null, "die entfallene Zahlungszeile ist nicht versendet");

    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(UEBER_DIE_STUNDE_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();

    assert.equal(zahlungsmails(hermes).length, 0, `auch spätere Läufe schicken keine Zahlungsmail; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(!hermes.anbieter.brevoAnfragen.some((anfrage) => anfrage.schluessel === schluessel), "auch spätere Läufe fragen Brevo nicht für die Zahlungsmail an");
    const alarme = hermes.alarme.filter((alarm) => String(alarm.prefix ?? "") === ALARM_PRAEFIX);
    assert.equal(alarme.length, 0, `kein Alarm für die entfallene Mail; Alarme: ${JSON.stringify(hermes.alarme)}`);
  });
});

test("Zahlung kommt, während der Versandlauf die Zahlungsmail ablegen will, weil der Mandant kein Konto mehr hat: die Mail ist durch die Zahlung erledigt und löst keinen Alarm aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, offen("in_1"));
    await hermes.kontoAdresseEntfernen();
    let zahlungAngekommen = false;
    hermes.vorDemBefehlEinmal(EMPFAENGER_SUCHEN, async () => {
      await stripeMeldet(hermes, bezahlt({ latest_invoice: "in_1" }));
      zahlungAngekommen = true;
    });

    await hermes.kundenmailLaufOhneWarten();

    assert.equal(zahlungAngekommen, true, "der Lauf will die Mail ohne Konto ablegen, und genau davor kommt die Zahlung an");
    const alarme = hermes.alarme.filter((alarm) => alarm.prefix === ALARM_PRAEFIX).map(({ detail }) => detail);
    assert.deepEqual(alarme, [], "Alarme für die durch die Zahlung erledigte Mail");
  });
});

test("Tarifwechsel und Zahlungsproblem in derselben Meldung (aktiv Starter → past_due Pro): genau eine Zahlungsmail mit dem neuen Tarif, keine Tarifmail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const starter = gekauftesAbo({ tarif: "starter", abgeschlossen: KAUF_S, latest_invoice: "in_kauf" });
    hermes.stripeMeldet([starter]);
    angenommen(await hermes.sende(aboAngelegt(starter)), "Testaufbau: der Kauf wird angenommen");
    await hermes.kundenmailLauf();

    await stripeMeldet(hermes, offen("in_1"), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().slice(1);
    assert.deepEqual(mails.map((mail) => mail.subject), [BETREFF_DE], `nur die Zahlungsmail; gekommen: ${betreffe(mails)}`);
    assert.ok(mails[0].text.includes("Tarif: Hermes Pro"), `die Zahlungsmail nennt den Tarif aus Stripe: ${mails[0].text}`);
  });
});

test("Erstes Abo mit offener erster Zahlung (incomplete): keine Zahlungsmail, nach der Zahlung kommt nur die Vertragsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const erstesAbo = abo({ status: "incomplete", latest_invoice: "in_erste" });
    hermes.stripeMeldet([erstesAbo]);
    angenommen(await hermes.sende(aboAngelegt(erstesAbo)), "der Kauf mit offener Zahlung wird angenommen");
    angenommen(await hermes.sende(aboGeaendert(erstesAbo)), "eine weitere Meldung wird angenommen");
    await hermes.stuendlicherAbgleich();
    await hermes.kundenmailLauf();
    assert.equal(hermes.mailsAnKunden().length, 0, `solange die erste Zahlung offen ist, kommt keine Mail; gekommen: ${betreffe(hermes.mailsAnKunden())}`);

    await stripeMeldet(hermes, bezahlt({ latest_invoice: "in_erste" }), { abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(zahlungsmails(hermes).length, 0, `keine Zahlungsmail für die erste Zahlung; gekommen: ${betreffe(mails)}`);
    assert.equal(mails.length, 1, `nur die Vertragsbestätigung; gekommen: ${betreffe(mails)}`);
    assert.equal(mails[0].subject, "Deine Bestellbestätigung für Hermes", "die eine Mail ist die Vertragsbestätigung");
    assert.equal((await zahlungsZeilen(hermes)).length, 0, "es liegt keine Zeile zum Zahlungsproblem in der Ausgangsliste");
  });
});

for (const { fall, stripe } of [
  { fall: "Stripe meldet weiter past_due", stripe: offen("in_alt") },
  { fall: "Stripe meldet jetzt unpaid", stripe: offen("in_alt", { status: "unpaid" }) },
]) {
  test(`Bestandskunde, der beim Ausrollen schon eine offene Zahlung hat (${fall}): Meldungen und stündlicher Abgleich lösen keine Mail aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await hermes.anmelden();
      await hermes.store.setTenantSubscription(KAUF.tenant, { zustand: "zahlung_offen", subscriptionId: KAUF.abo, planSlug: "business" });
      await stripeMeldet(hermes, stripe, { meldungen: 2, abgleich: true });
      await hermes.kundenmailLauf();
      await hermes.kundenmailLauf();

      assert.equal(hermes.mailsAnKunden().length, 0, `keine Mail zu einem Zustand von vor dem Ausrollen; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
      assert.equal((await zahlungsZeilen(hermes)).length, 0, "es liegt keine Zeile zum Zahlungsproblem in der Ausgangsliste");
    });
  });
}
