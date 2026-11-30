import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { QUELLORDNER } from "../../src/config.ts";
import { widgetPins } from "../../src/ui/registry.ts";
import { ausgelieferteWidgets } from "./ausgelieferte-widgets.js";

const UI_ORDNER = path.join(QUELLORDNER, "ui");
const gelesen = (datei) => readFileSync(path.join(UI_ORDNER, datei), "utf8");

test("widget-katalog-quellpfade: die Versionsliste kommt aus widget-versions.json", async () => {
  assert.deepEqual(widgetPins(), JSON.parse(gelesen("widget-versions.json")));
});

test("widget-katalog-quellpfade: die Flügel-Engine aus wing-canvas-engine.js steckt im Anrufwidget", async () => {
  assert.ok((await ausgelieferteWidgets()).call.includes(`<script>\n${gelesen("wing-canvas-engine.js")}\n</script>`));
});

test("widget-katalog-quellpfade: das Montage-Skript aus wing-canvas-mount-idle.js steckt im Listenwidget", async () => {
  assert.ok((await ausgelieferteWidgets()).calls.includes(gelesen("wing-canvas-mount-idle.js")));
});

test("widget-katalog-quellpfade: die Widget-Seiten kommen aus dem Ordner widgets", async () => {
  const roh = gelesen("widgets/call.html");
  const kopf = roh.slice(0, roh.indexOf("<"));
  assert.ok((await ausgelieferteWidgets()).call.startsWith(kopf));
  assert.ok((await ausgelieferteWidgets()).call.includes("<html"));
});
