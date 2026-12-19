import assert from "node:assert/strict";
import { test } from "node:test";
import { EINGEFRORENE_ZEICHNUNGEN, zeichnungAufnehmen, zeichnungsfaelle } from "../helpers/fluegel-zeichnungen.js";
import { ausgelieferteWidgets, fluegelEngineAusKarte, fluegelEngineSkript, kartenSkript, skriptbloecke } from "./hilfe-7235-widgets.js";

const SKRIPTE_DER_ANRUFKARTE = 2;
const SKRIPTE_DER_ANRUFLISTE = 2;
const ausgeliefert = await ausgelieferteWidgets();

function mountAusDemBuendel(fenster) {
  const mount = fluegelEngineAusKarte(ausgeliefert.calls, { ...fenster, process })?.mount;
  assert.equal(typeof mount, "function", "window.HermesWingCanvas.mount ist nach dem Laden des Bündels da");
  return { mount, zuruecksetzen() {} };
}

test("Ausgeliefert: der Flügel im Bündel der Anrufliste zeichnet je Status, Preset und reduzierter Bewegung die eingefrorenen Bilder", () => {
  for (const fall of zeichnungsfaelle()) {
    assert.deepEqual(
      zeichnungAufnehmen(fall, mountAusDemBuendel),
      EINGEFRORENE_ZEICHNUNGEN.get(fall.name),
      `calls: ${fall.name}`,
    );
  }
});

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

test("Ausgeliefert: die Anrufliste bringt die Flügel-Engine im Bündel der Karte mit, nicht als eigenes Skript", () => {
  const liste = ausgeliefert.calls;
  assert.throws(() => fluegelEngineSkript(liste), /Flügel-Engine als eigenes Skript/, "calls trägt kein eigenes Skript, das window.HermesWingCanvas setzt");
  assert.equal(skriptbloecke(liste).length, SKRIPTE_DER_ANRUFLISTE, "calls hat genau zwei Skripte: das Bündel der Karte und die Brücke");
  assert.ok(kartenSkript(liste).includes("FPS_CAP_DEFAULT"), "das Bündel der Karte enthält die Flügel-Engine");
});

test("Ausgeliefert: das Bündel der Anrufliste mit der Flügel-Engine lädt nichts aus dem Netz", () => {
  const skript = kartenSkript(ausgeliefert.calls);
  assert.doesNotMatch(skript, /https?:\/\//, "kein http(s)://");
  assert.doesNotMatch(skript, /@import/, "kein @import");
});
