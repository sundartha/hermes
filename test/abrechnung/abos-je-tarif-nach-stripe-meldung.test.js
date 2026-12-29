import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { aboVon, kopieVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { abosJeTarif, starteTageszahlenExport } from "../gemeinsam/tageszahlen-export.js";

const ZEITGRENZE = { timeout: 60_000 };

const { nachbau, angemeldeterKunde, meldeAboAenderung, tagessummen } = await starteHermesMitNachbau({ after });

for (const { meldung, name, status } of [
  { meldung: "eine offene Zahlung", name: "zahlung_offen", status: "past_due" },
  { meldung: "das Ende eines Abos", name: "abo_beendet", status: "canceled" },
]) {
  test(`Meldet Stripe ${meldung}, zählt Grafana im nächsten Export ein Starter-Abo weniger`, ZEITGRENZE, async (t) => {
    const naechsterExport = await starteTageszahlenExport(t, tagessummen);
    await angemeldeterKunde(name, starterBestand(name), kopieVon(name));
    assert.deepEqual(abosJeTarif(await naechsterExport()), { starter: 1, plus: 0, business: 0 }, "vor der Meldung");

    await nachbau.legeStripeBestandAn({ abos: [aboVon(name, { status })] });
    assert.deepEqual(await meldeAboAenderung(name), { status: 200 }, "Antwort an Stripe");

    assert.deepEqual(abosJeTarif(await naechsterExport()), { starter: 0, plus: 0, business: 0 }, "nach der Meldung");
  });
}
