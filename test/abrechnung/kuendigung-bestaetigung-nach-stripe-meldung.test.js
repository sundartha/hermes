import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KUENDIGUNG,
  aboGeaendert,
  gekuendigtesAbo,
  mitHermes,
  pruefeDeutscheMail,
  pruefeEnglischeMail,
} from "../helpers/kuendigung-ueber-stripe-meldung.ts";

const HTTP_OK = 200;

async function kopie(store) {
  return (await store.tenantSubscription(KUENDIGUNG.tenant));
}

test("Kriterium 5: Stripe meldet die Kündigung im Portal, Sprache de am Abo, genau eine deutsche Bestätigung an die Kontoadresse", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo({ metadata: { sprache: "de" } })] }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);

    assert.equal((await kopie(h.store)).cancelAtPeriodEnd, true, "die Kopie hat die Kündigung vorgemerkt");
    assert.equal(h.anbieter.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt genau eine Bestätigung");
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

      assert.equal(h.anbieter.mails.length, 1, "die Stripe-Meldung zur Kündigung verschickt genau eine Bestätigung");
      pruefeEnglischeMail(h.anbieter.mails[0]);
    });
  });
}

test("Kriterium 5: dieselbe Meldung ein zweites Mal und eine weitere Meldung zum selben Abo verschicken keine zweite Mail", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    const meldung = aboGeaendert(gekuendigtesAbo());
    assert.equal((await h.sende(meldung)).status, HTTP_OK);
    assert.equal(h.anbieter.mails.length, 1, "die erste Meldung verschickt die Bestätigung");

    assert.equal((await h.sende(meldung)).status, HTTP_OK);
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);

    assert.equal(h.anbieter.mails.length, 1, "für dieselbe Kündigung geht keine zweite Bestätigung raus");
  });
});

test("Kriterium 5: hat die Kopie die Kündigung schon vorgemerkt, kommt keine Bestätigung; erst eine neue Kündigung nach der Rücknahme bekommt eine", async (t) => {
  const laufend = gekuendigtesAbo({ kuendigungZumEnde: false });
  await mitHermes(t, { abos: [gekuendigtesAbo()], kopie: { cancelAtPeriodEnd: true } }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    assert.deepEqual(h.anbieter.mails, [], "kein Übergang zur Kündigung, also keine Bestätigung");

    h.setzeAbos([laufend]);
    assert.equal((await h.sende(aboGeaendert(laufend))).status, HTTP_OK);
    assert.equal((await kopie(h.store)).cancelAtPeriodEnd, false, "die Kopie zeigt das Abo wieder ohne Kündigung");
    assert.deepEqual(h.anbieter.mails, [], "die Rücknahme verschickt keine Bestätigung");

    h.setzeAbos([gekuendigtesAbo()]);
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    assert.equal(h.anbieter.mails.length, 1, "die neue Kündigung nach der Rücknahme bekommt genau eine Bestätigung");
    pruefeDeutscheMail(h.anbieter.mails[0]);
  });
});

test("Kriterium 5: nimmt der Kunde die Kündigung im Portal zurück, geht keine weitere Bestätigung raus", async (t) => {
  const laufend = gekuendigtesAbo({ kuendigungZumEnde: false });
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    assert.equal(h.anbieter.mails.length, 1, "die Kündigung im Portal verschickt die Bestätigung");

    h.setzeAbos([laufend]);
    assert.equal((await h.sende(aboGeaendert(laufend))).status, HTTP_OK);

    assert.equal((await kopie(h.store)).cancelAtPeriodEnd, false, "die Kopie zeigt das Abo wieder ohne Kündigung");
    assert.equal(h.anbieter.mails.length, 1, "die Rücknahme verschickt keine Bestätigung");
  });
});

test("Kriterium 5: scheitert der Versand, verschickt der nächste Lauf von cancellation-mail die Bestätigung genau einmal", async (t) => {
  await mitHermes(t, { abos: [gekuendigtesAbo()] }, async (h) => {
    h.brevoFaelltAus();
    assert.equal((await h.sende(aboGeaendert(gekuendigtesAbo()))).status, HTTP_OK);
    assert.deepEqual(h.anbieter.mails, [], "der erste Versand ist gescheitert");
    assert.equal((await h.store.cancellationMailPending(KUENDIGUNG.tenant)).pending, true, "die Bestätigung bleibt offen vermerkt");

    h.brevoIstZurueck();
    await h.nachversand();

    assert.equal(h.anbieter.mails.length, 1, "der Lauf cancellation-mail verschickt die Bestätigung");
    pruefeDeutscheMail(h.anbieter.mails[0]);
    assert.equal((await h.store.cancellationMailPending(KUENDIGUNG.tenant)).pending, false);
  });
});
