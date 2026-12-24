import assert from "node:assert/strict";
import { test } from "node:test";

import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { FARBE_DER_KARTE, OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 180000 };
const WIDGETS = await ausgelieferteWidgets();
const WIDGET_IDS = ["agent-status", "my-number", "calls", "call"];
const BREITEN = [320, 420];

const STEIN = { hintergrund: "rgb(232, 224, 212)", text: "rgb(30, 27, 23)" };
const NACHT = { hintergrund: "rgb(21, 19, 15)", text: "rgb(242, 236, 227)" };

function faelleJeKarte(schema) {
  return WIDGET_IDS.flatMap((id) => BREITEN.map((breite) => ({ id, breite, html: WIDGETS[id], ...schema })));
}

async function farbenJeKarte(schema) {
  const faelle = faelleJeKarte(schema);
  const gemessen = await zeigeKarten(chrome, faelle, FARBE_DER_KARTE);
  return faelle.map((fall, i) => ({ karte: `${fall.id} bei ${String(fall.breite)} px`, ...gemessen[i] }));
}

function abweichungen(farben, erwartet) {
  return farben
    .filter((f) => f.hintergrund !== erwartet.hintergrund || f.text !== erwartet.text)
    .map((f) => `${f.karte}: Hintergrund ${f.hintergrund}, Text ${f.text}`);
}

test("#8785 K1: meldet der Host hell und ist das Gerät dunkel, ist jede Karte hell (Grund #e8e0d4, Text #1e1b17)", OPTIONS, async () => {
  const farben = await farbenJeKarte({ theme: "light", geraet: "dark" });
  assert.deepEqual(abweichungen(farben, STEIN), [], "das Farbschema des Hosts gilt vor der Einstellung des Geräts");
});

test("#8785 K2: meldet der Host dunkel und ist das Gerät hell, ist jede Karte dunkel (Grund #15130f)", OPTIONS, async () => {
  const farben = await farbenJeKarte({ theme: "dark", geraet: "light" });
  assert.deepEqual(abweichungen(farben, NACHT), [], "das Farbschema des Hosts gilt vor der Einstellung des Geräts");
});

for (const [geraet, erwartet, name] of [
  ["light", STEIN, "hell"],
  ["dark", NACHT, "dunkel"],
]) {
  test(`#8785 K3: meldet der Host kein Farbschema, folgt jede Karte dem ${name} eingestellten Gerät`, OPTIONS, async () => {
    const farben = await farbenJeKarte({ geraet });
    assert.deepEqual(abweichungen(farben, erwartet), [], `ohne Farbschema des Hosts gilt die Einstellung des Geräts (${name})`);
  });
}

test("#8785 K4: wechselt der Host von hell auf dunkel, wird jede Karte dunkel, auch auf hellem Gerät", OPTIONS, async () => {
  const farben = await farbenJeKarte({ theme: "light", geraet: "light", schaltenAuf: "dark" });
  assert.deepEqual(abweichungen(farben, NACHT), [], "ui/notifications/host-context-changed mit theme dark macht die Karte dunkel");
});

test("#8785 K4: ein ungültiges Farbschema des Hosts ändert nichts, die Karte bleibt im Schema des Hosts hell", OPTIONS, async () => {
  const farben = await farbenJeKarte({ theme: "light", geraet: "dark", schaltenAuf: "blue" });
  assert.deepEqual(abweichungen(farben, STEIN), [], "theme blue wird übergangen, es bleibt das helle Schema des Hosts");
});
