import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import { HTTP_STOERUNG, kaufGemeldet, ZUSTIMMUNG } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { bestehendesKonto, EMAIL, ersetze, FREMDE_KONTEN, kaufe, KUNDE, UNKLARE_ABOS, WORKOS_AUSFAELLE } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { KAUF_COOKIE, leitetWeiter, meldetAn, meldetNichtAn, ZAHLUNGSSTATUS, ZIEL, ZUSTAND } from "../helpers/rueckkehr-nach-kauf.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;

async function siehtSeinAbo(hermes, sitzung) {
  const antwort = await hermes.hole(ZUSTAND, sitzung);
  assert.equal(antwort.status, HTTP_OK, antwort.body);
  const { accountEmail, subscription } = JSON.parse(antwort.body);
  assert.deepEqual(
    { accountEmail, tarif: subscription.planSlug, zustand: subscription.zustand },
    { accountEmail: EMAIL, tarif: "starter", zustand: "aktiv" },
    "der Käufer sieht seine E-Mail und sein Abo",
  );
}

const ZEITPUNKTE = [
  ["bevor Stripe den Kauf gemeldet hat", async () => {}],
  [
    "nachdem Stripe den Kauf gemeldet hat",
    async (hermes, kauf) => assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Hermes nimmt die Kaufmeldung an"),
  ],
];

for (const [wann, vorher] of ZEITPUNKTE) {
  test(`Kommt der Käufer vom Bezahlen zurück, ${wann}, ist er angemeldet und sieht Abo und E-Mail, und seine Nummer ist bestellt`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);
      await vorher(hermes, kauf);

      const antwort = await hermes.zurueck(kauf);

      const sitzung = meldetAn(antwort);
      const cookie = antwort.setCookie.find((zeile) => zeile.startsWith(sitzung));
      for (const schutz of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) assert.ok(cookie.includes(schutz), `die Sitzung ist geschützt (${schutz}): ${cookie}`);
      await siehtSeinAbo(hermes, sitzung);
      const { mandanten } = await hermes.bestand();
      assert.deepEqual([...new Set(hermes.bestellt)], [mandanten[0].id], "die Nummer ist für sein Konto bestellt");
    });
  });
}

test("Lädt der Käufer die Rückkehr mehrfach und meldet Stripe den Kauf dazwischen, bleibt es bei einem Konto, und jede Rückkehr meldet ihn an", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);

    const sitzungen = [meldetAn(await hermes.zurueck(kauf)), meldetAn(await hermes.zurueck(kauf))];
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    sitzungen.push(meldetAn(await hermes.zurueck(kauf)));

    for (const sitzung of sitzungen) await siehtSeinAbo(hermes, sitzung);
    const { mandanten, konten, workosNutzer, willkommensmails } = await hermes.bestand();
    assert.deepEqual(
      { mandanten: mandanten.length, konten: konten.length, nutzer: workosNutzer.length, begruessungen: willkommensmails.length },
      { mandanten: 1, konten: 1, nutzer: 1, begruessungen: 1 },
    );
  });
});

const FREMDE_BROWSER = [
  ["ohne Kauf-Cookie", () => []],
  [
    "mit dem Cookie einer anderen Kasse",
    (hermes) => {
      const anderer = hermes.anbieter.stripe.kaufAnlegen({ kunde: "cus_anderer_browser", preis: PREIS.starter, email: "anderer@kunde.de" });
      return [hermes.kaufCookie(anderer)];
    },
  ],
  ["mit der bloßen Kennung der Kasse ohne Unterschrift von Hermes", (_hermes, { sitzung }) => [`${KAUF_COOKIE}=${sitzung.id}`]],
  ["mit gefälschter Unterschrift", (_hermes, { sitzung }) => [`${KAUF_COOKIE}=${sitzung.id}.gefaelscht`]],
];

for (const [womit, cookies] of FREMDE_BROWSER) {
  test(`Öffnet ein anderer Browser die Rückkehr-Adresse ${womit}, wird er nicht angemeldet, der Browser des Käufers schon`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);

      for (const wann of ["vor", "nach"]) {
        const fremd = await hermes.zurueck(kauf, cookies(hermes, kauf));
        assert.deepEqual({ status: fremd.status, sitzung: fremd.sitzung }, { status: HTTP_NICHT_ANGEMELDET, sitzung: null }, `${wann} der Rückkehr des Käufers`);
        meldetAn(await hermes.zurueck(kauf));
      }
    });
  });
}

const stripeGestoert = () => ({ status: HTTP_STOERUNG, koerper: { error: { message: "Stripe gestört" } } });

const STRIPE_AUSFAELLE = [
  ["Stripe zeigt die Checkout-Sitzung nicht", "/v1/checkout/sessions"],
  ["Stripe zeigt die Abos nicht", "/v1/subscriptions"],
].map(([fall, pfad]) => [fall, pfad, stripeGestoert]);

const AUSFAELLE = [...WORKOS_AUSFAELLE.map(([ausfall, stoerung]) => [`WorkOS ${ausfall}`, "/user_management", stoerung]), ...STRIPE_AUSFAELLE];

for (const [ausfall, betroffen, stoerung] of AUSFAELLE) {
  test(`Bezahlt, aber ${ausfall}: Die Seite sagt, dass die Nummer gleich kommt, und nach der Störung meldet erneutes Laden den Käufer an`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);
      hermes.anbieter.stoere(({ pfad }) => (pfad.startsWith(betroffen) ? stoerung() : null));

      meldetNichtAn(await hermes.zurueck(kauf), ZIEL.GLEICH, "während der Störung wird der Käufer vertröstet, nicht zum erneuten Kauf aufgefordert");

      hermes.anbieter.stoerungBeheben();
      await siehtSeinAbo(hermes, meldetAn(await hermes.zurueck(kauf)));
    });
  });
}

const ANGEMELDETE_KAEUFER = [
  [
    "Ein Käufer, den schon sein Kauf angemeldet hat,",
    async (hermes) => {
      const kauf = kaufe(hermes);
      return { kauf, sitzung: meldetAn(await hermes.zurueck(kauf)) };
    },
  ],
  [
    "Ein Kunde, der angemeldet gekauft hat,",
    async (hermes) => {
      const { nutzer } = await bestehendesKonto(hermes, { stripeKunde: KUNDE });
      return { kauf: kaufe(hermes, { metadata: ZUSTIMMUNG }), sitzung: await hermes.anmelden(nutzer) };
    },
  ],
];

for (const [wer, vorbereiten] of ANGEMELDETE_KAEUFER) {
  test(`${wer} wird bei gestörtem Stripe nicht zum erneuten Kauf aufgefordert und bleibt angemeldet`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { kauf, sitzung } = await vorbereiten(hermes);
      const cookies = [hermes.kaufCookie(kauf), sitzung];
      hermes.anbieter.stoere(({ pfad }) => (pfad.startsWith("/v1/") ? stripeGestoert() : null));

      leitetWeiter(await hermes.zurueck(kauf, cookies), ZIEL.GLEICH, "ob der Kauf gelungen ist, lässt sich gerade nicht sagen");
      assert.equal((await hermes.hole(ZAHLUNGSSTATUS, sitzung)).status, HTTP_OK, "seine Sitzung gilt weiter");

      hermes.anbieter.stoerungBeheben();
      leitetWeiter(await hermes.zurueck(kauf, cookies), ZIEL.FERTIG, "nach der Störung sieht er seinen Kauf");
    });
  });
}

for (const [grund, abosBeiStripe] of UNKLARE_ABOS) {
  for (const [wann, vorher] of ZEITPUNKTE) {
    test(`Bezahlt, aber ${grund}, und der Käufer kommt zurück, ${wann}: Die Seite sagt, dass die Nummer gleich kommt, und sobald das Abo eindeutig ist, meldet erneutes Laden den Käufer an`, ZEITGRENZE, async (t) => {
      await mitHermes(t, async (hermes) => {
        const kauf = kaufe(hermes);
        await vorher(hermes, kauf);
        const { abos } = hermes.anbieter.stripe;
        abos.splice(0, abos.length, ...abosBeiStripe(kauf.abo));

        meldetNichtAn(await hermes.zurueck(kauf), ZIEL.GLEICH, "bei unklarem Abo wird der Käufer vertröstet");

        abos.splice(0, abos.length, kauf.abo);
        await siehtSeinAbo(hermes, meldetAn(await hermes.zurueck(kauf)));
      });
    });
  }
}

test("Hat der Käufer schon sein Konto und Stripe zeigt sein Abo gerade nicht, wird er nicht zu einem zweiten Kauf aufgefordert", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    meldetAn(await hermes.zurueck(kauf));
    ersetze(hermes.anbieter.stripe.abos, []);

    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.GLEICH, "der Kauf ist bezahlt, nur das Abo ist nicht zu erkennen");
  });
});

for (const [wem, vorbereiten] of FREMDE_KONTEN) {
  test(`Gehört die bezahlte E-Mail ${wem}, bekommt der Käufer keine Sitzung, sondern den Hinweis auf das vorhandene Konto`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      await vorbereiten(hermes);
      const kauf = kaufe(hermes);
      const vorher = await hermes.bestand();

      meldetNichtAn(await hermes.zurueck(kauf), ZIEL.KONTO_VORHANDEN, "eine nur eingetippte E-Mail öffnet kein fremdes Konto");
      assert.deepEqual(await hermes.bestand(), vorher, "am vorhandenen Konto ändert sich nichts");
    });
  });
}

for (const [zustand, sitzung] of [["noch offen", "open"], ["abgelaufen", "expired"]]) {
  test(`Ist die Bezahlung ${zustand}, bekommt der Besucher weder Konto noch Sitzung`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes, { sitzung });
      const vorher = await hermes.bestand();

      meldetNichtAn(await hermes.zurueck(kauf), ZIEL.FEHLGESCHLAGEN, "ohne Bezahlung gibt es nichts zu öffnen");
      assert.deepEqual(await hermes.bestand(), vorher, "weder Konto noch Mandant noch WorkOS-Nutzer");
    });
  });
}

for (const aboStatus of ["incomplete", "past_due"]) {
  test(`Läuft die Zahlung nach dem Abschluss noch (${aboStatus}), ist der Käufer angemeldet und wird nicht zum erneuten Kauf aufgefordert`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes, { aboStatus });

      const sitzung = meldetAn(await hermes.zurueck(kauf), ZIEL.GLEICH);

      const antwort = await hermes.hole(ZAHLUNGSSTATUS, sitzung);
      assert.equal(antwort.status, HTTP_OK, antwort.body);
      assert.deepEqual(hermes.bestellt, [], "die Nummer kommt erst mit der Zahlung");
    });
  });
}

for (const [aboStatus, ziel] of [["active", ZIEL.FERTIG], ["past_due", ZIEL.GLEICH]]) {
  test(`Ein Kunde, der angemeldet gekauft hat, kommt in seiner Sitzung zurück (Abo ${aboStatus}), und ohne seine Anmeldung öffnet das Kauf-Cookie nichts`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const { nutzer } = await bestehendesKonto(hermes, { stripeKunde: KUNDE });
      const angemeldet = await hermes.anmelden(nutzer);
      const kauf = kaufe(hermes, { metadata: ZUSTIMMUNG, aboStatus });

      const antwort = await hermes.zurueck(kauf, [hermes.kaufCookie(kauf), angemeldet]);
      leitetWeiter(antwort, ziel, "die Rückkehr des angemeldeten Kunden");
      assert.equal(antwort.sitzung, null, "er behält seine Sitzung und bekommt keine zweite");
      assert.equal((await hermes.hole(ZAHLUNGSSTATUS, angemeldet)).status, HTTP_OK);

      const abgemeldet = await hermes.zurueck(kauf);
      assert.deepEqual({ status: abgemeldet.status, sitzung: abgemeldet.sitzung }, { status: HTTP_NICHT_ANGEMELDET, sitzung: null });
    });
  });
}

const KAUF_RUECKKEHR = "kauf=ohne_anmeldung";
const protokollDerRueckkehr = ({ audits }) => audits.filter((eintrag) => eintrag.includes(KAUF_RUECKKEHR));

test("Ist das Abo schon beendet, wenn der Käufer zum ersten Mal vom Bezahlen zurückkommt, bekommt er weder Konto noch Sitzung, sondern die Meldung, dass der Kauf fehlschlug", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes, { aboStatus: "canceled" });
    const vorher = await hermes.bestand();

    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.FEHLGESCHLAGEN, "ein beendetes Abo öffnet kein Konto");
    assert.deepEqual(await hermes.bestand(), vorher, "weder Konto noch Mandant noch WorkOS-Nutzer");
  });
});

test("Endet das Abo, nachdem der Käufer zurückgekommen ist, gibt die Rückkehr-Adresse keine neue Sitzung mehr aus, sondern meldet den Kauf als fehlgeschlagen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    meldetAn(await hermes.zurueck(kauf));

    Object.assign(kauf.abo, { status: "canceled", ended_at: kauf.abo.start_date });

    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.FEHLGESCHLAGEN, "nach dem Ende des Abos öffnet das Kauf-Cookie das Konto nicht mehr");
  });
});

test("Zeigt Stripe die Abos nicht, nachdem der Kauf gemeldet wurde, wird der Käufer vertröstet und nicht angemeldet, das Prüfprotokoll vermerkt den Stripe-Fehler, und nach der Störung meldet erneutes Laden ihn an", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Ausgangslage: Stripe hat den Kauf gemeldet");
    const [mandant] = (await hermes.bestand()).mandanten;
    hermes.anbieter.stoere(({ pfad }) => (pfad.startsWith("/v1/subscriptions") ? stripeGestoert() : null));

    meldetNichtAn(await hermes.zurueck(kauf), ZIEL.GLEICH, "solange der Stand des Abos unbekannt ist, öffnet das Kauf-Cookie kein Konto");
    assert.deepEqual(
      protokollDerRueckkehr(hermes),
      [`self_service_subscribe tenant=${mandant.id} ${KAUF_RUECKKEHR} outcome=stripe_error`],
      "der Betreiber sieht im Prüfprotokoll, dass Stripe nicht antwortete",
    );

    hermes.anbieter.stoerungBeheben();
    await siehtSeinAbo(hermes, meldetAn(await hermes.zurueck(kauf)));
  });
});

test("Kommt der Käufer mit laufendem Abo zurück, vermerkt das Prüfprotokoll genau eine Rückkehr mit seinem Mandanten und dem Ergebnis aktiv", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);

    meldetAn(await hermes.zurueck(kauf));

    const [mandant] = (await hermes.bestand()).mandanten;
    assert.deepEqual(protokollDerRueckkehr(hermes), [`self_service_subscribe tenant=${mandant.id} ${KAUF_RUECKKEHR} outcome=aktiv`]);
  });
});

test("Öffnet ein Käufer, dessen Konto schon besteht, die Rückkehr einer zweiten, unbezahlten Kasse, bekommt er keine Sitzung und es ändert sich nichts", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK, "Ausgangslage: sein Konto besteht");
    const zweite = kaufe(hermes, { sitzung: "open", id: "cs_zweite_kasse" });
    const { abos } = hermes.anbieter.stripe;
    abos.splice(abos.indexOf(zweite.abo), 1);
    const vorher = await hermes.bestand();

    meldetNichtAn(await hermes.zurueck(zweite), ZIEL.FEHLGESCHLAGEN, "eine nicht bezahlte Kasse öffnet kein Konto, auch nicht das schon bestehende");
    assert.deepEqual(await hermes.bestand(), vorher, "am Bestand ändert sich nichts");
  });
});
