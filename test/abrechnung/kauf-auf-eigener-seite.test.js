import assert from "node:assert/strict";
import { test } from "node:test";

import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import {
  CUSTOMER,
  EINRICHTUNG_PREIS,
  EMAIL,
  KASSE,
  PREIS,
  PUBLIC_URL,
  SITZUNGEN_PFAD,
  STRIPE_METADATEN_HOECHSTLAENGE,
  VEROEFFENTLICHBARER_SCHLUESSEL,
  geoeffnet,
  kurz,
  meldeBereit,
  mitHermes,
  oeffne,
  sende,
  stripeNichtErreichbar,
  stripeStoerung,
  zahlungsstatus,
} from "../helpers/eigene-kasse.js";
import { LAENDER_MIT_EIGENER_NUMMER } from "../helpers/laender-mit-eigener-nummer.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";

const FASSUNG_MUSTER = /^[0-9a-f]{16}$/;
const EIN_TAG_S = 86_400;
const ERFUNDEN = { fassung: "0000000000000000" };
const WIDERRUF_ANFANG = {
  de: "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt.",
  en: "I expressly request that Sundartha begins providing the service before the withdrawal period expires.",
};
const FELDER_NUR_FUER_DIE_STRIPE_SEITE = ["success_url", "cancel_url", "custom_text", "consent_collection"];

const rueckkehrNach = (plan) =>
  `${PUBLIC_URL}/api/self-service/billing/return?session_id={CHECKOUT_SESSION_ID}&plan=${plan}`;

function einzigeAngelegte(stripe) {
  const angelegt = stripe.angelegt();
  assert.equal(angelegt.length, 1, `genau eine neue Checkout-Sitzung bei Stripe, sind aber ${angelegt.length}`);
  return angelegt[0].felder;
}

for (const [plan, tarifpreis] of Object.entries(PREIS)) {
  for (const sprache of ["de", "en"]) {
    test(`Kunde ohne Abo öffnet ${plan} auf unserer Seite (${sprache}): er bekommt client_secret, Schlüssel, seine E-Mail, die Länder mit eigener Landesnummer und den Zustimmungstext, die Sitzung hat Tarif und Einrichtung`, async () => {
      await mitHermes("ohne_abo", async (hermes, stripe) => {
        const antwort = await oeffne(hermes, plan, { sprache });

        assert.equal(antwort.status, 200, antwort.roh);
        const felder = einzigeAngelegte(stripe);
        const { zustimmung, nummernlaender, ...rest } = antwort.koerper;
        assert.deepEqual(rest, {
          kasse: stripe.ersteSitzung().id,
          clientSecret: stripe.ersteSitzung().client_secret,
          publishableKey: VEROEFFENTLICHBARER_SCHLUESSEL,
          email: EMAIL,
        });
        assert.deepEqual(nummernlaender?.toSorted(), LAENDER_MIT_EIGENER_NUMMER, "er erfährt vor dem Bezahlen genau die Länder, in denen Hermes eine eigene Landesnummer kauft");
        assert.ok(zustimmung?.text?.startsWith(WIDERRUF_ANFANG[sprache]), `Widerrufs-Wortlaut (${sprache}), ist aber ${JSON.stringify(zustimmung)}`);
        assert.match(zustimmung.fassung, FASSUNG_MUSTER, "der Wortlaut kommt mit seiner Fassung");
        assert.equal(felder.get("ui_mode"), "elements", "die Zahlungsfelder kommen auf unsere Seite, nicht auf die Bezahlseite von Stripe");
        assert.equal(felder.get("mode"), "subscription");
        assert.equal(felder.get("customer"), CUSTOMER, "die Sitzung gehört dem eigenen Stripe-Kunden");
        assert.equal(felder.get("line_items[0][price]"), tarifpreis);
        assert.equal(felder.get("line_items[0][quantity]"), "1");
        assert.equal(felder.get("line_items[1][price]"), EINRICHTUNG_PREIS, "die Einrichtung Rufnummer ist die zweite Position");
        assert.equal(felder.get("line_items[1][quantity]"), "1");
        assert.equal(felder.get("line_items[2][price]"), null, "genau zwei Positionen");
        assert.equal(felder.get("automatic_tax[enabled]"), "true", "Stripe berechnet die Steuer");
        assert.equal(felder.get("billing_address_collection"), "auto", "Stripe fragt nur die Adressfelder ab, die die Steuer braucht");
        assert.equal(felder.get("name_collection[individual][enabled]"), "true", "Stripe nimmt den Namen an, den der Käufer auf unserer Seite angibt");
        assert.equal(felder.get("name_collection[individual][optional]"), "true", "ein angemeldeter Kunde ohne Namensfeld kann trotzdem bezahlen");
        assert.equal(felder.get("return_url"), rueckkehrNach(plan), "nach einer Bankfreigabe kommt der Kunde über den bestehenden Abgleich zurück");
        const zugestimmt = [...felder.keys()].filter((feld) => feld.startsWith("metadata[zustimmung"));
        assert.deepEqual(zugestimmt, [], "beim Öffnen hat der Kunde noch nicht zugestimmt");
        const verboten = [...felder.keys()].filter((feld) => FELDER_NUR_FUER_DIE_STRIPE_SEITE.some((f) => feld.startsWith(f)));
        assert.deepEqual(verboten, [], "Felder, die Stripe bei ui_mode=elements ablehnt, fehlen");
      });
    });
  }
}

test("Pro hat einen neuen und einen alten Preis, ein Kunde ohne Abo kauft Pro: er bezahlt den neuen", async () => {
  await mitHermes(
    "ohne_abo",
    async (hermes, stripe) => {
      await geoeffnet(hermes, "business");
      assert.equal(einzigeAngelegte(stripe).get("line_items[0][price]"), "price_pro_neu");
    },
    { abrechnung: { stripeBusinessPriceId: `price_pro_neu,${PREIS.business}` } },
  );
});

test("das Öffnen bindet die Sitzung an diesen Browser: Cookie __Host-kauf, 24 Stunden, für Skripte und fremde Seiten nicht nutzbar", async () => {
  await mitHermes("ohne_abo", async (hermes) => {
    const { gesetzt } = await geoeffnet(hermes, "starter");
    const eigenschaften = gesetzt.split("; ").slice(1).sort();
    assert.deepEqual(eigenschaften, ["HttpOnly", `Max-Age=${EIN_TAG_S}`, "Path=/", "SameSite=Lax", "Secure"]);
  });
});

test("Kunde öffnet erst Starter, dann Pro: die Starter-Sitzung ist bei Stripe ungültig, bevor Pro entsteht, und nur Pro lässt sich noch bezahlen", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    const mitStarter = await geoeffnet(hermes, "starter");
    const mitPro = await geoeffnet(hermes, "business", { kauf: mitStarter.kauf });

    const [starter, pro] = stripe.sitzungen();
    assert.equal(starter.status, "expired", "die Starter-Sitzung lässt sich nicht mehr bezahlen");
    assert.equal(mitPro.koerper.clientSecret, pro.client_secret, "der Kunde bekommt die Pro-Sitzung");
    const ablaufBei = stripe.aufrufe.findIndex((a) => a.pfad === `${SITZUNGEN_PFAD}/${starter.id}/expire`);
    const anlegenBei = stripe.aufrufe.lastIndexOf(stripe.angelegt()[1]);
    assert.ok(ablaufBei !== -1 && ablaufBei < anlegenBei, "Stripe macht Starter ungültig, bevor Pro angelegt wird");

    assert.deepEqual(kurz(await meldeBereit(hermes, mitStarter)), { status: 409, koerper: { error: "checkout_expired" } });
    assert.deepEqual(kurz(await meldeBereit(hermes, mitPro)), { status: 200, koerper: { bereit: true } });
  });
});

test("Liegt bei Stripe noch eine offene Sitzung der alten Stripe-Bezahlseite und der Kunde öffnet unsere Seite: die alte Sitzung ist ungültig", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    stripe.sitzungAnlegen({ kunde: CUSTOMER, preis: PREIS.starter, elements: false });
    await geoeffnet(hermes, "business");

    const [bezahlseite, eigene] = stripe.sitzungen();
    assert.equal(bezahlseite.status, "expired", "die Sitzung der alten Bezahlseite lässt sich nicht mehr bezahlen");
    assert.equal(eigene.status, "open");
  });
});

test("Bezahlt der Kunde eine vor dem Umstieg geöffnete Stripe-Bezahlseite und kommt zurück: er landet bei seiner Nummer, und sein Abo ist aktiv", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    const { id } = stripe.sitzungAnlegen({ kunde: CUSTOMER, preis: PREIS.starter, elements: false });
    stripe.ersteWirdBezahlt();

    const zurueck = await request("GET", `${hermes.base}/api/self-service/billing/return?session_id=${id}&plan=starter`, { cookie: hermes.cookie });

    assert.equal(zurueck.status, 302, zurueck.body);
    fuehrtAuf(zurueck.location, mitTarif(ZIEL.FERTIG, "starter"), "der bezahlte Kauf ist abgeschlossen");
    const { planSlug, zustand } = await zahlungsstatus(hermes);
    assert.deepEqual({ planSlug, zustand }, { planSlug: "starter", zustand: "aktiv" });
  });
});

for (const [fall, stoerung] of [
  ["Stripe meldet beim Anlegen einen Fehler", stripeStoerung],
  ["Stripe ist beim Anlegen nicht erreichbar", stripeNichtErreichbar],
]) {
  test(`${fall}: 502 billing_unavailable und genau ein Versuch, eine Sitzung anzulegen`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      stripe.stoere("anlegen", stoerung);
      assert.deepEqual(kurz(await oeffne(hermes)), { status: 502, koerper: { error: "billing_unavailable" } });
      assert.equal(stripe.angelegt().length, 1, "Hermes legt keine zweite Sitzung an");
    });
  });
}

function mitMitschrift(ablauf) {
  const zeilen = [];
  const original = {};
  for (const art of ["log", "info", "warn", "error", "debug"]) {
    original[art] = console[art];
    console[art] = (...teile) => zeilen.push(teile.map((t) => (t instanceof Error ? `${t.message}\n${t.stack}` : String(t))).join(" "));
  }
  return Promise.resolve()
    .then(() => ablauf(zeilen))
    .finally(() => Object.assign(console, original));
}

test("der geheime Stripe-Schlüssel steht in keiner Antwort und keiner Logzeile, ob Kauf gelingt, abgelehnt wird oder Stripe scheitert", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    await mitMitschrift(async (zeilen) => {
      const offen = await geoeffnet(hermes, "starter");
      const antworten = [
        offen,
        await meldeBereit(hermes, offen),
        await meldeBereit(hermes, { ...offen, zustimmung: ERFUNDEN }),
        await sende(hermes, KASSE, { body: { sprache: "de" } }),
      ];
      stripe.stoere("festhalten", stripeStoerung);
      antworten.push(await meldeBereit(hermes, offen));
      stripe.stoere("anlegen", stripeStoerung);
      antworten.push(await oeffne(hermes, "business"));

      const [ersterAufruf] = stripe.aufrufe;
      const geheim = ersterAufruf.kopf.get("authorization")?.replace(/^Bearer /, "");
      assert.equal(geheim, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL, "Testaufbau: Hermes spricht Stripe mit dem geheimen Schlüssel an");
      assert.deepEqual(antworten.map((a) => a.status), [200, 200, 409, 400, 502, 502]);
      for (const antwort of antworten) assert.ok(!antwort.roh.includes(geheim), `Antwort ${antwort.status} enthält den geheimen Schlüssel`);
      const verraeterisch = zeilen.filter((zeile) => zeile.includes(geheim));
      assert.deepEqual(verraeterisch, [], "keine Logzeile enthält den geheimen Schlüssel");
    });
  });
});

test("ist kein veröffentlichbarer Schlüssel eingestellt: 503 publishable_key_unconfigured, und Stripe wird nicht gefragt", async () => {
  await mitHermes(
    "ohne_abo",
    async (hermes, stripe) => {
      assert.deepEqual(kurz(await oeffne(hermes)), { status: 503, koerper: { error: "publishable_key_unconfigured" } });
      assert.deepEqual(stripe.aufrufe, [], "ohne veröffentlichbaren Schlüssel keine Sitzung, die niemand bezahlen kann");
    },
    { abrechnung: { stripePublishableKey: "" } },
  );
});

const WIDERRUF_ERLISCHT = { de: /Widerrufsrecht.*erlischt/, en: /right of withdrawal.*expires/ };

for (const [sprache, erlischt] of Object.entries(WIDERRUF_ERLISCHT)) {
  test(`Kunde stimmt auf unserer Kaufseite zu (${sprache}): der Text sagt ihm, dass sein Widerrufsrecht erlöschen kann`, async () => {
    await mitHermes("ohne_abo", async (hermes) => {
      const { koerper } = await oeffne(hermes, "starter", { sprache });
      assert.match(koerper.zustimmung.text, erlischt, "ohne diesen Hinweis verliert der Kunde sein Widerrufsrecht nicht wirksam");
    });
  });
}

const NUR_PRIVAT = { de: /privat.*nicht für ein Unternehmen/, en: /private.*not for a business/ };

for (const [sprache, nurPrivat] of Object.entries(NUR_PRIVAT)) {
  test(`Hermes ist nur für Privatkunden (${sprache}): auf unserer Kaufseite bestätigt der Kunde die private Nutzung, und nach USt-IdNr. fragt Stripe nicht`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const { koerper } = await oeffne(hermes, "starter", { sprache });
      assert.match(koerper.zustimmung.text, nurPrivat);
      const steuerfelder = [...einzigeAngelegte(stripe).keys()].filter((feld) => feld.startsWith("tax_id_collection"));
      assert.deepEqual(steuerfelder, [], "kein Feld lädt Firmen zum Kauf ein");
    });
  });
}

test(`der Widerrufs-Wortlaut passt in jeder Sprache in ein Metadatenfeld von Stripe (höchstens ${STRIPE_METADATEN_HOECHSTLAENGE} Zeichen)`, async () => {
  await mitHermes("ohne_abo", async (hermes) => {
    for (const sprache of ["de", "en"]) {
      const { text } = (await geoeffnet(hermes, "starter", { sprache })).zustimmung;
      assert.ok(text.length <= STRIPE_METADATEN_HOECHSTLAENGE, `${sprache}: ${text.length} Zeichen, Stripe lehnt längere Metadaten ab`);
    }
  });
});
