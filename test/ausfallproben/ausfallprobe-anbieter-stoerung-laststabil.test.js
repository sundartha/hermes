import { test } from "node:test";
import assert from "node:assert/strict";
import {
  messeWaehrendDerStoerung,
  urteile,
} from "../../scripts/ausfallproben/proben/anbieter-stoerung.mjs";
import { starteAnbieterWeiche } from "../../scripts/ausfallproben/weiche.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const SCHWELLE = { healthzMs: 2000, messungen: 4, messTaktMs: 500 };
const NORMAL = { status: 200, ms: 100 };

async function lauf(antwort) {
  let aufruf = 0;
  const messungen = await messeWaehrendDerStoerung("x", SCHWELLE, {
    messe: async () => antwort(aufruf++),
    pause: async () => {},
  });
  return { messungen, aufrufe: aufruf, urteil: urteile(messungen, SCHWELLE) };
}

test("anbieter-stoerung: ein einzelner Ausreisser durch Runner-Last bleibt gruen", async () => {
  const { urteil, aufrufe } = await lauf((nr) => (nr === 1 ? { status: 200, ms: 4500 } : NORMAL));
  assert.equal(urteil.ergebnis, "gruen");
  assert.equal(urteil.gemessen, 100);
  assert.equal(aufrufe, 5);
});

test("anbieter-stoerung: langsame Wiederholung ist rot mit gemessen ueber der Schwelle", async () => {
  const { urteil } = await lauf((nr) => (nr >= 1 ? { status: 200, ms: 2001 } : NORMAL));
  assert.equal(urteil.ergebnis, "rot");
  assert.equal(urteil.grund, "/healthz zu langsam");
  assert.equal(urteil.gemessen, 2001);
});

test("anbieter-stoerung: genau an der Schwelle wird nicht wiederholt", async () => {
  const { urteil, aufrufe } = await lauf(() => ({ status: 200, ms: 2000 }));
  assert.equal(urteil.ergebnis, "gruen");
  assert.equal(aufrufe, 4);
});

test("anbieter-stoerung: ein langsames 503 wird nicht wiederholt und ist rot", async () => {
  const { urteil, aufrufe } = await lauf(() => ({ status: 503, ms: 3000 }));
  assert.equal(urteil.grund, "/healthz war nicht 200");
  assert.equal(aufrufe, 1);
});

test("anbieter-stoerung: keine Antwort wird nicht wiederholt und ist rot", async () => {
  const { urteil, aufrufe } = await lauf(() => ({ status: null, ms: 5000 }));
  assert.equal(urteil.grund, "Keine Antwort von /healthz");
  assert.equal(aufrufe, 1);
});

test("anbieter-stoerung: Weiche misst den Verzug bis zur Timer-Feuerung, nicht die Schreibphase", async () => {
  const zeiten = [0, 1000, 4000, 4000];
  const weiche = await starteAnbieterWeiche({
    verzugMs: 1000,
    jetzt: () => zeiten.shift() ?? 4000,
    plane: (fn) => fn(),
  });
  try {
    const antwort = await abrufMitFrist(`${weiche.url}/v1/x`, { headers: { "xi-api-key": "k" } });
    await antwort.text();
    assert.equal(antwort.status, 503);
    assert.equal(weiche.gesehen.length, 1);
    assert.equal(weiche.gesehen[0].beantwortetNachMs, 1000);
  } finally {
    await weiche.beende();
  }
});
