import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufeZeigen, nutzungZeigen } from "../../src/ui/widgets/agent-status/karte.ts";

const NUTZUNG_QUELLE = '[data-mcp="planUsagePercent"]';
const NUTZUNG = ".nutzung";
const BALKEN = ".balken";
const ANRUFE = '[data-mcp="callsThisMonth"]';
const ALLE_AUSWAHLEN = [NUTZUNG_QUELLE, NUTZUNG, BALKEN, ANRUFE];

function knoten() {
  const element = {
    textContent: "42",
    gesetzt: {},
    style: {
      setProperty: (name, wert) => {
        element.gesetzt[name] = wert;
      },
    },
    classList: { toggle: () => true },
  };
  return element;
}

function dokumentOhne(fehlend) {
  const knotenJeAuswahl = new Map(ALLE_AUSWAHLEN.map((auswahl) => [auswahl, knoten()]));
  knotenJeAuswahl.delete(fehlend);
  return {
    documentElement: {},
    knotenJeAuswahl,
    querySelector: (auswahl) => knotenJeAuswahl.get(auswahl) ?? null,
  };
}

function zaehlenderBeobachter() {
  const zaehler = { angelegt: 0, beobachtet: 0 };
  class Beobachter {
    constructor() {
      zaehler.angelegt += 1;
    }

    observe() {
      zaehler.beobachtet += 1;
    }
  }
  return { Beobachter, zaehler };
}

function wertGesetzt(dokument) {
  return [...dokument.knotenJeAuswahl.values()].some((element) => "--wert" in element.gesetzt);
}

for (const fehlend of [NUTZUNG_QUELLE, NUTZUNG, BALKEN]) {
  test(`nutzungZeigen ohne ${fehlend} bricht ab, bevor ein Beobachter angelegt wird`, () => {
    const dokument = dokumentOhne(fehlend);
    const { Beobachter, zaehler } = zaehlenderBeobachter();

    assert.throws(() => nutzungZeigen(dokument, Beobachter));

    assert.equal(zaehler.angelegt, 0, `ohne ${fehlend} wird kein Beobachter angelegt`);
    assert.equal(zaehler.beobachtet, 0, `ohne ${fehlend} wird nichts beobachtet`);
    assert.equal(wertGesetzt(dokument), false, `ohne ${fehlend} wird --wert nirgends gesetzt`);
  });
}

test(`anrufeZeigen ohne ${ANRUFE} bricht ab, auch wenn der Beobachter jedes Ziel annimmt`, () => {
  const dokument = dokumentOhne(ANRUFE);
  const { Beobachter, zaehler } = zaehlenderBeobachter();

  assert.throws(() => anrufeZeigen(dokument, Beobachter, {}), `ohne ${ANRUFE} bricht anrufeZeigen ab`);

  assert.equal(zaehler.angelegt, 0, `ohne ${ANRUFE} wird kein Beobachter angelegt`);
  assert.equal(zaehler.beobachtet, 0, `ohne ${ANRUFE} wird nichts beobachtet`);
});

test("mit vollständigem Dokument schließen beide Aufrufe ihre Beobachter an", () => {
  const dokument = dokumentOhne(null);
  const { Beobachter, zaehler } = zaehlenderBeobachter();

  nutzungZeigen(dokument, Beobachter);
  anrufeZeigen(dokument, Beobachter, {});

  assert.ok(zaehler.angelegt > 0, "mit allen Elementen werden Beobachter angelegt");
  assert.ok(zaehler.beobachtet > 0, "mit allen Elementen wird beobachtet");
  assert.equal(wertGesetzt(dokument), true, "mit allen Elementen wird --wert gesetzt");
});
