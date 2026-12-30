import { test } from "node:test";
import assert from "node:assert/strict";

import { KAUF, aboAngelegt, aboBeendet, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const ERSTER_KAUF_S = Date.UTC(2026, 11, 24, 23, 30) / 1000;
const ERSTER_KAUF_IN_BERLIN = "25.12.2026";
const ZWEITER_KAUF_S = Date.UTC(2027, 2, 10, 12, 0) / 1000;
const ZWEITER_KAUF_IN_BERLIN = "10.03.2027";
const ZWEITES_ABO = "sub_vertrag_kauf_2";
const WEITERE_LAEUFE = 3;
const BETREFF = "Deine Bestellbestätigung für Hermes";
const HINWEIS_AUF_PDF = "Die Widerrufsbelehrung und unsere AGB hängen als PDF an dieser E-Mail.";

const vertragsbestaetigungen = (hermes) => hermes.mailsAnKunden().filter((mail) => mail.subject === BETREFF);

function vertragskopf(text) {
  const ende = text.indexOf(HINWEIS_AUF_PDF);
  assert.ok(ende > 0, "Testaufbau: der Hinweis auf das PDF steht in der Mail, davor steht der Vertragsinhalt");
  return text.slice(0, ende);
}

const offenerKauf = (weiteres = {}) => gekauftesAbo({ status: "incomplete", abgeschlossen: ERSTER_KAUF_S, ...weiteres });
const bezahlterKauf = (weiteres = {}) => gekauftesAbo({ status: "active", abgeschlossen: ERSTER_KAUF_S, ...weiteres });

async function vieleLaeufe(hermes) {
  for (let lauf = 0; lauf < WEITERE_LAEUFE; lauf += 1) {
    await hermes.stuendlicherAbgleich();
    await hermes.kundenmailLauf();
  }
}

async function zuerstOffen(hermes) {
  angenommen(await hermes.sende(aboAngelegt(offenerKauf())), "die Meldung zum Kauf mit offener Zahlung wird angenommen");
  await hermes.kundenmailLauf();
  assert.equal(vertragsbestaetigungen(hermes).length, 0, "solange die erste Zahlung offen ist, geht keine Vertragsbestätigung hinaus");
}

function angenommen(antwort, meldung) {
  assert.equal(antwort.status, HTTP_OK, meldung);
}

const WEGE_ZUM_AKTIVWERDEN = [
  {
    weg: "über die Stripe-Meldung",
    aktivWerden: async (hermes) => {
      hermes.stripeMeldet([bezahlterKauf()]);
      angenommen(await hermes.sende(aboGeaendert(bezahlterKauf())), "die Meldung zum Aktivwerden wird angenommen");
    },
  },
  {
    weg: "über den stündlichen Abgleich",
    aktivWerden: async (hermes) => {
      hermes.stripeMeldet([bezahlterKauf()]);
      await hermes.stuendlicherAbgleich();
    },
  },
  {
    weg: "über die Rückkehr von der Bezahlseite",
    aktivWerden: async (hermes) => {
      hermes.stripeMeldet([bezahlterKauf()]);
      const rueckkehr = await hermes.kehreZurueck("starter");
      assert.equal(rueckkehr.status, HTTP_FOUND, "die Rückkehr leitet weiter");
      fuehrtAuf(rueckkehr.ziel, mitTarif(ZIEL.FERTIG, "starter"), "die Rückkehr meldet dem Kunden den gelungenen Kauf");
    },
  },
];

for (const { weg, aktivWerden } of WEGE_ZUM_AKTIVWERDEN) {
  test(`Zuerst offene Zahlung, dann gelungen ${weg}: solange die Zahlung offen ist, kommt keine Vertragsbestätigung; mit dem Aktivwerden kommt genau eine`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    await mitHermes(t, { abos: [offenerKauf()] }, async (hermes) => {
      await zuerstOffen(hermes);

      await aktivWerden(hermes);
      await hermes.kundenmailLauf();
      await hermes.kundenmailLauf();

      const mails = vertragsbestaetigungen(hermes);
      assert.equal(mails.length, 1, `mit dem Aktivwerden geht genau eine Vertragsbestätigung hinaus; an den Kunden gingen: ${JSON.stringify(hermes.mailsAnKunden().map((m) => m.subject))}`);
      assert.ok(mails[0].text.includes(ERSTER_KAUF_IN_BERLIN), "sie nennt das Datum des Kaufs");
      assert.equal(await hermes.kontoStatus(), "active", "das Konto ist frei");
    });
  });
}

test("Erste Zahlung scheitert endgültig (incomplete → incomplete_expired): es kommt nie eine Vertragsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [offenerKauf()] }, async (hermes) => {
    await zuerstOffen(hermes);

    const verfallen = offenerKauf({ status: "incomplete_expired" });
    hermes.stripeMeldet([verfallen]);
    angenommen(await hermes.sende(aboGeaendert(verfallen)), "die Meldung zum verfallenen Kauf wird angenommen");
    await vieleLaeufe(hermes);

    assert.equal(hermes.mailsAnKunden().length, 0, "der Kunde bekommt keine Mail");
  });
});

test("Bestandskunde: ein Abo, das beim Ausrollen schon lief, bekommt auch nach Meldungen, Abgleich, Rückkehr und vielen Läufen keine Vertragsbestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [bezahlterKauf()], laufendesAbo: { id: KAUF.abo } }, async (hermes) => {
    hermes.stripeMeldet([bezahlterKauf()]);
    angenommen(await hermes.sende(aboGeaendert(bezahlterKauf())), "die Meldung wird angenommen");
    await hermes.kehreZurueck("starter");
    await vieleLaeufe(hermes);

    assert.equal(vertragsbestaetigungen(hermes).length, 0, "keine Vertragsbestätigung für ein schon laufendes Abo");
  });
});

const AENDERUNGEN_AM_LAUFENDEN_ABO = [
  {
    fall: "Folgezahlung scheitert und gelingt wieder (active → past_due → active)",
    staende: [bezahlterKauf({ status: "past_due" }), bezahlterKauf()],
  },
  {
    fall: "Tarifwechsel Starter → Pro mit derselben Abo-Kennung",
    staende: [bezahlterKauf({ tarif: "business" })],
  },
  {
    fall: "Kündigung zum Ende und deren Rücknahme",
    staende: [bezahlterKauf({ cancel_at_period_end: true }), bezahlterKauf({ cancel_at_period_end: false })],
  },
];

for (const { fall, staende } of AENDERUNGEN_AM_LAUFENDEN_ABO) {
  test(`${fall}: es bleibt bei der einen Vertragsbestätigung vom Kauf, auch nach vielen Läufen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.method(console, "error", () => {});
    await mitHermes(t, { abos: [bezahlterKauf()] }, async (hermes) => {
      angenommen(await hermes.sende(aboAngelegt(bezahlterKauf())), "der Kauf wird angenommen");
      await hermes.kundenmailLauf();
      assert.equal(vertragsbestaetigungen(hermes).length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");

      for (const stand of staende) {
        hermes.stripeMeldet([stand]);
        angenommen(await hermes.sende(aboGeaendert(stand)), "die Meldung zur Änderung wird angenommen");
        await vieleLaeufe(hermes);
      }

      assert.equal(vertragsbestaetigungen(hermes).length, 1, "keine weitere Vertragsbestätigung");
    });
  });
}

test("Neuer Vertrag nach Vertragsende: wer nach dem Ende seines Abos ein neues abschließt, bekommt eine zweite Vertragsbestätigung mit dem Datum des neuen Kaufs", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [bezahlterKauf()] }, async (hermes) => {
    angenommen(await hermes.sende(aboAngelegt(bezahlterKauf())), "der erste Kauf wird angenommen");
    await hermes.kundenmailLauf();

    const beendet = bezahlterKauf({ status: "canceled" });
    hermes.stripeMeldet([beendet]);
    angenommen(await hermes.sende(aboBeendet(beendet)), "das Vertragsende wird angenommen");
    await hermes.kundenmailLauf();

    const neu = gekauftesAbo({ id: ZWEITES_ABO, abgeschlossen: ZWEITER_KAUF_S });
    hermes.stripeMeldet([beendet, neu]);
    angenommen(await hermes.sende(aboAngelegt(neu)), "der neue Kauf wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = vertragsbestaetigungen(hermes);
    assert.equal(mails.length, 2, "für den neuen Vertrag kommt eine zweite Vertragsbestätigung");
    assert.ok(mails[0].text.includes(ERSTER_KAUF_IN_BERLIN), "die erste nennt das Datum des ersten Kaufs");
    assert.ok(mails[1].text.includes(ZWEITER_KAUF_IN_BERLIN), `die zweite nennt das Datum des neuen Kaufs (${ZWEITER_KAUF_IN_BERLIN})`);
    assert.ok(!mails[1].text.includes(ERSTER_KAUF_IN_BERLIN), "die zweite nennt nicht das Datum des ersten Kaufs");
  });
});

test("Zwei Instanzen: dieselbe Meldung zum Aktivwerden kommt gleichzeitig auf zwei Instanzen an, der stündliche Abgleich läuft mit, dann laufen zwei Versandläufe gleichzeitig: genau eine Zeile und genau eine Mail", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [offenerKauf()], zweiteInstanz: true }, async (hermes) => {
    await zuerstOffen(hermes);

    hermes.stripeMeldet([bezahlterKauf()]);
    const meldung = aboGeaendert(bezahlterKauf());
    const [erste, zweite] = await Promise.all([
      hermes.erste.sende(meldung),
      hermes.zweite.sende(meldung),
      hermes.stuendlicherAbgleich(hermes.zweite),
    ]);
    angenommen(erste, "die erste Instanz nimmt die Meldung an");
    angenommen(zweite, "die zweite Instanz nimmt die Meldung an");

    await Promise.all([hermes.erste.lauf("kundenmail"), hermes.zweite.lauf("kundenmail")]);
    await hermes.freigegebeneVersendet();

    assert.equal((await hermes.zeilen()).length, 1, "genau eine Zeile in kundenmail");
    assert.equal(vertragsbestaetigungen(hermes).length, 1, "genau eine Vertragsbestätigung");
  });
});

test("Tarif beim Aktivwerden: wechselt der Kauf, solange die Zahlung offen ist, von Starter auf Pro, nennt die Vertragsbestätigung Pro mit seinem Preis", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  await mitHermes(t, { abos: [offenerKauf({ tarif: "starter" })] }, async (hermes) => {
    await zuerstOffen(hermes);

    const pro = bezahlterKauf({ tarif: "business" });
    hermes.stripeMeldet([pro]);
    angenommen(await hermes.sende(aboGeaendert(pro)), "die Meldung zum Aktivwerden wird angenommen");
    await hermes.kundenmailLauf();

    const mails = vertragsbestaetigungen(hermes);
    assert.equal(mails.length, 1, "genau eine Vertragsbestätigung");
    const kopf = vertragskopf(mails[0].text);
    assert.ok(kopf.includes("Pro"), `der Vertragsinhalt nennt den Tarif Pro: ${JSON.stringify(kopf)}`);
    assert.ok(kopf.includes("19,99 €"), "der Vertragsinhalt nennt den Preis von Pro");
    const enthalten = kopf.split("\n").filter((zeile) => zeile.startsWith("Enthalten:"));
    assert.deepEqual(enthalten, ["Enthalten: 1 Rufnummer"], "zu einem früheren Preis mit 120 Minuten nennt der Vertragsinhalt weder Minuten noch ein Verhältnis zu Starter");
    assert.ok(!kopf.includes("Starter"), "der Vertragsinhalt nennt nicht den Tarif vom Beginn des Kaufs");
    assert.ok(!kopf.includes("4,99 €"), "der Vertragsinhalt nennt nicht den Preis vom Beginn des Kaufs");
  });
});
