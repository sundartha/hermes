import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";
import { kaufe, KUNDE, mandantZu } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { meldetAn } from "../helpers/rueckkehr-nach-kauf.js";

const HAENGT_NICHT = { timeout: 15_000 };
const BERICHTIGEN = "/api/self-service/konto-email";
const NEU = "richtig@kunde.de";
const VERGEBEN = "schon.da@kunde.de";
const BERICHTIGT = { status: 200, koerper: { email: NEU } };
const KONTO_VORHANDEN = { status: 409, koerper: { error: "account_exists" } };

async function berichtige(hermes, { sitzung, email }) {
  const { status, body } = await hermes.sende(BERICHTIGEN, sitzung, { email });
  return { status, koerper: JSON.parse(body) };
}

async function gekauft(hermes) {
  const kauf = kaufe(hermes);
  return meldetAn(await hermes.zurueck(kauf));
}

const mandantDesKaeufers = async (hermes) => mandantZu(await hermes.bestand(), KUNDE)[0].id;

const angabeIn = (eintrag, name) => new RegExp(`\\b${name}=(\\S+)`).exec(eintrag)?.[1];

const berichtigungenImAudit = ({ audits }) =>
  audits.filter((eintrag) => eintrag.startsWith("self_service_email ")).map((eintrag) => ({ mandant: angabeIn(eintrag, "tenant"), ausgang: angabeIn(eintrag, "outcome") }));

test("Jede Berichtigung steht für den Betreiber im Audit, mit Mandant und Ausgang", HAENGT_NICHT, async (t) => {
  await mitHermes(t, async (hermes) => {
    const sitzung = await gekauft(hermes);
    const mandant = await mandantDesKaeufers(hermes);
    hermes.anbieter.workos.anlegen({ email: VERGEBEN });

    assert.deepEqual(await berichtige(hermes, { sitzung, email: VERGEBEN }), KONTO_VORHANDEN);
    assert.deepEqual(await berichtige(hermes, { sitzung, email: NEU }), BERICHTIGT);

    assert.deepEqual(berichtigungenImAudit(hermes), [
      { mandant, ausgang: "account_exists" },
      { mandant, ausgang: "ok" },
    ]);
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
