import assert from "node:assert/strict";
import test from "node:test";

import * as ansturm from "../../scripts/last/ansturm.mjs";
import { kaufeAmErsatz } from "./ersatz-kauf-melden.js";
import { KURZE_STRIPE_PAUSEN } from "./ersatz-starten.js";
import { istNichtGemessen } from "./ressourcen-welt.js";
import { rufeStripeMehrmals, starteErsatzMitStehenderUhr } from "./stripe-grenzen-welt.js";
import { nachgestellterServer } from "./verteiler-welt.js";

const ZEITGRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;

for (const [fall, hermesAntwortet, abgewiesen] of [
  ["nimmt Hermes die Meldung im dritten Versuch an, sind es 2", [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_OK], 2],
  ["gibt Stripe nach dem fünften Versuch auf, sind es 5", [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_ZU_VIELE], 5],
]) {
  test(`Endet die Last direkt nach dem Bezahlen, zählt der Ansturm auch die Stripe-Meldungen, die Hermes erst danach abweist: ${fall}`, ZEITGRENZE, async (t) => {
    const { ersatz } = await kaufeAmErsatz(t, hermesAntwortet, KURZE_STRIPE_PAUSEN);
    assert.deepEqual(await ansturm.zaehleAbgewiesene({ ersatz: ersatz.url, signal: t.signal }), { abgewieseneStripeMeldungen: abgewiesen, abgewieseneStripeAufrufe: 0 });
  });
}

test("Der Ansturm nennt, wie viele Aufrufe von Hermes der Ersatz-Server wegen der Grenzen von Stripe abgewiesen hat", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatzMitStehenderUhr(t, { stripeGrenzen: "echt" });
  await rufeStripeMehrmals(ersatz, 27, { pfad: "/v1/events" });
  assert.deepEqual(await ansturm.zaehleAbgewiesene({ ersatz: ersatz.url, signal: t.signal }), { abgewieseneStripeMeldungen: 0, abgewieseneStripeAufrufe: 2 });
});

for (const [fall, antworte] of [
  ["antwortet er mit 500", ({ antwort }) => antwort.writeHead(500).end()],
  ["bricht er die Verbindung ab", ({ anfrage }) => anfrage.socket.destroy()],
]) {
  test(`Nennt der Ersatz-Server nach der Last keinen Stand, sind die abgewiesenen Stripe-Meldungen und Stripe-Aufrufe nicht gemessen, statt dass der Ansturm sein Ergebnis verliert: ${fall}`, ZEITGRENZE, async (t) => {
    const ersatz = await nachgestellterServer(t, antworte);
    const { abgewieseneStripeMeldungen, abgewieseneStripeAufrufe } = await ansturm.zaehleAbgewiesene({ ersatz: ersatz.adresse, signal: t.signal });
    istNichtGemessen(abgewieseneStripeMeldungen, "abgewiesene Stripe-Meldungen");
    istNichtGemessen(abgewieseneStripeAufrufe, "abgewiesene Stripe-Aufrufe");
  });
}
