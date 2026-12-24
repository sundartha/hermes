import assert from "node:assert/strict";
import { test } from "node:test";

import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { mitTelemetrie, zaehlerPunkte } from "../gemeinsam/anbieter-messung-export.mjs";
import { mitHermes, PREIS } from "../helpers/kauf-ohne-anmeldung.js";
import { ANLEGEN, HTTP_STOERUNG, kaufGemeldet } from "../helpers/kauf-ohne-anmeldung-anbieter.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const KUNDE = "cus_kauf_ohne_konto";

const kaufe = ({ anbieter }) => anbieter.stripe.kaufAnlegen({ kunde: KUNDE, preis: PREIS.starter, email: "max.muster@kunde.de" });

async function kaufMelden(t, vorbereiten = () => {}) {
  return mitTelemetrie(starteTelemetrie, async ({ telemetrie, exporte }) => {
    let ergebnis;
    await mitHermes(t, async (hermes) => {
      vorbereiten(hermes);
      const status = (await hermes.stripeMeldet(kaufGemeldet(kaufe(hermes)))).status;
      ergebnis = { status, mandanten: (await hermes.bestand()).mandanten, protokoll: hermes.protokoll };
    });
    await telemetrie.spuele();
    return { ...ergebnis, punkte: zaehlerPunkte(exporte) };
  });
}

test("Ein Kauf ohne Anmeldung zählt je Anbieter-Aufruf genau einen erfolgreichen Punkt unter seinem Namen", ZEITGRENZE, async (t) => {
  const { status, mandanten, punkte } = await kaufMelden(t);
  assert.equal(status, HTTP_OK);
  assert.equal(mandanten.length, 1, "der Kauf hat ein Konto bekommen");
  const sortiert = [...punkte].sort((a, b) => `${a.anbieter}:${a.vorgang}`.localeCompare(`${b.anbieter}:${b.vorgang}`));
  assert.deepEqual(sortiert, [
    { anbieter: "stripe", vorgang: "checkout-abgeschlossene-lesen", ergebnis: "ok", wert: 1 },
    { anbieter: "workos", vorgang: "nutzer-anlegen", ergebnis: "ok", wert: 1 },
    { anbieter: "workos", vorgang: "nutzer-nach-email-suchen", ergebnis: "ok", wert: 1 },
    { anbieter: "workos", vorgang: "nutzer-nach-kennung-suchen", ergebnis: "ok", wert: 1 },
  ]);
});

test("Antwortet WorkOS auf das Anlegen mit 500, wiederholt Stripe die Meldung, und der Betreiber sieht die Störung als Fehler gezählt", ZEITGRENZE, async (t) => {
  const { status, mandanten, punkte } = await kaufMelden(t, ({ anbieter }) =>
    anbieter.stoere(({ vorgang }) => (vorgang === ANLEGEN ? { status: HTTP_STOERUNG, koerper: {} } : null)),
  );
  assert.equal(status, HTTP_NICHT_VERFUEGBAR, "Stripe soll die Meldung wiederholen");
  assert.deepEqual(mandanten, [], "es entsteht kein Mandant");
  assert.deepEqual(
    punkte.filter(({ anbieter, vorgang }) => anbieter === "workos" && vorgang === "nutzer-anlegen"),
    [{ anbieter: "workos", vorgang: "nutzer-anlegen", ergebnis: "fehler", wert: 1 }],
    "das Anlegen zählt als Fehler und nicht als ok",
  );
});
