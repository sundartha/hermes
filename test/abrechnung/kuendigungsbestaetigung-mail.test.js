import { test } from "node:test";
import assert from "node:assert/strict";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { PREIS_JE_TARIF } from "../helpers/abo-abgleich-mit-liste.js";
import { KAUF, aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MINUTE_MS = 60 * 1000;
const NACH_DER_RESERVIERUNG_MS = 5 * MINUTE_MS + 1000;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const KUENDIGUNG_S = Date.UTC(2026, 11, 24, 13, 5) / 1000;
const ZWEITE_KUENDIGUNG_S = Date.UTC(2026, 11, 28, 9, 30) / 1000;
const ENDE_S = Date.UTC(2027, 0, 24, 10, 0) / 1000;
const FESTES_ENDE_S = Date.UTC(2027, 1, 10, 10, 0) / 1000;
const BETREFF_DE = "Bestätigung deiner Kündigung";
const BETREFF_EN = "Confirmation of your cancellation";
const KUENDIGUNG_ZEILEN = "SELECT * FROM kundenmail WHERE tenant_id = $1 AND thema = 'kuendigung' ORDER BY id";

const posten = (tarif, weiteres = {}) => ({
  data: [{ id: "si_vertrag_kauf", price: { id: PREIS_JE_TARIF[tarif] }, current_period_start: KAUF_S, ...weiteres }],
});
const proAbo = (weiteres = {}) =>
  gekauftesAbo({
    tarif: "business",
    abgeschlossen: KAUF_S,
    latest_invoice: "in_bezahlt",
    items: posten("business", { current_period_end: ENDE_S }),
    ...weiteres,
  });
const gekuendigt = (weiteres = {}) => proAbo({ cancel_at_period_end: true, canceled_at: KUENDIGUNG_S, ...weiteres });
const zurueckgenommen = (weiteres = {}) => proAbo({ cancel_at_period_end: false, canceled_at: null, ...weiteres });
const vorstellen = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const hatZeile = (mail, zeile) => mail.text.split("\n").includes(zeile);
const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));
const kuendigungsmails = (hermes) =>
  hermes.mailsAnKunden().filter((mail) => mail.subject === BETREFF_DE || mail.subject === BETREFF_EN);

async function kuendigungsZeilen({ db }) {
  const { rows } = await db.query(KUENDIGUNG_ZEILEN, [KAUF.tenant]);
  return rows;
}

function angenommen(antwort, meldung) {
  assert.equal(antwort.status, HTTP_OK, meldung);
}

async function proGekauft(hermes, sprache = "de") {
  await gekauft(hermes, proAbo({ sprache }));
}

async function gekauft(hermes, kauf) {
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

for (const { sprache, betreff, eingang, zeilen, saetze, datum } of [
  {
    sprache: "de",
    betreff: BETREFF_DE,
    eingang: "Eingegangen: 24.12.2026, 14:05 Uhr",
    zeilen: ["Vertrag: Hermes Pro", "Art: ordentliche Kündigung", "Endet am: 24.01.2027"],
    saetze: [
      "Hallo,",
      "hiermit bestätigen wir den Eingang deiner Kündigung.",
      "Bis dahin kannst du Hermes unverändert nutzen. Danach wird nichts mehr abgebucht.",
      "Mit dem Vertragsende geben wir deine Hermes-Nummer frei. Leitest du dein Handy auf sie um, schalt die Umleitung vorher aus: Wähl ##61# oder ändere sie in der Telefon-App.",
    ],
    datum: "24.01.2027",
  },
  {
    sprache: "en",
    betreff: BETREFF_EN,
    eingang: "Received: 24 Dec 2026, 14:05 (Berlin time)",
    zeilen: ["Contract: Hermes Pro", "Type: ordinary cancellation", "Ends on: 24 Jan 2027"],
    saetze: [
      "Hello,",
      "we hereby confirm receipt of your cancellation.",
      "Until then you can use Hermes as before. After that, nothing more will be charged.",
      "When the contract ends, we release your Hermes number. If your phone forwards calls to it, switch the forwarding off before then: dial ##61# or change it in your phone app.",
    ],
    datum: "24 Jan 2027",
  },
]) {
  test(`Kündigung (${sprache}): das Kundenportal kündigt ein Pro-Abo zum Periodenende, nach dem Versandlauf hat der Kunde genau eine gestaltete Mail „${betreff}“ mit Eingang, Vertrag, Art und Wirksamkeit, Büste marcus ohne Schild`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    await mitHermes(t, { abos: [] }, async (hermes) => {
      await proGekauft(hermes, sprache);

      await stripeMeldet(hermes, gekuendigt({ sprache }));
      await hermes.kundenmailLauf();

      const mails = hermes.mailsAnKunden().slice(1);
      assert.equal(mails.length, 1, `nach der Kündigung kommt genau eine Mail; gekommen: ${betreffe(mails)}`);
      const [mail] = mails;
      assert.deepEqual(mail.to, [KAUF.mail], "die Mail geht an die Kontoadresse");
      assert.equal(mail.subject, betreff, "der Betreff bestätigt die Kündigung");
      const textzeilen = mail.text.split("\n");
      for (const zeile of [eingang, ...zeilen]) {
        assert.ok(textzeilen.includes(zeile), `der Text hat die Zeile „${zeile}“: ${mail.text}`);
      }
      assert.ok(mail.html, "die Mail geht auch als HTML hinaus, also gestaltet");
      assert.ok(mail.html.includes(`>${datum}</td>`), `das HTML nennt das Ende „${datum}“ ohne Uhrzeit: ${mail.html}`);
      for (const satz of saetze) {
        assert.ok(mail.text.includes(satz), `der Text enthält „${satz}“: ${mail.text}`);
        assert.ok(mail.html.includes(satz), `das HTML enthält „${satz}“: ${mail.html}`);
      }
      assert.ok(mail.html.includes("bueste-marcus.png"), "das HTML zeigt die Büste marcus");
      assert.ok(!mail.html.includes('class="schild"'), "das HTML hat kein Schild");
      const [zeile, ...weitere] = await kuendigungsZeilen(hermes);
      assert.equal(weitere.length, 0, "in der Ausgangsliste liegt genau eine Zeile zum Thema kuendigung");
      assert.ok(zeile?.versendet_at, "die Bestätigung ging über die Ausgangsliste hinaus und ist dort als versendet vermerkt");
    });
  });
}

test("Kündigung: die Stripe-Meldung allein verschickt noch nichts, die Bestätigung geht erst mit dem Versandlauf der Ausgangsliste hinaus", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt());

    assert.equal(kuendigungsmails(hermes).length, 0, `vor dem Versandlauf ist keine Bestätigung verschickt; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
    const zeilen = await kuendigungsZeilen(hermes);
    assert.equal(zeilen.length, 1, "die Bestätigung liegt als eine Zeile zum Thema kuendigung in der Ausgangsliste");
    assert.ok(zeilen[0].freigegeben_at, "die Zeile ist zum Versand freigegeben");

    await hermes.kundenmailLauf();
    assert.equal(kuendigungsmails(hermes).length, 1, "der Versandlauf verschickt die Bestätigung");
  });
});

test("Kündigung mehrfach gemeldet: dieselbe Kündigung kommt dreimal von Stripe, dazu der stündliche Abgleich und zwei Versandläufe, es kommt genau eine Bestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await stripeMeldet(hermes, gekuendigt(), { abgleich: true });
    await hermes.kundenmailLauf();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 1, `genau eine Kündigungsbestätigung; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.equal((await kuendigungsZeilen(hermes)).length, 1, "genau eine Zeile zum Thema kuendigung");
  });
});

test("Kündigung, Brevo antwortet beim ersten Versuch 500: der nächste Lauf nach Ablauf der Reservierung schickt die Bestätigung genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    hermes.anbieter.brevoScheitert("serverfehler");

    await stripeMeldet(hermes, gekuendigt());
    await hermes.kundenmailLaufOhneWarten();
    assert.equal(kuendigungsmails(hermes).length, 0, "Testaufbau: während der Störung kommt keine Bestätigung an");

    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();
    vorstellen(NACH_DER_RESERVIERUNG_MS);
    await hermes.kundenmailLaufOhneWarten();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 1, `nach der Störung kommt die Bestätigung genau einmal; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[0], "Eingegangen: 24.12.2026, 14:05 Uhr"), `der Eingang bleibt der Zeitpunkt der Kündigung, nicht der des Nachversands: ${mails[0].text}`);
  });
});

test("Kündigung, Rücknahme und erneute Kündigung: jede Kündigung bekommt ihre eigene Bestätigung, die zweite mit dem neuen Eingang", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await stripeMeldet(hermes, zurueckgenommen(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await stripeMeldet(hermes, gekuendigt({ canceled_at: ZWEITE_KUENDIGUNG_S }), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 2, `zwei Kündigungen ergeben zwei Bestätigungen; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[0], "Eingegangen: 24.12.2026, 14:05 Uhr"), `die erste nennt den ersten Eingang: ${mails[0].text}`);
    assert.ok(hatZeile(mails[1], "Eingegangen: 28.12.2026, 10:30 Uhr"), `die zweite nennt den neuen Eingang: ${mails[1].text}`);
  });
});

test("Bestandskunde beim Ausrollen, dessen Kündigung schon in der Abo-Kopie steht: Meldungen und Abgleich zur selben Kündigung lösen keine Bestätigung aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await hermes.anmelden();
    await hermes.store.setTenantSubscription(KAUF.tenant, {
      zustand: "aktiv",
      subscriptionId: KAUF.abo,
      planSlug: "business",
      currentPeriodEnd: ENDE_S,
      endetAm: ENDE_S,
      cancelAtPeriodEnd: true,
    });

    await stripeMeldet(hermes, gekuendigt(), { meldungen: 2, abgleich: true });
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    assert.equal(hermes.mailsAnKunden().length, 0, `der Bestandskunde bekommt keine Mail; gekommen: ${betreffe(hermes.mailsAnKunden())}`);
    assert.equal((await kuendigungsZeilen(hermes)).length, 0, "es liegt keine Zeile zum Thema kuendigung in der Ausgangsliste");
  });
});

test("Kündigung und Rücknahme, bevor der Versandlauf kam: der Kunde bekommt keine Kündigungsbestätigung mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt());
    assert.equal((await kuendigungsZeilen(hermes)).length, 1, "Testaufbau: die Bestätigung wartet in der Ausgangsliste auf den Versand");
    await stripeMeldet(hermes, zurueckgenommen());
    await hermes.kundenmailLauf();

    assert.equal(kuendigungsmails(hermes).length, 0, `die Kündigung gilt nicht mehr und wird nicht bestätigt; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
  });
});

test("Wechsel von Starter zu Pro und Kündigung in derselben Stripe-Meldung: die Bestätigung nennt den neuen Tarif Hermes Pro", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await gekauft(hermes, proAbo({ items: posten("starter", { current_period_end: ENDE_S }) }));

    await stripeMeldet(hermes, gekuendigt());
    await hermes.kundenmailLauf();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 1, `genau eine Kündigungsbestätigung; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[0], "Vertrag: Hermes Pro"), `gekündigt ist der Vertrag über Hermes Pro: ${mails[0].text}`);
  });
});

test("Kündigung, zu der Stripe kein Enddatum nennt: die Bestätigung kommt ohne die Angabe „Endet am“", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt({ items: posten("business") }));
    await hermes.kundenmailLauf();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 1, `genau eine Kündigungsbestätigung; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(!mails[0].text.includes("Endet am"), `der Text nennt kein erfundenes Ende: ${mails[0].text}`);
    assert.ok(!mails[0].html.includes("Endet am"), `das HTML nennt kein erfundenes Ende: ${mails[0].html}`);
  });
});

test("Kündigung zu einem festen Datum nach dem Periodenende: die Bestätigung nennt das feste Datum als Ende", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);

    await stripeMeldet(hermes, gekuendigt({ cancel_at_period_end: false, cancel_at: FESTES_ENDE_S }));
    await hermes.kundenmailLauf();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 1, `genau eine Kündigungsbestätigung; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[0], "Endet am: 10.02.2027"), `der Vertrag endet am festen Datum, nicht am Periodenende 24.01.2027: ${mails[0].text}`);
  });
});

test("Kündigung, Tarifwechsel, der die Kündigung aufhebt, und erneute Kündigung zum selben Periodenende: jede Kündigung bekommt ihre Bestätigung, eine Rücknahme-Mail kommt nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    await proGekauft(hermes);
    await stripeMeldet(hermes, gekuendigt());
    await hermes.kundenmailLauf();
    assert.equal(kuendigungsmails(hermes).length, 1, "Testaufbau: die erste Kündigung wurde bestätigt");

    const starter = posten("starter", { current_period_end: ENDE_S });
    await stripeMeldet(hermes, zurueckgenommen({ items: starter }));
    await hermes.kundenmailLauf();
    await stripeMeldet(hermes, gekuendigt({ items: starter, canceled_at: ZWEITE_KUENDIGUNG_S }));
    await hermes.kundenmailLauf();

    const mails = kuendigungsmails(hermes);
    assert.equal(mails.length, 2, `die zweite Kündigung zum selben Periodenende wird eigens bestätigt; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[1], "Eingegangen: 28.12.2026, 10:30 Uhr"), `die zweite nennt den neuen Eingang: ${mails[1].text}`);
    const ruecknahmen = hermes.mailsAnKunden().filter((mail) => mail.subject === "Deine Kündigung ist zurückgenommen");
    assert.equal(ruecknahmen.length, 0, `der Tarifwechsel ist keine Rücknahme; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
  });
});
