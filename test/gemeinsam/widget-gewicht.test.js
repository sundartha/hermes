import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const WING_BASE64_MAX = 20000;
const GRENZE_ROH = { call: 204800, "my-number": 71680, calls: 71680, "agent-status": 71680 };
const BILD_URI = /data:image\/([a-z]+);base64,[A-Za-z0-9+/=]+/g;
const SCHRIFT_URI = /data:(?:font|application)\/[a-z0-9-]*woff2;/g;
const PLATZHALTER = /__[A-Z0-9]+(?:_[A-Z0-9]+)*__/;
const NUR_DER_FLUEGEL = ["png"];
const BILDER = { call: ["png", "webp", "webp", "webp", "webp"], "my-number": NUR_DER_FLUEGEL, calls: NUR_DER_FLUEGEL, "agent-status": NUR_DER_FLUEGEL };

test("Jedes ausgelieferte Widget bleibt unter seiner Größengrenze", async () => {
  const widgets = await ausgelieferteWidgets();
  assert.deepEqual(Object.keys(widgets).sort(), Object.keys(GRENZE_ROH).sort());
  for (const [id, grenze] of Object.entries(GRENZE_ROH)) {
    const bytes = Buffer.byteLength(widgets[id]);
    assert.ok(bytes <= grenze, `${id}: ${bytes} B über ${grenze} B`);
  }
});

test("Jedes Widget trägt den Flügel genau einmal mit höchstens 20.000 B Base64, die Anrufkarte dazu ihre vier Büsten und sonst kein Bild", async () => {
  const widgets = await ausgelieferteWidgets();
  for (const id of Object.keys(GRENZE_ROH)) {
    const bilder = [...widgets[id].matchAll(BILD_URI)];
    assert.deepEqual(bilder.map(([, format]) => format).sort(), BILDER[id], `${id}: Bilder`);
    const [fluegel] = bilder.find(([, format]) => format === "png");
    assert.ok(fluegel.length <= WING_BASE64_MAX, `${id}: Flügel ${fluegel.length} B`);
  }
});

test("In keinem ausgelieferten Widget steht noch ein unersetzter Platzhalter wie __CODE__", async () => {
  const widgets = await ausgelieferteWidgets();
  const offen = Object.fromEntries(Object.keys(GRENZE_ROH).map((id) => [id, PLATZHALTER.exec(widgets[id])?.[0] ?? null]));
  assert.deepEqual(offen, { call: null, "my-number": null, calls: null, "agent-status": null });
});

test("Nur die Anrufkarte trägt eine eingebettete Schrift, und zwar genau eine", async () => {
  const widgets = await ausgelieferteWidgets();
  const schriften = Object.fromEntries(Object.keys(GRENZE_ROH).map((id) => [id, [...widgets[id].matchAll(SCHRIFT_URI)].length]));
  assert.deepEqual(schriften, { call: 1, "my-number": 0, calls: 0, "agent-status": 0 });
});
