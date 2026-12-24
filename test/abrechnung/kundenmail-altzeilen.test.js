import assert from "node:assert/strict";
import { test } from "node:test";

import { KAUF, aboGeaendert, gekauftesAbo, mitHermes, aboAngelegt } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;

const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));

test("Kunde mit Vertragsbestätigung aus der Zeit vor der Folgenummer: erneute Meldung desselben Abos löst keine zweite Vertragsbestätigung aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const kauf = gekauftesAbo({ tarif: "starter", abgeschlossen: KAUF_S });
    hermes.stripeMeldet([kauf]);
    assert.equal((await hermes.sende(aboAngelegt(kauf))).status, HTTP_OK, "Testaufbau: der Kauf wird angenommen");
    await hermes.kundenmailLauf();
    assert.equal(hermes.mailsAnKunden().length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");

    const { rowCount } = await hermes.db.query("UPDATE kundenmail SET stand = DEFAULT WHERE abo_kennung = $1", [KAUF.abo]);
    assert.equal(rowCount, 1, "Testaufbau: die Zeile sieht aus wie eine von vor der Migration");
    await hermes.store.setTenantSubscription(KAUF.tenant, { zustand: "aktiv", planSlug: "starter", subscriptionId: null });

    hermes.stripeMeldet([kauf]);
    assert.equal((await hermes.sende(aboGeaendert(kauf))).status, HTTP_OK, "Stripe bekommt 200 auf die erneute Meldung");
    await hermes.stuendlicherAbgleich();
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden();
    assert.equal(mails.length, 1, `es bleibt bei der einen Vertragsbestätigung; gekommen: ${betreffe(mails)}`);
  });
});
