import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import { aboBeiStripe, ABOS_LESEN, HTTP_STOERUNG, SITZUNG_LESEN, ZUSTIMMUNG } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { bestehendesKonto, kaufe, KUNDE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { leitetWeiter, ZIEL } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const FREMDER_KUNDE = "cus_fremd";
const FRUEHERES_ABO = "sub_frueher";

const AUSFAELLE = [
  ["antwortet mit 500", () => ({ status: HTTP_STOERUNG, koerper: { error: { message: "Stripe kaputt" } } })],
  [
    "antwortet nicht in der Frist",
    () => {
      throw new DOMException("Die Frist ist abgelaufen", "TimeoutError");
    },
  ],
];

const MANDANT_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE UPDATE ON tenant FOR EACH ROW EXECUTE FUNCTION test_sperre();`;

const ersetze = (liste, inhalt) => liste.splice(0, liste.length, ...inhalt);

async function angemeldetGekauft(hermes, { kauf: angaben = {}, stripeKunde = KUNDE, gespeichert = null, abos = null } = {}) {
  const { stripe } = hermes.anbieter;
  const { nutzer, mandant } = await bestehendesKonto(hermes, { stripeKunde });
  const angemeldet = await hermes.anmelden(nutzer);
  const kauf = kaufe(hermes, { metadata: ZUSTIMMUNG, ...angaben });
  if (gespeichert) await hermes.store.setTenantSubscription(mandant, { planSlug: "starter", ...gespeichert });
  if (abos) ersetze(stripe.abos, abos(kauf.abo));
  return { kauf, kommtZurueck: () => hermes.zurueck(kauf, [angemeldet]) };
}

const stoere = ({ anbieter }, gestoert, ausfall) => anbieter.stoere(({ vorgang }) => (vorgang === gestoert ? ausfall() : null));

const protokollDerRueckkehr = ({ audits }) => audits.filter((eintrag) => eintrag.startsWith("self_service_subscribe "));

function bleibtInArbeit(antwort, grund) {
  leitetWeiter(antwort, ZIEL.GLEICH, `${grund}: der Kunde wird nicht zu einem zweiten Kauf aufgefordert`);
}

function istFehlgeschlagen(antwort, grund) {
  leitetWeiter(antwort, ZIEL.FEHLGESCHLAGEN, `${grund}: der Kunde erfährt, dass der Kauf nicht zustande kam`);
}

test("Kommt ein angemeldeter Kunde vom Bezahlen zurück und sein Abo ist aktiv, sieht er den Erfolg", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kommtZurueck } = await angemeldetGekauft(hermes);

    leitetWeiter(await kommtZurueck(), ZIEL.FERTIG, "das Abo ist aktiv");
  });
});

for (const aboStatus of ["past_due", "unpaid", "incomplete", "paused"]) {
  test(`Ist die Zahlung eines angemeldeten Kunden noch offen (${aboStatus}), wird er nicht zu einem zweiten Kauf aufgefordert`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kommtZurueck } = await angemeldetGekauft(hermes, { kauf: { aboStatus } });

      bleibtInArbeit(await kommtZurueck(), "die Zahlung ist offen");
      assert.deepEqual(hermes.bestellt, [], "die Nummer kommt erst mit der Zahlung");
    });
  });
}

test("Laufen bei Stripe zwei Abos eines angemeldeten Kunden, wird er nicht zu einem weiteren Kauf aufgefordert, und Hermes ändert nichts an Mandant und Abo", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kommtZurueck } = await angemeldetGekauft(hermes, {
      gespeichert: { subscriptionId: `sub_${KUNDE}` },
      abos: (abo) => [abo, aboBeiStripe({ id: "sub_zweites", kunde: KUNDE, preis: PREIS.business })],
    });
    const vorher = await hermes.bestand();

    bleibtInArbeit(await kommtZurueck(), "zwei Abos laufen");
    assert.deepEqual(await hermes.bestand(), vorher, "Status, gespeichertes Abo und Tarif bleiben");
    assert.deepEqual(hermes.bestellt, [], "keine Nummer bestellt");
  });
});

for (const [ausfall, antwortet] of AUSFAELLE) {
  test(`Kommt ein angemeldeter Kunde vom Bezahlen zurück und die Abo-Liste von Stripe ${ausfall}, wird er nicht zu einem zweiten Kauf aufgefordert`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kommtZurueck } = await angemeldetGekauft(hermes);
      const vorher = await hermes.bestand();
      stoere(hermes, ABOS_LESEN, antwortet);

      bleibtInArbeit(await kommtZurueck(), "Hermes kennt den Stand der Zahlung nicht");
      assert.deepEqual(await hermes.bestand(), vorher, "das gespeicherte Abo bleibt unverändert");
    });
  });
}

test("Kann Hermes das bezahlte Abo nicht speichern, wird der angemeldete Kunde nicht zu einem zweiten Kauf aufgefordert und sieht keinen Kartenfehler", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kommtZurueck } = await angemeldetGekauft(hermes);
    await hermes.db.exec(MANDANT_SPERREN);

    bleibtInArbeit(await kommtZurueck(), "die Datenbank nimmt nichts an");
  });
});

const KEIN_ABO_ZU_ERKENNEN = [
  ["Stripe zeigt noch kein Abo", { abos: () => [] }],
  ["Stripe zeigt nur ein beendetes, anderes Abo als das gespeicherte", { kauf: { aboStatus: "canceled" }, gespeichert: { subscriptionId: FRUEHERES_ABO } }],
  ["der Preis des Abos gehört zu keinem Tarif", { kauf: { preis: "price_unbekannt" } }],
  ["Hermes kennt den Status des Abos nicht", { kauf: { aboStatus: "neuer_status" } }],
];

for (const [lage, angaben] of KEIN_ABO_ZU_ERKENNEN) {
  test(`Hat ein angemeldeter Kunde den Kauf abgeschlossen, aber ${lage}, wird er nicht zu einem zweiten Kauf aufgefordert`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kommtZurueck } = await angemeldetGekauft(hermes, angaben);

      bleibtInArbeit(await kommtZurueck(), "der Kauf ist abgeschlossen");
      assert.deepEqual(hermes.bestellt, [], "ohne erkanntes Abo keine Nummer");
    });
  });
}

for (const [ausfall, antwortet] of AUSFAELLE) {
  test(`Zeigt Stripe kein Abo und die Frage nach dem Kauf ${ausfall}, wird der angemeldete Kunde nicht zu einem zweiten Kauf aufgefordert, und das Protokoll hält die Rückkehr fest`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kommtZurueck } = await angemeldetGekauft(hermes, { abos: () => [] });
      stoere(hermes, SITZUNG_LESEN, antwortet);

      bleibtInArbeit(await kommtZurueck(), "Hermes weiß nicht, ob der Kauf abgeschlossen ist");
      const protokoll = protokollDerRueckkehr(hermes);
      assert.equal(protokoll.length, 1, "genau ein Eintrag je Rückkehr");
      assert.match(protokoll[0], / outcome=weiss_nicht$/);
    });
  });
}

for (const [lage, sitzung] of [
  ["noch offen", "open"],
  ["abgelaufen", "expired"],
]) {
  test(`Zeigt Stripe kein Abo und der Kauf ist ${lage}, erfährt der angemeldete Kunde, dass der Kauf fehlschlug`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kommtZurueck } = await angemeldetGekauft(hermes, { kauf: { sitzung }, abos: () => [] });

      istFehlgeschlagen(await kommtZurueck(), `der Kauf ist ${lage}`);
    });
  });
}

test("Zeigt Stripe kein Abo und kennt den Kauf nicht, erfährt der angemeldete Kunde, dass der Kauf fehlschlug", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kommtZurueck } = await angemeldetGekauft(hermes, { abos: () => [] });
    const { stripe } = hermes.anbieter;
    ersetze(stripe.sitzungen, []);

    istFehlgeschlagen(await kommtZurueck(), "Stripe kennt den Kauf nicht");
  });
});

test("Ruft ein angemeldeter Kunde ohne Abo die Rückkehr mit dem abgeschlossenen Kauf eines anderen auf, gilt dieser nicht als seiner", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kommtZurueck } = await angemeldetGekauft(hermes, { kauf: { kunde: FREMDER_KUNDE } });

    istFehlgeschlagen(await kommtZurueck(), "der Kauf gehört einem anderen Kunden");
    assert.deepEqual(hermes.bestellt, [], "der fremde Kauf bestellt keine Nummer");
  });
});

for (const [lage, kunde] of [
  ["eines anderen Kunden", FREMDER_KUNDE],
  ["ohne Kunden", null],
]) {
  test(`Ruft ein Angemeldeter, der bei Stripe noch kein Kunde ist, die Rückkehr mit einem abgeschlossenen Kauf ${lage} auf, gilt dieser nicht als seiner`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kauf, kommtZurueck } = await angemeldetGekauft(hermes, { stripeKunde: null });
      Object.assign(kauf.sitzung, { customer: kunde });

      istFehlgeschlagen(await kommtZurueck(), "der Angemeldete hat nichts gekauft");
      assert.deepEqual(hermes.bestellt, [], "keine Nummer bestellt");
    });
  });
}

test("Ist das gespeicherte Abo eines angemeldeten Kunden beendet, führt die Rückkehr nicht auf eine laufende Zahlung", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { kommtZurueck } = await angemeldetGekauft(hermes, {
      kauf: { aboStatus: "canceled" },
      gespeichert: { subscriptionId: `sub_${KUNDE}`, zustand: "aktiv" },
    });

    istFehlgeschlagen(await kommtZurueck(), "das Abo ist beendet");
  });
});
