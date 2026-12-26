import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";

const WING_BASE64_MAX = 20000;
const GRENZE_ROH = { call: 102400, "my-number": 71680, calls: 71680, "agent-status": 71680 };
const PNG_URI = /data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g;

test("Jedes ausgelieferte Widget bleibt unter seiner Größengrenze", async () => {
  const widgets = await ausgelieferteWidgets();
  assert.deepEqual(Object.keys(widgets).sort(), Object.keys(GRENZE_ROH).sort());
  for (const [id, grenze] of Object.entries(GRENZE_ROH)) {
    const bytes = Buffer.byteLength(widgets[id]);
    assert.ok(bytes <= grenze, `${id}: ${bytes} B über ${grenze} B`);
  }
});

test("Der Flügel steht je Widget genau einmal und ist höchstens 20.000 B Base64 groß", async () => {
  const widgets = await ausgelieferteWidgets();
  for (const id of Object.keys(GRENZE_ROH)) {
    const bilder = widgets[id].match(PNG_URI) ?? [];
    assert.equal(bilder.length, 1, `${id}: Anzahl Bilder`);
    assert.ok(bilder[0].length <= WING_BASE64_MAX, `${id}: Flügel ${bilder[0].length} B`);
  }
});
