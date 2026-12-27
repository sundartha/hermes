import { test } from "node:test";
import assert from "node:assert/strict";

import { BETRAG_JE_TARIF, PREIS_JE_TARIF } from "../helpers/abo-abgleich-mit-liste.js";
import { KAUF, aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const KUENDIGUNG_S = Date.UTC(2026, 11, 24, 13, 5) / 1000;
const ZWEITE_KUENDIGUNG_S = Date.UTC(2027, 0, 28, 9, 30) / 1000;
const ENDE_S = Date.UTC(2027, 0, 24, 10, 0) / 1000;
const ZWEITES_ENDE_S = Date.UTC(2027, 1, 24, 10, 0) / 1000;
const BETREFF_DE = "Deine Kündigung ist zurückgenommen";
const BETREFF_EN = "Your cancellation has been withdrawn";
const KUENDIGUNG_DE = "Bestätigung deiner Kündigung";
const KUENDIGUNG_EN = "Confirmation of your cancellation";
const KUENDIGUNGSZEILEN = "SELECT * FROM kundenmail WHERE tenant_id = $1 AND anlass = 'kuendigung' ORDER BY id";

const PRO_PREIS = Object.freeze({ id: PREIS_JE_TARIF.business, unit_amount: BETRAG_JE_TARIF.business, currency: "eur" });

const proAbo = ({ periodenende = ENDE_S, ...weiteres } = {}) =>
  gekauftesAbo({
    tarif: "business",
    abgeschlossen: KAUF_S,
    latest_invoice: "in_bezahlt",
    items: {
      data: [{ id: "si_vertrag_kauf", price: PRO_PREIS, current_period_start: KAUF_S, current_period_end: periodenende }],
    },
    ...weiteres,
  });
const gekuendigt = (weiteres = {}) => proAbo({ cancel_at_period_end: true, canceled_at: KUENDIGUNG_S, ...weiteres });
const zurueckgenommen = (weiteres = {}) => proAbo({ cancel_at_period_end: false, canceled_at: null, ...weiteres });
const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));
const ruecknahmen = (hermes) => hermes.mailsAnKunden().filter((mail) => mail.subject === BETREFF_DE || mail.subject === BETREFF_EN);
const kuendigungen = (hermes) => hermes.mailsAnKunden().filter((mail) => mail.subject === KUENDIGUNG_DE || mail.subject === KUENDIGUNG_EN);
const hatZeile = (mail, zeile) => mail.text.split("\n").includes(zeile);

function angenommen(antwort, meldung) {
  assert.equal(antwort.status, HTTP_OK, meldung);
}

async function proGekauft(hermes, sprache = "de") {
  const kauf = proAbo({ sprache });
  hermes.stripeMeldet([kauf]);
  angenommen(await hermes.sende(aboAngelegt(kauf)), "Testaufbau: der Kauf wird angenommen");
  await hermes.kundenmailLauf();
  assert.equal(hermes.mailsAnKunden().length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");
}

async function stripeMeldet(hermes, stand, { meldungen = 1, abgleich = false } = {}) {
  hermes.stripeMeldet([stand]);
  for (let i = 0; i < meldungen; i += 1) {
    angenommen(await hermes.sende(aboGeaendert(stand)), "Stripe bekommt 200 auf die Meldung zum Abo");
  }
  if (abgleich) await hermes.stuendlicherAbgleich();
}

async function bestandskundeMitKuendigung(hermes, subscriptionId = KAUF.abo) {
  await hermes.anmelden();
  await hermes.store.setTenantSubscription(KAUF.tenant, {
    zustand: "aktiv",
    subscriptionId,
    planSlug: "business",
    currentPeriodEnd: ENDE_S,
    endetAm: ENDE_S,
    cancelAtPeriodEnd: true,
  });
}

for (const { sprache, betreff, titel, zeilen, saetze, schild, datum } of [
  {
    sprache: "de",
    betreff: BETREFF_DE,
    titel: "Schön, dass du bleibst.",
    zeilen: ["Tarif: Hermes Pro", "Preis: 19,99 € im Monat", "Nächste Abbuchung: 24.01.2027"],
    saetze: ["Hallo,", "deine Kündigung ist zurückgenommen. Dein Abo läuft weiter wie bisher."],
    schild: "Glaubt an zweite Chancen.",
    datum: "24.01.2027",
  },
  {
    sprache: "en",
    betreff: BETREFF_EN,
    titel: "Glad you're staying.",
    zeilen: ["Plan: Hermes Pro", "Price: €19.99 per month", "Next payment: 24 Jan 2027"],
    saetze: ["Hello,", "your cancellation has been withdrawn. Your subscription continues as before."],
    schild: "Believes in second chances.",
    datum: "24 Jan 2027",
  },
]) {
  test(`Rücknahme (${sprache}): der Kunde nimmt seine Kündigung im Kundenportal zurück, nach dem Versandlauf hat er genau eine gestaltete Mail „${betreff}“ mit Tarif, Preis und nächster Abbuchung, Büste aphrodite mit Schild`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await proGekauft(hermes, sprache);
      await stripeMeldet(hermes, gekuendigt({ sprache }));
      await hermes.kundenmailLauf();
      assert.equal(kuendigungen(hermes).length, 1, "Testaufbau: die Kündigung wurde bestätigt");

      await stripeMeldet(hermes, zurueckgenommen({ sprache }));
      await hermes.kundenmailLauf();

      const mails = hermes.mailsAnKunden().slice(2);
      assert.equal(mails.length, 1, `nach der Rücknahme kommt genau eine Mail; gekommen: ${betreffe(mails)}`);
      const [mail] = mails;
      assert.deepEqual(mail.to, [KAUF.mail], "die Mail geht an die Kontoadresse");
      assert.equal(mail.subject, betreff, "der Betreff bestätigt die Rücknahme");
      for (const zeile of zeilen) {
        assert.ok(hatZeile(mail, zeile), `der Text hat die Zeile „${zeile}“: ${mail.text}`);
      }
      assert.ok(mail.text.includes(titel), `der Text nennt den Titel „${titel}“: ${mail.text}`);
      assert.ok(mail.html, "die Mail geht auch als HTML hinaus, also gestaltet");
      for (const satz of saetze) {
        assert.ok(mail.text.includes(satz), `der Text enthält „${satz}“: ${mail.text}`);
        assert.ok(mail.html.includes(satz), `das HTML enthält „${satz}“: ${mail.html}`);
      }
      assert.ok(mail.html.includes(`>${datum}</td>`), `das HTML nennt die nächste Abbuchung „${datum}“: ${mail.html}`);
      assert.ok(mail.html.includes("bueste-aphrodite.png"), "das HTML zeigt die Büste aphrodite");
      assert.ok(mail.html.includes('class="schild"'), "das HTML hat ein Schild");
      assert.ok(mail.html.includes("APHRODITE"), "das Schild nennt APHRODITE");
      assert.ok(mail.html.includes(schild), `das Schild sagt „${schild}“`);
    });
  });
}

test("Rücknahme, bevor die Kündigungsbestätigung hinaus ist: der Kunde bekommt nur die Rücknahme, die Kündigungsbestätigung entfällt", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt());
    await stripeMeldet(hermes, zurueckgenommen());
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().slice(1);
    assert.deepEqual(mails.map((mail) => mail.subject), [BETREFF_DE], `es kommt nur die Rücknahme; gekommen: ${betreffe(mails)}`);
    const { rows } = await hermes.db.query(KUENDIGUNGSZEILEN, [KAUF.tenant]);
    assert.equal(rows.length, 1, "die Kündigung liegt als eine Zeile in der Ausgangsliste");
    assert.ok(rows[0].entfallen_at, "die nicht versendete Kündigungsbestätigung ist als entfallen vermerkt");
    assert.equal(rows[0].versendet_at, null, "die Kündigungsbestätigung ist nicht versendet");
  });
});

test("Kündigung, Rücknahme, Kündigung, Rücknahme mit doppelten Meldungen und Abgleich: zwei Kündigungsbestätigungen und zwei Rücknahmen, die zweite nennt die neue nächste Abbuchung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    const runde = async (stand) => {
      await stripeMeldet(hermes, stand, { meldungen: 2, abgleich: true });
      await hermes.kundenmailLauf();
    };

    await runde(gekuendigt());
    await runde(zurueckgenommen());
    await runde(gekuendigt({ canceled_at: ZWEITE_KUENDIGUNG_S, periodenende: ZWEITES_ENDE_S }));
    await runde(zurueckgenommen({ periodenende: ZWEITES_ENDE_S }));
    await stripeMeldet(hermes, zurueckgenommen({ periodenende: ZWEITES_ENDE_S }), { abgleich: true });
    await hermes.kundenmailLauf();

    const alle = betreffe(hermes.mailsAnKunden());
    assert.equal(kuendigungen(hermes).length, 2, `zwei Kündigungen ergeben zwei Bestätigungen; alle Mails: ${alle}`);
    const mails = ruecknahmen(hermes);
    assert.equal(mails.length, 2, `zwei Rücknahmen ergeben zwei Mails; alle Mails: ${alle}`);
    assert.ok(hatZeile(mails[0], "Nächste Abbuchung: 24.01.2027"), `die erste Rücknahme nennt das erste Periodenende: ${mails[0].text}`);
    assert.ok(hatZeile(mails[1], "Nächste Abbuchung: 24.02.2027"), `die zweite Rücknahme nennt das neue Periodenende: ${mails[1].text}`);
    assert.deepEqual(
      hermes.mailsAnKunden().slice(1).map((mail) => mail.subject),
      [KUENDIGUNG_DE, BETREFF_DE, KUENDIGUNG_DE, BETREFF_DE],
      "die Mails kommen in der Reihenfolge der Ereignisse",
    );
  });
});

test("Bestandskunde, dessen Kündigung von vor dem Ausrollen in der Abo-Kopie steht, nimmt sie zurück: er bekommt die Rücknahme, aber keine Kündigungsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await bestandskundeMitKuendigung(hermes);

    await stripeMeldet(hermes, zurueckgenommen(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.deepEqual(mails.map((mail) => mail.subject), [BETREFF_DE], `der Bestandskunde bekommt genau die Rücknahme; gekommen: ${betreffe(mails)}`);
    assert.ok(hatZeile(mails[0], "Nächste Abbuchung: 24.01.2027"), `die Rücknahme nennt die nächste Abbuchung: ${mails[0].text}`);
  });
});

test("Bestandskunde mit Kündigung von vor dem Ausrollen, Stripe meldet weiter dieselbe Kündigung: keine Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await bestandskundeMitKuendigung(hermes);

    await stripeMeldet(hermes, gekuendigt(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    assert.equal(hermes.mailsAnKunden().length, 0, `ohne Wechsel kommt keine Mail; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
  });
});

test("Die Kopie kennt ein altes, gekündigtes Abo, Stripe meldet ein anderes, ungekündigtes Abo: das ist keine Rücknahme, es kommt keine Rücknahme-Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await bestandskundeMitKuendigung(hermes, "sub_altes_abo");

    await stripeMeldet(hermes, zurueckgenommen(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    assert.equal(ruecknahmen(hermes).length, 0, `ein neues Abo nimmt keine Kündigung zurück; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
  });
});

test("Rücknahme, bei der das Schreiben der Abo-Kopie einmal scheitert: Stripe stellt die Meldung erneut zu, der Kunde bekommt trotzdem genau eine Rücknahme-Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, gekuendigt());
    await hermes.kundenmailLauf();
    assert.equal(kuendigungen(hermes).length, 1, "Testaufbau: die Kündigung wurde bestätigt");

    const ruecknahme = zurueckgenommen();
    const meldung = aboGeaendert(ruecknahme);
    hermes.stripeMeldet([ruecknahme]);
    const heilen = hermes.kopieStuerztAb();
    const erste = await hermes.sende(meldung);
    assert.ok(heilen() > 0, "Testaufbau: das Schreiben der Abo-Kopie wurde versucht und ist gescheitert");
    assert.notEqual(erste.status, HTTP_OK, "Testaufbau: ohne geschriebene Kopie meldet der Webhook nicht 200, damit Stripe wiederholt");

    angenommen(await hermes.sende(meldung), "die erneute Zustellung wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().slice(2);
    assert.deepEqual(mails.map((mail) => mail.subject), [BETREFF_DE], `nach der wiederholten Rücknahme kommt genau eine Rücknahme-Mail; gekommen: ${betreffe(mails)}`);
  });
});

test("Rücknahme, bei der das Schreiben der Abo-Kopie einmal scheitert, bevor die Kündigungsbestätigung hinaus ist: die Kündigungsbestätigung entfällt weiter, es kommt nur die Rücknahme", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, gekuendigt());

    const ruecknahme = zurueckgenommen();
    const meldung = aboGeaendert(ruecknahme);
    hermes.stripeMeldet([ruecknahme]);
    const heilen = hermes.kopieStuerztAb();
    const erste = await hermes.sende(meldung);
    assert.ok(heilen() > 0, "Testaufbau: das Schreiben der Abo-Kopie wurde versucht und ist gescheitert");
    assert.notEqual(erste.status, HTTP_OK, "Testaufbau: ohne geschriebene Kopie meldet der Webhook nicht 200");

    angenommen(await hermes.sende(meldung), "die erneute Zustellung wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().slice(1);
    assert.deepEqual(mails.map((mail) => mail.subject), [BETREFF_DE], `es kommt nur die Rücknahme; gekommen: ${betreffe(mails)}`);
  });
});

test("Bestandskunde, dessen Abo-Kopie die Kündigung, aber keinen Tarif kennt, nimmt die Kündigung zurück: er bekommt genau eine Rücknahme-Mail mit dem Tarif, den Stripe meldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await hermes.anmelden();
    await hermes.store.setTenantSubscription(KAUF.tenant, {
      zustand: "aktiv",
      subscriptionId: KAUF.abo,
      planSlug: null,
      currentPeriodEnd: ENDE_S,
      endetAm: ENDE_S,
      cancelAtPeriodEnd: true,
    });

    await stripeMeldet(hermes, zurueckgenommen(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = ruecknahmen(hermes);
    assert.equal(mails.length, 1, `ohne bekannten Tarif in der Kopie ist die Rücknahme trotzdem eine Rücknahme; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[0], "Tarif: Hermes Pro"), `die Rücknahme nennt den Tarif aus Stripe: ${mails[0].text}`);
  });
});

for (const { sprache, betreff, zeilen } of [
  { sprache: "de", betreff: BETREFF_DE, zeilen: ["Tarif: Hermes Pro", "Preis: 19,99 € im Monat"] },
  { sprache: "en", betreff: BETREFF_EN, zeilen: ["Plan: Hermes Pro", "Price: €19.99 per month"] },
]) {
  test(`Rücknahme (${sprache}), zu der Stripe kein Periodenende nennt: die Datentabelle der Mail hat genau Tarif und Preis, keine nächste Abbuchung und keine weitere Zeile`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await proGekauft(hermes, sprache);
      await stripeMeldet(hermes, gekuendigt({ sprache }));
      await hermes.kundenmailLauf();
      assert.equal(kuendigungen(hermes).length, 1, "Testaufbau: die Kündigung wurde bestätigt");

      const ohneEnde = { data: [{ id: "si_vertrag_kauf", price: PRO_PREIS, current_period_start: KAUF_S }] };
      await stripeMeldet(hermes, zurueckgenommen({ sprache, items: ohneEnde }));
      await hermes.kundenmailLauf();

      const mails = ruecknahmen(hermes);
      assert.equal(mails.length, 1, `genau eine Rücknahme-Mail; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
      const [mail] = mails;
      assert.equal(mail.subject, betreff);
      const textzeilen = mail.text.split("\n");
      const beginn = textzeilen.indexOf(zeilen[0]);
      assert.ok(beginn >= 0, `der Text hat die Zeile „${zeilen[0]}“: ${mail.text}`);
      const tabelle = [];
      for (let i = beginn; i < textzeilen.length && textzeilen[i].trim() !== ""; i += 1) tabelle.push(textzeilen[i]);
      assert.deepEqual(tabelle, zeilen, `die Datentabelle hat genau Tarif und Preis: ${mail.text}`);
    });
  });
}
