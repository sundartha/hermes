import { test } from "node:test";
import assert from "node:assert/strict";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { PREIS_JE_TARIF } from "../helpers/abo-abgleich-mit-liste.js";
import { aboAngelegt, aboGeaendert, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const ZWEI_MINUTEN_MS = 2 * 60 * 1000;
const KAUF_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;
const ENDE_S = Date.UTC(2027, 0, 24, 10, 0) / 1000;
const BETREFF_DE = "Bestätigung deiner Kündigung";

const proAbo = (weiteres = {}) =>
  gekauftesAbo({
    tarif: "business",
    abgeschlossen: KAUF_S,
    latest_invoice: "in_bezahlt",
    items: { data: [{ id: "si_vertrag_kauf", price: { id: PREIS_JE_TARIF.business }, current_period_start: KAUF_S, current_period_end: ENDE_S }] },
    ...weiteres,
  });
const betreffe = (mails) => JSON.stringify(mails.map((mail) => mail.subject));
const hatZeile = (mail, zeile) => mail.text.split("\n").includes(zeile);

test("Kündigung, zu der Stripe keinen Kündigungszeitpunkt nennt, deren erste Zustellung scheitert und die Minuten später erneut kommt: der Kunde bekommt genau eine Bestätigung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  steuereTestUhr({ art: "anhalten" });
  await mitHermes(t, { abos: [] }, async (hermes) => {
    const kauf = proAbo();
    hermes.stripeMeldet([kauf]);
    assert.equal((await hermes.sende(aboAngelegt(kauf))).status, HTTP_OK, "Testaufbau: der Kauf wird angenommen");
    await hermes.kundenmailLauf();
    assert.equal(hermes.mailsAnKunden().length, 1, "Testaufbau: der Kauf hat seine Vertragsbestätigung bekommen");

    const kuendigung = proAbo({ cancel_at_period_end: true, canceled_at: null });
    const meldung = aboGeaendert(kuendigung);
    hermes.stripeMeldet([kuendigung]);
    const heilen = hermes.kopieStuerztAb();
    const erste = await hermes.sende(meldung);
    assert.ok(heilen() > 0, "Testaufbau: das Schreiben der Abo-Kopie wurde versucht und ist gescheitert");
    assert.notEqual(erste.status, HTTP_OK, "Testaufbau: ohne geschriebene Kopie meldet der Webhook nicht 200, damit Stripe wiederholt");

    steuereTestUhr({ art: "vorstellen", ms: ZWEI_MINUTEN_MS });
    assert.equal((await hermes.sende(meldung)).status, HTTP_OK, "die erneute Zustellung wird angenommen");
    await hermes.kundenmailLauf();
    await hermes.kundenmailLauf();

    const mails = hermes.mailsAnKunden().filter((mail) => mail.subject === BETREFF_DE);
    assert.equal(mails.length, 1, `dieselbe Kündigung wird einmal bestätigt, auch wenn Stripe sie später erneut zustellt; alle Mails: ${betreffe(hermes.mailsAnKunden())}`);
    assert.ok(hatZeile(mails[0], "Endet am: 24.01.2027"), `die Bestätigung nennt das Periodenende: ${mails[0].text}`);
  });
});
