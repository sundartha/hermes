import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { innereienBefunde, kartenPruefung, neueBefunde } from "../helpers/karten-innereien.js";

const require = createRequire(import.meta.url);

const SPEICHER_WEG = /src\/store\.js/;
const TELEFONIE_WEG = /src\/telephony\/registry\.[jt]s/;
const ELEVENLABS_WEG = /src\/elevenlabs\/registry\.[jt]s/;
const PG = "src/store/pg.js";
const TELNYX = "src/telephony/adapters/telnyx/http.ts";
const ROUTE = "src/routes/neu-probe.ts";
const ARBEITER = "src/worker/neu-probe.js";
const BOOT = "src/boot.js";
const SERVER = "src/server.js";
const ELEVENLABS_INNEREIEN = [
  "src/elevenlabs/convai.ts",
  "src/elevenlabs/outbound.js",
  "src/elevenlabs/outbound.ts",
  "src/elevenlabs/outbound-vorspann.ts",
];
const ENTFERNTE_REGELN = ["telefonie-nur-ueber-ports", "elevenlabs-nur-ueber-port", "speicher-nur-ueber-fassade"];
const BLEIBENDE_REGELN = ["keine-ordnerzyklen", "tests-nur-ueber-eingaenge", "anrufe-fachlogik-ohne-aussenwelt", "src-nicht-nach-apps-web"];

const GESPERRT = [
  [ROUTE, PG, SPEICHER_WEG],
  [BOOT, PG, SPEICHER_WEG],
  ["src/db/neu-probe.js", PG, SPEICHER_WEG],
  ["src/db/neu-probe.js", "src/store/state-ops.js", SPEICHER_WEG],
  [ROUTE, TELNYX, TELEFONIE_WEG],
  [BOOT, TELNYX, TELEFONIE_WEG],
  ...[ROUTE, ARBEITER, BOOT].flatMap((von) => ELEVENLABS_INNEREIEN.map((nach) => [von, nach, ELEVENLABS_WEG])),
  [SERVER, PG, SPEICHER_WEG],
  [SERVER, "src/store/durable-audit.js", SPEICHER_WEG],
  [SERVER, TELNYX, TELEFONIE_WEG],
  [SERVER, "src/elevenlabs/convai.ts", ELEVENLABS_WEG],
  [BOOT, "src/store/neu-probe.d.ts", SPEICHER_WEG],
  [ROUTE, "src/store/neu-probe.json", SPEICHER_WEG],
  [ROUTE, "src/telephony/adapters/telnyx/neu-probe.json", TELEFONIE_WEG],
  ["src/neu-probe.test.ts", PG, SPEICHER_WEG],
  ["src/neu-probe.d.ts", PG, SPEICHER_WEG],
];

for (const [von, nach, weg] of GESPERRT) {
  test(`Karten-Prüfung: ${von} → ${nach} ist ein Befund in innereien mit dem erlaubten Weg`, () => {
    const befunde = innereienBefunde(von, nach);
    assert.equal(befunde.length, 1, `${von} → ${nach} muss genau einen innereien-Befund ergeben`);
    assert.match(befunde[0], weg, "der Befund muss den erlaubten Weg nennen");
  });
}

const ERLAUBT = [
  ["src/store.js", PG],
  ["src/store/neu-probe.js", PG],
  ["src/store/neu-probe.d.ts", PG],
  ["src/telephony/registry.ts", TELNYX],
  ["src/elevenlabs/neu-probe.ts", "src/elevenlabs/convai.ts"],
  [BOOT, "src/store.js"],
  [SERVER, "src/store.js"],
  [SERVER, "src/telephony/voice-render.ts"],
  [SERVER, "src/elevenlabs/registry.ts"],
];

for (const [von, nach] of ERLAUBT) {
  test(`Karten-Prüfung: ${von} → ${nach} ergibt in keiner Befundart einen Befund`, () => {
    assert.deepEqual(neueBefunde([{ von, nach }]), []);
  });
}

for (const [von, nach] of [
  ["src/neu-probe.test.js", PG],
  [ROUTE, "node_modules/pg/lib/index.js"],
  [ROUTE, "node:fs"],
  [ROUTE, "fs"],
]) {
  test(`Karten-Prüfung: ${von} → ${nach} ergibt keinen innereien-Befund`, () => {
    assert.deepEqual(kartenPruefung([{ von, nach }]).innereien, []);
  });
}

test(".dependency-cruiser.cjs führt die drei Ordnersperren nicht mehr, die bleibenden Regeln aber weiter", () => {
  const konfiguration = require("../../.dependency-cruiser.cjs");
  const namen = konfiguration.forbidden.map(({ name }) => name);
  assert.deepEqual(ENTFERNTE_REGELN.filter((name) => namen.includes(name)), [], "die drei Ordnersperren müssen aus .dependency-cruiser.cjs entfernt sein");
  assert.deepEqual(BLEIBENDE_REGELN.filter((name) => !namen.includes(name)), []);
  assert.ok(konfiguration.required.length > 0 && konfiguration.required.every(({ name }) => name.startsWith("server-baut-")));
  assert.equal(konfiguration.options.exclude.path, "^src/.*\\.test\\.js$");
});
