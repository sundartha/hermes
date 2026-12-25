import assert from "node:assert/strict";
import { test } from "node:test";

import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import { aboGemeldet, ANLEGEN, kaufGemeldet, SUCHE_NACH_KENNUNG } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { EMAIL, genauEinKonto, kaufe, KUNDE, mandantZu } from "../helpers/kauf-ohne-anmeldung-faelle.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_VERFUEGBAR = 503;
const FREMDE_EMAIL = "zentrale@fremde-firma.de";

const kontenInhaber = async (hermes) => (await hermes.bestand()).konten.map(({ sub }) => sub);

test("Hat der Käufer bei WorkOS schon einen Nutzer zu seinem Kauf, aber mit anderer E-Mail, bekommt dieser Nutzer das Konto und WorkOS keinen Auftrag zum Anlegen", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const vorhanden = hermes.anbieter.workos.anlegen({ email: "privat@anders.de", kennung: KUNDE });
    const kauf = kaufe(hermes);

    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_OK);

    await genauEinKonto(hermes, kauf);
    assert.deepEqual(await kontenInhaber(hermes), [vorhanden.id], "das Konto gehört dem schon vorhandenen WorkOS-Nutzer");
    assert.deepEqual(hermes.anbieter.angelegt, [], "WorkOS bekommt keinen Auftrag, einen zweiten Nutzer anzulegen");
  });
});

test("Entsteht der WorkOS-Nutzer des Käufers, während Hermes nach ihm sucht, bekommt genau dieser Nutzer das Konto, ohne dass Hermes einen zweiten anlegt", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    const suche = hermes.anbieter.anhalten(SUCHE_NACH_KENNUNG, { nachAusfuehrung: true });
    const meldung = hermes.stripeMeldet(kaufGemeldet(kauf));
    await Promise.race([suche.angekommen, meldung]);
    const inzwischen = hermes.anbieter.workos.anlegen({ email: EMAIL, kennung: KUNDE });
    suche.weiter();

    assert.equal((await meldung).status, HTTP_OK);

    await genauEinKonto(hermes, kauf);
    assert.deepEqual(await kontenInhaber(hermes), [inzwischen.id], "das Konto gehört dem inzwischen angelegten Nutzer");
    assert.deepEqual(hermes.anbieter.angelegt, [], "Hermes gibt WorkOS keinen Auftrag zum Anlegen");
  });
});

test("Lehnt WorkOS das Anlegen ab, ohne dass es den Nutzer gibt, wiederholt Stripe die Meldung, nichts entsteht, und der Fehler im Log nennt den Stripe-Kunden", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const kauf = kaufe(hermes);
    const vorher = await hermes.bestand();
    hermes.anbieter.stoere(({ vorgang }) =>
      vorgang === ANLEGEN ? { status: HTTP_UNGUELTIG, koerper: { code: "user_creation_error", message: "Could not create user." } } : null,
    );

    assert.equal((await hermes.stripeMeldet(kaufGemeldet(kauf))).status, HTTP_NICHT_VERFUEGBAR, "mit 503 wiederholt Stripe die Meldung");

    assert.deepEqual(await hermes.bestand(), vorher, "kein Konto, kein Mandant, kein WorkOS-Nutzer");
    assert.deepEqual(hermes.bestellt, []);
    const fehler = hermes.protokoll.filter((zeile) => zeile.startsWith("[stripe-webhook] Ereignis nicht angewendet"));
    assert.ok(
      fehler.some((zeile) => zeile.includes(KUNDE)),
      `der Fehler zur nicht angewendeten Meldung nennt ${KUNDE}:\n${hermes.protokoll.join("\n")}`,
    );
  });
});

test("Ist der WorkOS-Nutzer des Käufers schon einem fremden Mandanten beigetreten und zahlt der Käufer mit anderer E-Mail, entsteht kein Mandant und das fremde Konto bleibt, wie es ist", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    await hermes.anmelden(hermes.anbieter.workos.anlegen({ email: FREMDE_EMAIL }));
    const kaeufer = hermes.anbieter.workos.anlegen({ email: FREMDE_EMAIL, kennung: KUNDE });
    await hermes.anmelden(kaeufer);
    const vorher = await hermes.bestand();
    assert.equal(vorher.mandanten.length, 1, "Ausgangslage: der Nutzer des Käufers ist dem fremden Mandanten beigetreten");
    assert.ok(vorher.konten.some(({ sub, email }) => sub === kaeufer.id && email === FREMDE_EMAIL));
    const kauf = kaufe(hermes);

    for (const meldung of [kaufGemeldet(kauf), aboGemeldet(kauf)]) {
      assert.equal((await hermes.stripeMeldet(meldung)).status, HTTP_OK);
    }

    assert.deepEqual(await hermes.bestand(), vorher, "kein neuer Mandant, und das Konto im fremden Mandanten behält seine E-Mail");
    assert.deepEqual(hermes.bestellt, []);
  });
});

test("Hängt WorkOS beim Anlegen für einen Käufer, bekommt ein anderer Käufer trotzdem sofort sein Konto, und der erste seines, sobald WorkOS antwortet", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const erster = kaufe(hermes);
    const anlegen = hermes.anbieter.anhalten(ANLEGEN);
    const ersteMeldung = hermes.stripeMeldet(kaufGemeldet(erster));
    await Promise.race([anlegen.angekommen, ersteMeldung]);

    const zweiter = hermes.anbieter.stripe.kaufAnlegen({ kunde: "cus_zweiter_kauf", preis: PREIS.starter, email: "zweite@kundin.de" });
    assert.equal((await hermes.stripeMeldet(kaufGemeldet(zweiter))).status, HTTP_OK, "der zweite Kauf wartet nicht auf den ersten");
    const waehrendDesHaengens = await hermes.bestand();
    assert.equal(mandantZu(waehrendDesHaengens, "cus_zweiter_kauf").length, 1, "der zweite Käufer hat sein Konto, während der erste noch hängt");
    assert.equal(mandantZu(waehrendDesHaengens).length, 0, "Ausgangslage: der erste Kauf hängt noch");

    anlegen.weiter();
    assert.equal((await ersteMeldung).status, HTTP_OK);
    assert.equal(mandantZu(await hermes.bestand()).length, 1, "der erste Käufer hat sein Konto, sobald WorkOS antwortet");
  });
});
