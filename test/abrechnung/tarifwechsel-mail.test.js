import { test } from "node:test";
import assert from "node:assert/strict";

import { liesHtml } from "../helpers/mail-html.js";
import { KAUF, aboAngelegt, aboBeendet, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const ZWEITES_ABO = "sub_vertrag_kauf_2";
const KUNDENBEREICH = "https://app.sundartha.com/app";
const TARIFMAIL_BETREFF = ["Du hast jetzt Hermes", "You're now on Hermes"];

const abo = (tarif, weiteres = {}) => gekauftesAbo({ tarif, abgeschlossen: KAUF_S, ...weiteres });
const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));
const tarifmails = (hermes) =>
  hermes.mailsAnKunden().filter((mail) => TARIFMAIL_BETREFF.some((anfang) => mail.subject.startsWith(anfang)));

function angenommen(antwort, meldung) {
  assert.equal(antwort.status, HTTP_OK, meldung);
}

async function gekauft(hermes, tarif, sprache = "de") {
  const kauf = abo(tarif, { sprache });
  hermes.stripeMeldet([kauf]);
  angenommen(await hermes.sende(aboAngelegt(kauf)), "Testaufbau: der Kauf wird angenommen");
  await hermes.kundenmailLauf();
  assert.equal(hermes.mailsAnKunden().length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");
}

async function stripeWechselt(hermes, tarif, { sprache = "de", meldungen = 1, abgleich = false } = {}) {
  const neu = abo(tarif, { sprache });
  hermes.stripeMeldet([neu]);
  for (let i = 0; i < meldungen; i += 1) {
    angenommen(await hermes.sende(aboGeaendert(neu)), "Stripe bekommt 200 auf die Meldung zum Tarifwechsel");
  }
  if (abgleich) await hermes.stuendlicherAbgleich();
}

const WECHSEL = [
  {
    fall: "Starter → Pro (de)",
    von: "starter",
    nach: "business",
    sprache: "de",
    betreff: "Du hast jetzt Hermes Pro",
    text: ["Hallo,", "dein Tarif ist gewechselt.", "Bisher: Hermes Starter", "Jetzt: Hermes Pro", "Preis: 19,99 € im Monat", "Enthalten: 120 Gesprächsminuten im Monat"],
    schild: "ALEXANDER DER GROSSE",
    knopf: "Zum Kundenbereich",
  },
  {
    fall: "Pro → Starter (de)",
    von: "business",
    nach: "starter",
    sprache: "de",
    betreff: "Du hast jetzt Hermes Starter",
    text: ["Hallo,", "dein Tarif ist gewechselt.", "Bisher: Hermes Pro", "Jetzt: Hermes Starter", "Preis: 4,99 € im Monat", "Enthalten: 30 Gesprächsminuten im Monat"],
    schild: null,
    knopf: "Zum Kundenbereich",
  },
  {
    fall: "Starter → Pro (en)",
    von: "starter",
    nach: "business",
    sprache: "en",
    betreff: "You're now on Hermes Pro",
    text: ["Hello,", "your plan has changed.", "Previous: Hermes Starter", "Now: Hermes Pro", "Price: €19.99 per month", "Included: 120 call minutes per month"],
    schild: "ALEXANDER THE GREAT",
    knopf: "Go to your account",
  },
  {
    fall: "Pro → Starter (en)",
    von: "business",
    nach: "starter",
    sprache: "en",
    betreff: "You're now on Hermes Starter",
    text: ["Hello,", "your plan has changed.", "Previous: Hermes Pro", "Now: Hermes Starter", "Price: €4.99 per month", "Included: 30 call minutes per month"],
    schild: null,
    knopf: "Go to your account",
  },
];

for (const { fall, von, nach, sprache, betreff, text, schild, knopf } of WECHSEL) {
  test(`Tarifwechsel ${fall}: Stripe meldet den neuen Preis im laufenden Abo, der Kunde bekommt genau eine Mail „${betreff}“ mit Anrede, Einleitung, altem und neuem Tarif, Preis und Umfang, Knopf „${knopf}“ zum Kundenbereich, Büste alexander, Schild ${schild ? "mit Alexander" : "keins"}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await gekauft(hermes, von, sprache);

      await stripeWechselt(hermes, nach, { sprache });
      await hermes.kundenmailLauf();

      const mails = hermes.mailsAnKunden().slice(1);
      assert.equal(mails.length, 1, `nach dem Tarifwechsel kommt genau eine Mail; gekommen: ${betreffe(mails)}`);
      const [mail] = mails;
      assert.deepEqual(mail.to, [KAUF.mail], "die Mail geht an die Kontoadresse");
      assert.equal(mail.subject, betreff, "der Betreff nennt den neuen Tarif");
      for (const zeile of text) assert.ok(mail.text.includes(zeile), `der Text enthält „${zeile}“: ${mail.text}`);
      assert.ok(mail.html, "die Mail geht auch als HTML hinaus");
      assert.ok(mail.html.includes("bueste-alexander.png"), "das HTML zeigt die Büste alexander");
      assert.ok(mail.text.includes(`${knopf}:\n${KUNDENBEREICH}`), `der Text führt mit „${knopf}“ zum Kundenbereich ${KUNDENBEREICH}: ${mail.text}`);
      assert.deepEqual(
        liesHtml(mail).links.filter(({ beschriftung }) => beschriftung === knopf).map(({ ziel }) => ziel),
        [KUNDENBEREICH],
        `der Knopf „${knopf}“ im HTML führt zum Kundenbereich`,
      );
      for (const fassung of [mail.text, mail.html]) {
        assert.ok(!fassung.includes("https://sundartha.com/app"), "kein Link führt mehr auf die Fehlerseite https://sundartha.com/app");
      }
      if (schild) {
        assert.ok(mail.html.includes('class="schild"'), "beim Wechsel zu Pro hat das HTML ein Schild");
        assert.ok(mail.html.includes(schild), `das Schild nennt „${schild}“`);
      } else {
        assert.ok(!mail.html.includes('class="schild"'), "beim Wechsel zu Starter hat das HTML kein Schild");
        assert.ok(!mail.html.includes("ALEXANDER"), "beim Wechsel zu Starter steht nirgends ALEXANDER");
      }
    });
  });
}

for (const { fall, laufNachJedemWechsel } of [
  { fall: "Versandlauf nach jedem Wechsel", laufNachJedemWechsel: true },
  { fall: "Versandlauf erst am Ende", laufNachJedemWechsel: false },
]) {
  test(`Hin und her (${fall}): Starter → Pro → Starter → Pro mit je zwei Meldungen und einem Abgleich ergibt genau drei Tarifmails, in der Reihenfolge Pro, Starter, Pro`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await gekauft(hermes, "starter");

      for (const tarif of ["business", "starter", "business"]) {
        await stripeWechselt(hermes, tarif, { meldungen: 2, abgleich: true });
        if (laufNachJedemWechsel) await hermes.kundenmailLauf();
      }
      await hermes.kundenmailLauf();
      await hermes.kundenmailLauf();

      const mails = tarifmails(hermes);
      assert.deepEqual(
        mails.map((mail) => mail.subject),
        ["Du hast jetzt Hermes Pro", "Du hast jetzt Hermes Starter", "Du hast jetzt Hermes Pro"],
        `je Wechsel genau eine Tarifmail; alle Mails: ${betreffe(hermes.mailsAnKunden())}`,
      );
    });
  });
}

test("Tarifwechsel, solange die erste Zahlung offen ist: keine Tarifmail, nach der Zahlung kommt nur die Vertragsbestätigung und sie nennt Pro", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const offenStarter = abo("starter", { status: "incomplete" });
    hermes.stripeMeldet([offenStarter]);
    angenommen(await hermes.sende(aboAngelegt(offenStarter)), "der Kauf mit offener Zahlung wird angenommen");
    await hermes.kundenmailLauf();

    const offenPro = abo("business", { status: "incomplete" });
    hermes.stripeMeldet([offenPro]);
    angenommen(await hermes.sende(aboGeaendert(offenPro)), "der Wechsel bei offener Zahlung wird angenommen");
    await hermes.kundenmailLauf();

    const bezahltPro = abo("business");
    hermes.stripeMeldet([bezahltPro]);
    angenommen(await hermes.sende(aboGeaendert(bezahltPro)), "die Zahlung wird angenommen");
    await hermes.stuendlicherAbgleich();
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(tarifmails(hermes).length, 0, `keine Tarifmail vor der ersten Zahlung; gekommen: ${betreffe(mails)}`);
    assert.equal(mails.length, 1, `nur die Vertragsbestätigung; gekommen: ${betreffe(mails)}`);
    assert.ok(mails[0].text.includes("Muster-Widerrufsformular"), "die eine Mail ist die Vertragsbestätigung");
    assert.ok(mails[0].text.includes("Hermes Pro"), "die Vertragsbestätigung nennt Pro");
  });
});

test("Erste Zahlung offen im Starter, dann dasselbe Abo direkt bezahlt im Pro: keine Tarifmail, nur die Vertragsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const offenStarter = abo("starter", { status: "incomplete" });
    hermes.stripeMeldet([offenStarter]);
    angenommen(await hermes.sende(aboAngelegt(offenStarter)), "der Kauf mit offener Zahlung wird angenommen");
    await hermes.kundenmailLauf();

    const bezahltPro = abo("business");
    hermes.stripeMeldet([bezahltPro]);
    angenommen(await hermes.sende(aboGeaendert(bezahltPro)), "die Zahlung im Pro wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(tarifmails(hermes).length, 0, `vor der ersten Zahlung war der Kunde nicht aktiv, das ist kein Tarifwechsel; gekommen: ${betreffe(mails)}`);
    assert.equal(mails.length, 1, `nur die Vertragsbestätigung; gekommen: ${betreffe(mails)}`);
    assert.ok(mails[0].text.includes("Muster-Widerrufsformular"), "die eine Mail ist die Vertragsbestätigung");
  });
});

test("Tarifwechsel bei offener Zahlung (Starter aktiv, dann Pro mit past_due): keine Tarifmail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await gekauft(hermes, "starter");

    const offenPro = abo("business", { status: "past_due" });
    hermes.stripeMeldet([offenPro]);
    angenommen(await hermes.sende(aboGeaendert(offenPro)), "die Meldung mit offener Zahlung wird angenommen");
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(tarifmails(hermes).length, 0, `solange die Zahlung offen ist, kommt keine Tarifmail; gekommen: ${betreffe(mails)}`);
    assert.equal(
      mails.filter((mail) => mail.text.includes("Muster-Widerrufsformular")).length,
      1,
      `es bleibt bei der einen Vertragsbestätigung; gekommen: ${betreffe(mails)}`,
    );
    assert.deepEqual(
      mails.map((mail) => mail.subject),
      ["Dein Vertrag mit Hermes", "Deine Zahlung hat nicht geklappt"],
      "dazu kommt nur die Mail zum Zahlungsproblem",
    );
  });
});

test("Zweites aktives Abo mit anderem Tarif, während das alte noch läuft: keine Tarifmail, der neue Vertrag bekommt seine Vertragsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await gekauft(hermes, "starter");

    const neu = abo("business", { id: ZWEITES_ABO });
    hermes.stripeMeldet([neu]);
    angenommen(await hermes.sende(aboAngelegt(neu)), "der neue Kauf wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(tarifmails(hermes).length, 0, `ein anderes Abo ist kein Tarifwechsel; gekommen: ${betreffe(mails)}`);
    const vertraege = mails.filter((mail) => mail.text.includes("Muster-Widerrufsformular"));
    assert.equal(mails.length, 2, `zwei Mails insgesamt; gekommen: ${betreffe(mails)}`);
    assert.equal(vertraege.length, 2, `beide Mails sind Vertragsbestätigungen; gekommen: ${betreffe(mails)}`);
  });
});

test("Neues Abo mit anderem Tarif nach dem Ende des alten: keine Tarifmail, der neue Vertrag bekommt seine Vertragsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await gekauft(hermes, "starter");
    const beendet = abo("starter", { status: "canceled", ended_at: KAUF_S + 3600, canceled_at: KAUF_S + 3600 });
    hermes.stripeMeldet([beendet]);
    angenommen(await hermes.sende(aboBeendet(beendet)), "das Ende wird angenommen");
    await hermes.kundenmailLauf();

    const neu = abo("business", { id: ZWEITES_ABO });
    hermes.stripeMeldet([beendet, neu]);
    angenommen(await hermes.sende(aboAngelegt(neu)), "der neue Kauf wird angenommen");
    await hermes.stuendlicherAbgleich();
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(tarifmails(hermes).length, 0, `ein neuer Vertrag ist kein Tarifwechsel; gekommen: ${betreffe(mails)}`);
    const vertraege = mails.filter((mail) => mail.text.includes("Muster-Widerrufsformular"));
    assert.equal(vertraege.length, 2, `der neue Vertrag bekommt seine Vertragsbestätigung; gekommen: ${betreffe(mails)}`);
  });
});

for (const { fall, kopie, stripeTarif } of [
  {
    fall: "Bestandskunde ohne Wechsel (Kopie aktiv, Starter, Stripe Starter)",
    kopie: { zustand: "aktiv", subscriptionId: KAUF.abo, planSlug: "starter" },
    stripeTarif: "starter",
  },
  {
    fall: "Kopie ohne Tarif (aktiv, Stripe Pro)",
    kopie: { zustand: "aktiv", subscriptionId: KAUF.abo },
    stripeTarif: "business",
  },
]) {
  test(`${fall}: Meldung und stündlicher Abgleich lösen keine Mail aus`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await hermes.anmelden();
      await hermes.store.setTenantSubscription(KAUF.tenant, kopie);
      await stripeWechselt(hermes, stripeTarif, { meldungen: 2, abgleich: true });
      await hermes.kundenmailLauf();
      await hermes.kundenmailLauf();

      assert.equal(hermes.mailsAnKunden().length, 0, `keine Mail ohne bekannten Tarifwechsel; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
    });
  });
}

test("Nach der Löschfrist: Ist die älteste Tarifzeile eines Abos gelöscht, bekommt der nächste Wechsel trotzdem seine Tarifmail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await gekauft(hermes, "starter");
    for (const tarif of ["business", "starter", "business"]) {
      await stripeWechselt(hermes, tarif);
      await hermes.kundenmailLauf();
    }
    assert.equal(tarifmails(hermes).length, 3, "Testaufbau: drei Wechsel ergeben drei Tarifmails");

    const { rows: aelteste } = await hermes.db.query(
      `UPDATE kundenmail SET angelegt_at = '2010-01-01T00:00:00Z'
       WHERE id = (SELECT id FROM kundenmail WHERE abo_kennung = $1 AND thema = 'tarif' ORDER BY id LIMIT 1)
       RETURNING id`,
      [KAUF.abo],
    );
    assert.equal(aelteste.length, 1, "Testaufbau: die älteste Tarifzeile liegt jetzt jenseits der Löschfrist");
    await hermes.kundenmailLauf();
    const { rows: geblieben } = await hermes.db.query("SELECT id FROM kundenmail WHERE id = $1", [aelteste[0].id]);
    assert.equal(geblieben.length, 0, "Testaufbau: der Versandlauf hat die abgelaufene Tarifzeile gelöscht");

    await stripeWechselt(hermes, "starter", { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();

    assert.deepEqual(
      tarifmails(hermes).map((mail) => mail.subject),
      ["Du hast jetzt Hermes Pro", "Du hast jetzt Hermes Starter", "Du hast jetzt Hermes Pro", "Du hast jetzt Hermes Starter"],
      `der Wechsel nach dem Löschen bekommt genau eine Tarifmail; alle Mails: ${betreffe(hermes.mailsAnKunden())}`,
    );
  });
});
