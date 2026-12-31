import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { ABOS_LESEN, HTTP_STOERUNG, SITZUNG_LESEN } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { angemeldetGekauft, bestehendesKonto, kaufe, MANDANT_SPERREN } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { leitetWeiter, ZIEL } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };

const TARIF_IN_DER_ADRESSE = [
  ["mit Starter", "&plan=starter", "starter"],
  ["mit Pro", "&plan=business", "business"],
  ["ohne Tarif", "", null],
  ["mit unbekanntem Tarif", "&plan=gold", null],
  ["mit zwei Tarifen", "&plan=starter&plan=business", null],
  ["mit einer fremden Adresse als Tarif", `&plan=${encodeURIComponent("https://boese.example")}`, null],
];

const stoere = ({ anbieter }, gestoert) =>
  anbieter.stoere(({ vorgang }) => (vorgang === gestoert ? { status: HTTP_STOERUNG, koerper: { error: { message: "Stripe gestört" } } } : null));

function besucher(hermes, angaben) {
  const kauf = kaufe(hermes, angaben);
  return (weitere) => hermes.zurueck({ ...kauf, ...weitere });
}

const angemeldeter = async (hermes, angaben) => (await angemeldetGekauft(hermes, angaben)).kommtZurueck;

const RUECKKEHREN_MIT_JEDEM_TARIF = [
  ["Ein Besucher mit laufendem Abo", "zu seiner Nummer", ZIEL.FERTIG, (hermes) => besucher(hermes)],
  ["Ein Angemeldeter mit laufendem Abo", "zu seiner Nummer", ZIEL.FERTIG, (hermes) => angemeldeter(hermes)],
  [
    "Ein Angemeldeter, dessen Abo Hermes gerade nicht speichern kann,",
    "zu seiner Nummer, die noch dauert,",
    ZIEL.GLEICH,
    async (hermes) => {
      const kommtZurueck = await angemeldeter(hermes);
      await hermes.db.exec(MANDANT_SPERREN);
      return kommtZurueck;
    },
  ],
];

for (const [wer, wohin, ziel, vorbereiten] of RUECKKEHREN_MIT_JEDEM_TARIF) {
  test(`${wer} kommt nach dem Bezahlen ${wohin} und behält dabei nur einen bekannten Tarif`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kommtZurueck = await vorbereiten(hermes);

      for (const [womit, tarifAngabe, tarif] of TARIF_IN_DER_ADRESSE) {
        const antwort = await kommtZurueck({ tarifAngabe });
        leitetWeiter({ ...antwort, tarif }, ziel, `Rückkehr ${womit}`);
      }
    });
  });
}

const WEITERE_RUECKKEHREN = [
  ["Ein Besucher mit offener Zahlung", "zu seiner Nummer, die noch dauert", ZIEL.GLEICH, (hermes) => besucher(hermes, { aboStatus: "past_due" })],
  [
    "Ein Besucher, dessen Kauf Hermes gerade nicht lesen kann,",
    "zu seiner Nummer, die noch dauert",
    ZIEL.GLEICH,
    (hermes) => {
      stoere(hermes, SITZUNG_LESEN);
      return besucher(hermes);
    },
  ],
  ["Ein Besucher, der nicht bezahlt hat,", "zurück zur Bezahlseite", ZIEL.FEHLGESCHLAGEN, (hermes) => besucher(hermes, { sitzung: "open" })],
  ["Ein Besucher mit beendetem Abo", "zurück zur Bezahlseite", ZIEL.FEHLGESCHLAGEN, (hermes) => besucher(hermes, { aboStatus: "canceled" })],
  [
    "Ein Besucher, dessen E-Mail zu einem anderen Konto gehört,",
    "zum Hinweis auf dieses Konto",
    ZIEL.KONTO_VORHANDEN,
    async (hermes) => {
      await bestehendesKonto(hermes);
      return besucher(hermes);
    },
  ],
  ["Ein Angemeldeter mit offener Zahlung", "zu seiner Nummer, die noch dauert", ZIEL.GLEICH, (hermes) => angemeldeter(hermes, { kauf: { aboStatus: "past_due" } })],
  [
    "Ein Angemeldeter, dessen Abo Stripe gerade nicht zeigt,",
    "zu seiner Nummer, die noch dauert",
    ZIEL.GLEICH,
    async (hermes) => {
      const kommtZurueck = await angemeldeter(hermes);
      stoere(hermes, ABOS_LESEN);
      return kommtZurueck;
    },
  ],
  ["Ein Angemeldeter, der nicht bezahlt hat,", "zurück zur Bezahlseite", ZIEL.FEHLGESCHLAGEN, (hermes) => angemeldeter(hermes, { kauf: { sitzung: "open" }, abos: () => [] })],
];

for (const [wer, wohin, ziel, vorbereiten] of WEITERE_RUECKKEHREN) {
  test(`${wer} kommt nach dem Bezahlen ${wohin}`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kommtZurueck = await vorbereiten(hermes);

      const antwort = await kommtZurueck({ tarifAngabe: "&plan=starter" });

      leitetWeiter({ ...antwort, tarif: "starter" }, ziel, wer);
    });
  });
}

const RUECKKEHR_OHNE_KAUFKENNUNG = "/api/self-service/billing/return?plan=starter";

const OHNE_KAUFKENNUNG = [
  ["Ein Besucher", 401, "unauthorized", async () => []],
  ["Ein Angemeldeter", 400, "session_id_required", async (hermes) => [await hermes.anmelden((await bestehendesKonto(hermes)).nutzer)]],
];

for (const [wer, status, fehler, anmeldung] of OHNE_KAUFKENNUNG) {
  test(`${wer} mit Kauf-Cookie bekommt ohne session_id in der Rückkehradresse eine klare Absage statt eines Serverfehlers`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const cookies = [...(await anmeldung(hermes)), hermes.kaufCookie(kaufe(hermes))];

      const antwort = await hermes.hole(RUECKKEHR_OHNE_KAUFKENNUNG, cookies.join("; "));

      assert.equal(antwort.status, status, antwort.body);
      assert.equal(JSON.parse(antwort.body).error, fehler);
    });
  });
}
