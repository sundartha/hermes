import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { EINGEFRORENE_ZEICHNUNGEN, zeichnungAufnehmen, zeichnungsfaelle } from "../helpers/fluegel-zeichnungen.js";
import { ausgelieferteWidgets, fluegelEngineSkript, kartenSkript, skriptbloecke } from "./hilfe-7235-widgets.js";

const WIDGETS = ["calls"];
const SKRIPTE_DER_ANRUFKARTE = 2;
const ENGINE_BUDGET_KB = 25;
const BYTES_JE_KB = 1024;
const ausgeliefert = await ausgelieferteWidgets();

function engineSkript(widget) {
  const bloecke = skriptbloecke(ausgeliefert[widget]).filter((block) => block.includes("FPS_CAP_DEFAULT"));
  assert.equal(bloecke.length, 1, `${widget}: genau ein Skript mit der Flügel-Engine`);
  return bloecke[0];
}

function mountImFenster(skript, fenster) {
  const umgebung = { ...fenster, process };
  umgebung.window = umgebung;
  vm.createContext(umgebung);
  vm.runInContext(skript, umgebung);
  const mount = umgebung.window.HermesWingCanvas?.mount;
  assert.equal(typeof mount, "function", "window.HermesWingCanvas.mount ist nach dem Laden da");
  return { mount, zuruecksetzen() {} };
}

for (const widget of WIDGETS) {
  test(`Ausgeliefert: der Flügel in ${widget} zeichnet je Status, Preset und reduzierter Bewegung die eingefrorenen Bilder`, () => {
    const skript = engineSkript(widget);
    for (const fall of zeichnungsfaelle()) {
      assert.deepEqual(
        zeichnungAufnehmen(fall, (fenster) => mountImFenster(skript, fenster)),
        EINGEFRORENE_ZEICHNUNGEN.get(fall.name),
        `${widget}: ${fall.name}`,
      );
    }
  });

  test(`Ausgeliefert: die Flügel-Engine in ${widget} lädt nichts aus dem Netz`, () => {
    const skript = engineSkript(widget);
    assert.doesNotMatch(skript, /https?:\/\//, "kein http(s)://");
    assert.doesNotMatch(skript, /@import/, "kein @import");
  });

  test(`Ausgeliefert: die Flügel-Engine in ${widget} ist höchstens ${ENGINE_BUDGET_KB} KB groß`, () => {
    const bytes = Buffer.byteLength(engineSkript(widget));
    assert.ok(bytes <= ENGINE_BUDGET_KB * BYTES_JE_KB, `Engine ist ${bytes} B groß`);
  });
}

test("Ausgeliefert: die Anrufkarte bringt die Flügel-Engine in ihrem Kartenskript mit, nicht als eigenes Skript", () => {
  const anruf = ausgeliefert.call;
  assert.throws(() => fluegelEngineSkript(anruf), /Flügel-Engine als eigenes Skript/, "call trägt kein eigenes Skript, das window.HermesWingCanvas setzt");
  assert.equal(skriptbloecke(anruf).length, SKRIPTE_DER_ANRUFKARTE, "call hat genau zwei Skripte: das Kartenskript und die Brücke");
  assert.ok(kartenSkript(anruf).includes("FPS_CAP_DEFAULT"), "das Kartenskript enthält die Flügel-Engine");
});

test("Ausgeliefert: das Kartenskript in call mit der Flügel-Engine lädt nichts aus dem Netz", () => {
  const skript = kartenSkript(ausgeliefert.call);
  assert.doesNotMatch(skript, /https?:\/\//, "kein http(s)://");
  assert.doesNotMatch(skript, /@import/, "kein @import");
});
