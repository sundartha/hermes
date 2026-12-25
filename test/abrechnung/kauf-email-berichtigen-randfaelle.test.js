import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { HTTP_STOERUNG, KUNDEN_AENDERN } from "../helpers/kauf-ohne-anmeldung-anbieter.js";
import { kaufe, KUNDE, mandantZu } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { meldetAn } from "../helpers/rueckkehr-nach-kauf.js";

const HAENGT_NICHT = { timeout: 15_000 };
const BERICHTIGEN = "/api/self-service/konto-email";
const NEU = "richtig@kunde.de";
const VERGEBEN = "schon.da@kunde.de";
const BERICHTIGT = { status: 200, koerper: { email: NEU } };
const KONTO_VORHANDEN = { status: 409, koerper: { error: "account_exists" } };
const NICHT_BERICHTIGT = { status: 502, koerper: { error: "email_change_failed" } };

async function berichtige(hermes, { sitzung, email }) {
  const { status, body } = await hermes.sende(BERICHTIGEN, sitzung, { email });
  return { status, koerper: JSON.parse(body) };
}

async function gekauft(hermes) {
  const kauf = kaufe(hermes);
  return meldetAn(await hermes.zurueck(kauf));
}

const aenderungenBeiWorkos = ({ anbieter }) => anbieter.aufrufe.filter(({ methode, pfad }) => methode === "PUT" && pfad.startsWith("/user_management/users/"));

const mandantDesKaeufers = async (hermes) => mandantZu(await hermes.bestand(), KUNDE)[0].id;

const berichtigungsAudits = ({ audits }) => audits.filter((eintrag) => eintrag.startsWith("self_service_email "));

test("Gehört die neue E-Mail bei WorkOS schon einem anderen Nutzer, fragt Hermes WorkOS gar nicht erst nach einer Änderung", HAENGT_NICHT, async (t) => {
  await mitHermes(t, async (hermes) => {
    const sitzung = await gekauft(hermes);
    hermes.anbieter.workos.anlegen({ email: VERGEBEN });

    assert.deepEqual(await berichtige(hermes, { sitzung, email: VERGEBEN }), KONTO_VORHANDEN);
    assert.deepEqual(aenderungenBeiWorkos(hermes), [], "WorkOS bekommt keine Änderung für eine vergebene Adresse");

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), BERICHTIGT);
    assert.equal(aenderungenBeiWorkos(hermes).length, 1, "die freie Adresse geht an WorkOS");
  });
});

test("Jede Berichtigung steht für den Betreiber im Audit, mit Mandant und Ausgang", HAENGT_NICHT, async (t) => {
  await mitHermes(t, async (hermes) => {
    const sitzung = await gekauft(hermes);
    const mandant = await mandantDesKaeufers(hermes);
    hermes.anbieter.workos.anlegen({ email: VERGEBEN });

    assert.deepEqual(await berichtige(hermes, { sitzung, email: VERGEBEN }), KONTO_VORHANDEN);
    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), BERICHTIGT);

    assert.deepEqual(berichtigungsAudits(hermes), [
      `self_service_email tenant=${mandant} outcome=account_exists`,
      `self_service_email tenant=${mandant} outcome=ok`,
    ], `im Audit steht: ${JSON.stringify(hermes.audits)}`);
  });
});

test("Scheitert Stripe beim Ändern der Kunden-E-Mail mit HTTP 500, nennt das Log dem Betreiber den Stripe-Aufruf", HAENGT_NICHT, async (t) => {
  await mitHermes(t, async (hermes) => {
    const sitzung = await gekauft(hermes);
    hermes.anbieter.stoere(({ vorgang }) => (vorgang === KUNDEN_AENDERN ? { status: HTTP_STOERUNG, koerper: { error: { message: "kaputt" } } } : null));

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), NICHT_BERICHTIGT);

    const zeilen = hermes.protokoll.filter((zeile) => zeile.includes("updateCustomerEmail") && zeile.includes("HTTP 500"));
    assert.equal(zeilen.length, 1, `genau eine Zeile nennt updateCustomerEmail und HTTP 500, im Log steht: ${JSON.stringify(hermes.protokoll)}`);
  });
});

test("Messwerte: Das Ändern der Kunden-E-Mail bei Stripe und die Suche nach der E-Mail bei WorkOS zählen unter ihrem Namen", HAENGT_NICHT, async (t) => {
  const punkte = await mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    await mitHermes(t, async (hermes) => {
      const sitzung = await gekauft(hermes);
      assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), BERICHTIGT);
    });
    await telemetrie.spuele();
    return zaehlerPunkte(exporte);
  });
  const gezeigt = `der Export enthält: ${JSON.stringify(punkte)}`;

  assert.deepEqual(
    punkte.filter(({ anbieter, vorgang }) => anbieter === "stripe" && vorgang === "kunde-email-aendern"),
    [{ anbieter: "stripe", vorgang: "kunde-email-aendern", ergebnis: "ok", wert: 1 }],
    gezeigt,
  );
  assert.ok(punkte.some((punkt) => punkt.anbieter === "workos" && punkt.vorgang === "nutzer-nach-email-suchen" && punkt.ergebnis === "ok"), gezeigt);
});

test("WorkOS bekommt die Änderung als JSON und übernimmt die neue E-Mail", HAENGT_NICHT, async (t) => {
  await mitHermes(t, async (hermes) => {
    const sitzung = await gekauft(hermes);

    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), BERICHTIGT);
    const { workos } = hermes.anbieter;
    assert.equal(workos.mitKennung(KUNDE).email, NEU, "WorkOS kennt die neue E-Mail");
  });
});
