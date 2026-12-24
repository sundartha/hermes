import { test } from "node:test";
import assert from "node:assert/strict";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import {
  BETREFF,
  KUENDIGUNG,
  aboGeaendert,
  gekuendigtesAbo,
  mitHermes,
  pruefeDeutscheMail,
  pruefeEnglischeMail,
} from "../helpers/kuendigung-ueber-stripe-meldung.ts";

const HTTP_OK = 200;
const HTTP_NICHT_DA = 404;
const ABO_SCHREIBEN = `/v1/subscriptions/${KUENDIGUNG.abo}`;
const NACH_DER_RESERVIERUNG_MS = 5 * 60 * 1000 + 1000;

async function kopie(store) {
  return (await store.tenantSubscription(KUENDIGUNG.tenant));
}

const bestaetigungen = (h) =>
  h.anbieter.mails.filter((mail) => mail.subject === BETREFF.deutsch || mail.subject === BETREFF.englisch);

for (const route of ["cancel", "resume"]) {
  test(`Kriterium 4: POST /api/self-service/billing/${route} gibt es nicht mehr, Stripe bekommt keine Kündigung von Hermes`, async (t) => {
    await mitHermes(t, { abos: [gekuendigtesAbo({ kuendigungZumEnde: false })] }, async (h) => {
      const antwort = await h.post(`/api/self-service/billing/${route}`, { sprache: "de" });

      assert.equal(antwort.status, HTTP_NICHT_DA, `die eigene Route ${route} antwortet 404`);
      const kuendigungen = h.anbieter.stripeSchreibzugriffe.filter((zugriff) => zugriff.pfad === ABO_SCHREIBEN);
      assert.deepEqual(kuendigungen, [], "kein POST /v1/subscriptions/<id> mit cancel_at_period_end");
      assert.equal((await kopie(h.store)).cancelAtPeriodEnd, false);
      assert.deepEqual(h.anbieter.mails, []);
    });
  });
}

test("Kriterium 5: Stripe meldet die Kündigung im Portal, Sprache de am Abo, genau eine deutsche Bestätigung an die Kontoadresse", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo({ metadata: { sprache: "de" } })] }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    await h.kundenmailLauf();

    assert.equal((await kopie(h.store)).cancelAtPeriodEnd, true, "die Kopie hat die Kündigung vorgemerkt");
    assert.equal(h.anbieter.mails.length, 1, "nach der Stripe-Meldung zur Kündigung verschickt der Versandlauf genau eine Bestätigung");
    pruefeDeutscheMail(h.anbieter.mails[0]);
  });
});

const ENGLISCHE_ABOS = [
  ["Sprache en am Abo", { sprache: "en" }],
  ["altes Abo mit Textfassung -en", { widerruf_beginn_text: KUENDIGUNG.textfassungEnglisch }],
  ["altes Abo mit Textfassung ohne Sprachendung", { widerruf_beginn_text: KUENDIGUNG.textfassungOhneSprache }],
  ["Abo ohne Sprachangabe", {}],
];

for (const [fall, metadata] of ENGLISCHE_ABOS) {
  test(`Kriterium 5: Stripe meldet die Kündigung im Portal, ${fall}, genau eine englische Bestätigung`, async (t) => {
    const abo = gekuendigtesAbo({ metadata });
    await mitHermes(t, { abos: [abo] }, async (h) => {
      assert.equal((await h.sende(aboGeaendert(abo))).status, HTTP_OK);
      await h.kundenmailLauf();

      assert.equal(h.anbieter.mails.length, 1, "nach der Stripe-Meldung zur Kündigung verschickt der Versandlauf genau eine Bestätigung");
      pruefeEnglischeMail(h.anbieter.mails[0]);
    });
  });
}

test("Kriterium 5: dieselbe Meldung ein zweites Mal und eine weitere Meldung zum selben Abo verschicken keine zweite Mail", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    const meldung = aboGeaendert(gekuendigtesAbo());
    assert.equal((await h.sende(meldung)).status, HTTP_OK);
    await h.kundenmailLauf();
    assert.equal(h.anbieter.mails.length, 1, "nach der ersten Meldung geht die Bestätigung raus");

    assert.equal((await h.sende(meldung)).status, HTTP_OK);
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    await h.kundenmailLauf();

    assert.equal(h.anbieter.mails.length, 1, "für dieselbe Kündigung geht keine zweite Bestätigung raus");
  });
});

test("Kriterium 5: hat die Kopie die Kündigung schon vorgemerkt, kommt keine Bestätigung; erst eine neue Kündigung nach der Rücknahme bekommt eine", async (t) => {
  const laufend = gekuendigtesAbo({ kuendigungZumEnde: false });
  await mitHermes(t, { abos: [gekuendigtesAbo()], kopie: { cancelAtPeriodEnd: true } }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    await h.kundenmailLauf();
    assert.deepEqual(bestaetigungen(h), [], "kein Übergang zur Kündigung, also keine Bestätigung");

    h.setzeAbos([laufend]);
    assert.equal((await h.sende(aboGeaendert(laufend))).status, HTTP_OK);
    await h.kundenmailLauf();
    assert.equal((await kopie(h.store)).cancelAtPeriodEnd, false, "die Kopie zeigt das Abo wieder ohne Kündigung");
    assert.deepEqual(bestaetigungen(h), [], "die Rücknahme verschickt keine Kündigungsbestätigung");

    h.setzeAbos([gekuendigtesAbo()]);
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    await h.kundenmailLauf();
    assert.equal(bestaetigungen(h).length, 1, "die neue Kündigung nach der Rücknahme bekommt genau eine Bestätigung");
    pruefeDeutscheMail(bestaetigungen(h)[0]);
  });
});

test("Kriterium 5: nimmt der Kunde die Kündigung im Portal zurück, geht keine weitere Bestätigung raus", async (t) => {
  const laufend = gekuendigtesAbo({ kuendigungZumEnde: false });
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    await h.kundenmailLauf();
    assert.equal(bestaetigungen(h).length, 1, "nach der Kündigung im Portal geht die Bestätigung raus");

    h.setzeAbos([laufend]);
    assert.equal((await h.sende(aboGeaendert(laufend))).status, HTTP_OK);
    await h.kundenmailLauf();

    assert.equal((await kopie(h.store)).cancelAtPeriodEnd, false, "die Kopie zeigt das Abo wieder ohne Kündigung");
    assert.equal(bestaetigungen(h).length, 1, "die Rücknahme verschickt keine weitere Kündigungsbestätigung");
  });
});

test("Kriterium 5: scheitert der Versand, verschickt ein späterer Lauf der Ausgangsliste die Bestätigung genau einmal", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    h.brevoFaelltAus();
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    await h.kundenmailVersuch();
    assert.deepEqual(h.anbieter.mails, [], "der erste Versand ist gescheitert");

    h.brevoIstZurueck();
    steuereTestUhr({ art: "vorstellen", ms: NACH_DER_RESERVIERUNG_MS });
    await h.kundenmailLauf();
    await h.kundenmailLauf();

    assert.equal(h.anbieter.mails.length, 1, "ein späterer Lauf verschickt die Bestätigung genau einmal");
    pruefeDeutscheMail(h.anbieter.mails[0]);
  });
});
