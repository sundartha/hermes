import assert from "node:assert/strict";
import { test } from "node:test";

import { WORKOS_VERWALTUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import { aboBeiStripe, aboGemeldet, ANLEGEN, HTTP_STOERUNG, kaufGemeldet, ZUSTIMMUNG } from "../helpers/kauf-ohne-anmeldung-anbieter.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const ZAHLUNGSSTATUS = "/api/self-service/billing/status?sprache=de";
const KUNDE = "cus_kauf_ohne_konto";
const ANDERER_KUNDE = "cus_anderer_kauf";
const EMAIL_WIE_EINGETIPPT = "Max.Muster@Kunde.DE";
const EMAIL = "max.muster@kunde.de";

const kaufe = ({ anbieter }, angaben = {}) =>
  anbieter.stripe.kaufAnlegen({ kunde: KUNDE, preis: PREIS.starter, email: EMAIL_WIE_EINGETIPPT, ...angaben });

const verlorenGegangen = ({ anbieter }, meldung) => anbieter.stripe.ereignisse.push(meldung);

const workosNutzer = ({ anbieter }) => anbieter.workos.nutzer;

const mandantZu = ({ mandanten }, kunde = KUNDE) => mandanten.filter((mandant) => mandant.stripe_customer_id === kunde);

const abostand = ({ status, abo_zustand: zustand, stripe_plan_slug: tarif, stripe_subscription_id: abo }) => ({ status, zustand, tarif, abo });

async function genauEinKonto(hermes, { abo }) {
  const bestand = await hermes.bestand();
  const gekauft = mandantZu(bestand);
  assert.equal(gekauft.length, 1, "zum bezahlten Kauf gehört genau ein Mandant");
  const [mandant] = gekauft;
  assert.deepEqual(abostand(mandant), { status: "active", zustand: "aktiv", tarif: "starter", abo: abo.id });
  const nutzer = bestand.workosNutzer.filter(({ external_id: kennung }) => kennung === KUNDE);
  assert.equal(nutzer.length, 1, "bei WorkOS gibt es zu diesem Kauf genau einen Nutzer");
  assert.deepEqual(
    bestand.konten.map(({ sub, tenant_id: tenant, email }) => ({ sub, tenant, email })),
    [{ sub: nutzer[0].id, tenant: mandant.id, email: EMAIL }],
    "das Konto gehört dem WorkOS-Nutzer des Käufers",
  );
  assert.equal(bestand.mandanten.length, 1, "kein weiterer Mandant");
  assert.deepEqual([...new Set(hermes.bestellt)], [mandant.id], "die Nummer ist für diesen Mandanten bestellt");
  return mandant;
}

async function andererKaufGelingt(hermes) {
  const kauf = hermes.anbieter.stripe.kaufAnlegen({ kunde: ANDERER_KUNDE, preis: PREIS.starter, email: "gegenprobe@kunde.de" });
  assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
  assert.equal(mandantZu(await hermes.bestand(), ANDERER_KUNDE).length, 1, "Gegenprobe: ein gewöhnlicher Kauf ohne Anmeldung legt im selben Aufbau ein Konto an");
}

for (const { tarif, sprache } of [
  { tarif: "starter", sprache: "de" },
  { tarif: "business", sprache: "en" },
]) {
  test(`Wer ${tarif} ohne Anmeldung bezahlt (${sprache}), hat danach Konto, Abo, bestellte Nummer und Willkommensmail und sieht das Abo nach der ersten Anmeldung`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes, { preis: PREIS[tarif], sprache });

      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);

      assert.equal(hermes.anbieter.angelegt.length, 1, "WorkOS bekommt genau einen Auftrag, den Käufer als Nutzer anzulegen");
      const [{ email_verified: bestaetigt, ...nutzer }] = hermes.anbieter.angelegt;
      assert.deepEqual(nutzer, { email: EMAIL, first_name: "Max", last_name: "Muster", external_id: KUNDE });
      assert.notEqual(bestaetigt, true, "eine nur eingetippte E-Mail gilt nicht als bestätigt");

      const bestand = await hermes.bestand();
      const [mandant] = mandantZu(bestand);
      assert.ok(mandant, "es gibt einen Mandanten mit dem Stripe-Kunden des Kaufs");
      assert.deepEqual(abostand(mandant), { status: "active", zustand: "aktiv", tarif, abo: kauf.abo.id });
      assert.deepEqual([mandant.owner_name, mandant.first_name], ["Max Muster", "Max"], "der Name aus dem Kauf steht am Konto");
      assert.deepEqual(hermes.bestellt, [mandant.id], "die Nummer ist bestellt");
      assert.deepEqual(bestand.willkommensmails, [{ tenant_id: mandant.id, sprache }], "eine Willkommensmail in der Sprache des Kaufs ist vorgemerkt");

      const sitzung = await hermes.anmelden(hermes.anbieter.workos.mitKennung(KUNDE));
      const antwort = await hermes.hole(ZAHLUNGSSTATUS, sitzung);
      assert.equal(antwort.status, HTTP_OK, antwort.body);
      const { planSlug, status } = JSON.parse(antwort.body);
      assert.deepEqual({ planSlug, status }, { planSlug: tarif, status: "active" }, "nach der Anmeldung über WorkOS sieht der Käufer sein Abo");
      assert.equal((await hermes.bestand()).mandanten.length, 1, "die erste Anmeldung legt keinen zweiten Mandanten an");
    });
  });
}

test("Geht die Stripe-Meldung zum Kauf verloren, legt der stündliche Abgleich das Konto an", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    verlorenGegangen(hermes, kaufGemeldet(kauf));

    await hermes.stuendlicherLauf();

    const mandant = await genauEinKonto(hermes, kauf);
    assert.deepEqual((await hermes.bestand()).willkommensmails, [{ tenant_id: mandant.id, sprache: "de" }]);
  });
});

test("Kommt die Meldung zum Abo vor dem Abschluss der Bezahlung an, entsteht erst mit dem Abschluss ein Konto, und weitere Meldungen ändern daran nichts", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes, { sitzung: "open" });
    const vorher = await hermes.bestand();

    assert.equal((await hermes.stripeMeldet(aboGemeldet(kauf))).status, HTTP_OK);
    assert.deepEqual(await hermes.bestand(), vorher, "vor dem Abschluss der Bezahlung entsteht nichts, auch nicht bei WorkOS");

    kauf.sitzung.status = "complete";
    for (const meldung of [kaufGemeldet(kauf), kaufGemeldet(kauf), aboGemeldet(kauf)]) {
      assert.equal((await hermes.stripeMeldet(meldung)).status, HTTP_OK);
    }
    await genauEinKonto(hermes, kauf);
    assert.equal((await hermes.bestand()).willkommensmails.length, 1, "der Käufer wird nur einmal begrüßt");
  });
});

const WORKOS_AUSFAELLE = [
  ["antwortet mit 500", () => ({ status: HTTP_STOERUNG, koerper: { message: "Internal Server Error" } })],
  [
    "antwortet gar nicht",
    () => {
      throw new TypeError("fetch failed");
    },
  ],
];

for (const [ausfall, stoerung] of WORKOS_AUSFAELLE) {
  test(`WorkOS ${ausfall}: Stripe soll die Meldung wiederholen, es entsteht kein halbes Konto, und nach der Störung holt der stündliche Abgleich das Konto nach`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);
      const vorher = await hermes.bestand();
      hermes.anbieter.stoere(({ pfad }) => (pfad.startsWith("/user_management/") ? stoerung() : null));

      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_NICHT_VERFUEGBAR, "mit 503 wiederholt Stripe die Meldung");
      assert.deepEqual(await hermes.bestand(), vorher, "kein Konto, kein Mandant, keine Willkommensmail");
      assert.deepEqual(hermes.bestellt, [], "keine Nummer ohne Konto");
      assert.ok(!hermes.protokoll.join("\n").includes(WORKOS_VERWALTUNG_SCHLUESSEL), "der WorkOS-Schlüssel steht nicht im Log");

      hermes.anbieter.stoerungBeheben();
      verlorenGegangen(hermes, kaufGemeldet(kauf));
      await hermes.stuendlicherLauf();
      await genauEinKonto(hermes, kauf);
    });
  });
}

test("Geht die Antwort von WorkOS auf das Anlegen verloren, nutzt die nächste Meldung den schon angelegten Nutzer", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    hermes.anbieter.stoere(({ vorgang, ausfuehren }) => {
      if (vorgang !== ANLEGEN) return null;
      ausfuehren();
      throw new TypeError("fetch failed");
    });
    await hermes.stripeMeldet(kaufGemeldet(kauf));
    assert.equal(workosNutzer(hermes).length, 1, "Ausgangslage: der Nutzer ist bei WorkOS angelegt, nur die Antwort fehlt");
    hermes.anbieter.stoerungBeheben();

    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    await genauEinKonto(hermes, kauf);
    assert.equal(workosNutzer(hermes).length, 1);
  });
});

const KONTEN_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE INSERT ON account FOR EACH ROW EXECUTE FUNCTION test_sperre();`;
const KONTEN_FREIGEBEN = "DROP TRIGGER test_sperre ON account";

async function abbruchNachWorkos(hermes, kauf) {
  await hermes.db.exec(KONTEN_SPERREN);
  assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_NICHT_VERFUEGBAR, "scheitert das Speichern, wiederholt Stripe die Meldung");
  const { mandanten, konten, willkommensmails } = await hermes.bestand();
  assert.deepEqual({ mandanten, konten, willkommensmails }, { mandanten: [], konten: [], willkommensmails: [] }, "es bleibt kein halbes Konto zurück");
  assert.equal(workosNutzer(hermes).length, 1, "Ausgangslage: der Nutzer ist bei WorkOS schon angelegt");
  await hermes.db.exec(KONTEN_FREIGEBEN);
}

test("Scheitert das Speichern des Kontos nach dem Anlegen bei WorkOS, bleibt nichts Halbes zurück, und die nächste Meldung nutzt denselben Nutzer", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    await abbruchNachWorkos(hermes, kauf);

    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    await genauEinKonto(hermes, kauf);
    assert.equal(hermes.anbieter.angelegt.length, 1, "der Nutzer wird nicht noch einmal angelegt");
  });
});

test("Meldet sich der Käufer nach einem abgebrochenen Lauf selbst an, landet sein Kauf in genau dem Konto, das er dabei bekommen hat", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    await abbruchNachWorkos(hermes, kauf);
    await hermes.anmelden(hermes.anbieter.workos.mitKennung(KUNDE));
    const [vorDemKauf] = (await hermes.bestand()).mandanten;
    assert.equal(vorDemKauf.stripe_customer_id, null, "Ausgangslage: sein Mandant kennt den Kauf noch nicht");

    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    const mandant = await genauEinKonto(hermes, kauf);
    assert.equal(mandant.id, vorDemKauf.id);
    assert.equal((await hermes.bestand()).willkommensmails.length, 1, "er wird nicht ein zweites Mal begrüßt");
  });
});

const EIGENER_MANDANT = "SELECT tenant_id FROM account WHERE sub = $1";

async function bestehendesKonto(hermes, { stripeKunde = null, kennung = null } = {}) {
  const nutzer = hermes.anbieter.workos.anlegen({ email: EMAIL, vorname: "Maxi", nachname: "Bestand", kennung });
  await hermes.anmelden(nutzer);
  const { rows } = await hermes.db.query(EIGENER_MANDANT, [nutzer.id]);
  if (stripeKunde) await hermes.store.setTenantStripe(rows[0].tenant_id, { customerId: stripeKunde });
  return { nutzer, mandant: rows[0].tenant_id };
}

const FREMDE_KONTEN = [
  ["einem Nutzer, den es nur bei WorkOS gibt", async ({ anbieter }) => void anbieter.workos.anlegen({ email: EMAIL })],
  ["einem Konto ohne Abo", (hermes) => bestehendesKonto(hermes)],
  ["einem Konto mit eigenem Stripe-Kunden", (hermes) => bestehendesKonto(hermes, { stripeKunde: "cus_schon_da" })],
  [
    "einem Konto, dessen Nutzer bei WorkOS fehlt",
    async (hermes) => {
      const { nutzer } = await bestehendesKonto(hermes);
      hermes.anbieter.workos.vergessen(nutzer.id);
    },
  ],
  ["dem Käufer selbst, dessen Mandant aber schon einen anderen Stripe-Kunden hat", (hermes) => bestehendesKonto(hermes, { stripeKunde: "cus_schon_da", kennung: KUNDE })],
];

for (const [wem, vorbereiten] of FREMDE_KONTEN) {
  test(`Gehört die bezahlte E-Mail ${wem}, bleibt alles Bestehende unverändert und es entsteht kein neues Konto`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      await vorbereiten(hermes);
      const kauf = kaufe(hermes);
      const vorher = await hermes.bestand();

      for (const meldung of [kaufGemeldet(kauf), aboGemeldet(kauf)]) {
        assert.equal((await hermes.stripeMeldet(meldung)).status, HTTP_OK);
      }
      assert.deepEqual(await hermes.bestand(), vorher);
      assert.deepEqual(hermes.bestellt, [], "keine Nummer für einen Kauf ohne eigenes Konto");
      await andererKaufGelingt(hermes);
    });
  });
}

test("Gehört die bezahlte E-Mail nur zu einem geschlossenen Konto, bekommt der Käufer ein neues, und das alte bleibt geschlossen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const { nutzer, mandant: alt } = await bestehendesKonto(hermes);
    hermes.anbieter.workos.vergessen(nutzer.id);
    await hermes.db.query("UPDATE tenant SET status = 'closed' WHERE id = $1", [alt]);

    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kaufe(hermes)))).status, HTTP_OK);

    const { mandanten } = await hermes.bestand();
    const staende = Object.fromEntries(mandanten.map(({ id, status, stripe_customer_id: kunde }) => [id === alt ? "alt" : "neu", { status, kunde }]));
    assert.deepEqual(staende, { alt: { status: "closed", kunde: null }, neu: { status: "active", kunde: KUNDE } });
  });
});

const KEIN_KAUF_OHNE_ANMELDUNG = [
  ["die Sitzung stammt von einem angemeldeten Käufer", { metadata: ZUSTIMMUNG }],
  ["die Bezahlung ist noch offen", { sitzung: "open" }],
  ["die Sitzung ist abgelaufen", { sitzung: "expired" }],
  ["das Abo ist schon beendet", { aboStatus: "canceled" }],
];

for (const [grund, angaben] of KEIN_KAUF_OHNE_ANMELDUNG) {
  test(`Meldung zu einem unbekannten Stripe-Kunden, ${grund}: es entsteht nichts`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes, angaben);
      const vorher = await hermes.bestand();

      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
      assert.deepEqual(await hermes.bestand(), vorher);
      assert.ok(hermes.audits.includes("stripe_webhook_ignored no_tenant"), `das Prüfprotokoll nennt die übergangene Meldung: ${hermes.audits.join(" | ")}`);
      await andererKaufGelingt(hermes);
    });
  });
}

const UNKLARE_ABOS = [
  ["der Preis gehört zu keinem Tarif", (abo) => [{ ...abo, items: aboBeiStripe({ id: abo.id, kunde: KUNDE, preis: "price_unbekannt" }).items }]],
  ["zwei Abos laufen", (abo) => [abo, aboBeiStripe({ id: "sub_zweites", kunde: KUNDE, preis: PREIS.business })]],
  ["Stripe zeigt noch kein Abo", () => []],
];

for (const [grund, abosBeiStripe] of UNKLARE_ABOS) {
  test(`Bezahlt, aber ${grund}: kein Konto, Stripe wiederholt die Meldung, und sobald das Abo eindeutig ist, entsteht das Konto`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes);
      const { abos } = hermes.anbieter.stripe;
      abos.splice(0, abos.length, ...abosBeiStripe(kauf.abo));
      const vorher = await hermes.bestand();

      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_NICHT_VERFUEGBAR);
      assert.deepEqual(await hermes.bestand(), vorher);

      abos.splice(0, abos.length, kauf.abo);
      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
      await genauEinKonto(hermes, kauf);
    });
  });
}

const nenntFehlendeZustimmung = ({ protokoll }, { abo }) =>
  protokoll.some((zeile) => /zustimmung/i.test(zeile) && zeile.includes(KUNDE) && zeile.includes(abo.id));

test("Ein bezahlter Kauf ohne festgehaltene Zustimmung bekommt trotzdem ein Konto, und das Log nennt Stripe-Kunde und Abo", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes, { metadata: { kauf_ohne_konto: "1" } });
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    await genauEinKonto(hermes, kauf);
    assert.ok(nenntFehlendeZustimmung(hermes, kauf), `eine Logzeile zur fehlenden Zustimmung nennt ${KUNDE} und ${kauf.abo.id}:\n${hermes.protokoll.join("\n")}`);
  });
});

test("Ein Kauf mit festgehaltener Zustimmung meldet keine fehlende Zustimmung", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    await genauEinKonto(hermes, kauf);
    assert.ok(!nenntFehlendeZustimmung(hermes, kauf));
  });
});

test("Steht das Abo nach dem Kauf auf Zahlung offen, gibt es das Konto schon, aber noch keine Nummer", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes, { aboStatus: "incomplete" });
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
    const [mandant] = mandantZu(await hermes.bestand());
    assert.ok(mandant, "das Konto ist da");
    assert.deepEqual(abostand(mandant), { status: "suspended", zustand: "zahlung_offen", tarif: "starter", abo: kauf.abo.id });
    assert.deepEqual(hermes.bestellt, []);
  });
});

const NAME_AN_WORKOS = [
  { angabe: "ohne Namen", name: null, anWorkos: {} },
  { angabe: "mit nur einem Namen", name: "Madonna", anWorkos: { first_name: "Madonna" } },
  { angabe: "mit Leerzeichen um und zwischen den Namen", name: "  Anna  Maria   Muster ", anWorkos: { first_name: "Anna", last_name: "Maria Muster" } },
];

const namensfelder = (auftrag) => Object.fromEntries(Object.entries(auftrag).filter(([feld]) => feld === "first_name" || feld === "last_name"));

for (const { angabe, name, anWorkos } of NAME_AN_WORKOS) {
  test(`Ein bezahlter Kauf ${angabe} bekommt ein Konto, und WorkOS bekommt nur den Namen, der im Kauf steht`, ZEITGRENZE, async (t) => {
    await mitHermes(t, async (hermes) => {
      const kauf = kaufe(hermes, { name });
      assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);
      assert.equal(hermes.anbieter.angelegt.length, 1, "WorkOS bekommt genau einen Auftrag, den Käufer anzulegen");
      assert.deepEqual(namensfelder(hermes.anbieter.angelegt[0]), anWorkos, "fehlt ein Namensteil, fehlt auch das Feld, statt leer oder erfunden zu sein");
      await genauEinKonto(hermes, kauf);
    });
  });
}
