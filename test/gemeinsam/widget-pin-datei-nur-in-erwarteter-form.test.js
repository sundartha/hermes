import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { widgetPins } from "../../src/ui/registry.ts";
import { kindUmgebung } from "./kind-umgebung.mjs";

const KIND = fileURLToPath(new URL("./widget-pin-datei-kind.mjs", import.meta.url));
const LADEFRIST_MS = 60_000;
const MELDUNG =
  "widget-versions.json ist ungueltig: erwartet ein JSON-Objekt, je Widget mindestens eine Version mit Text als Wert, _comment als Text";

function ladenMitPinDatei(inhalt, zusatz = {}) {
  const lauf = spawnSync(process.execPath, [KIND], {
    encoding: "utf8",
    env: kindUmgebung({ NODE_ENV: "test", PIN_INHALT: inhalt, ...zusatz }),
    timeout: LADEFRIST_MS,
  });
  assert.equal(lauf.status, 0, lauf.stderr);
  return JSON.parse(lauf.stdout.split("\n").at(-1));
}

function wirdGelesen(datei) {
  assert.deepEqual(ladenMitPinDatei(JSON.stringify(datei)), { pins: datei });
}

function brichtAb(inhalt, ursache, zusatz) {
  assert.deepEqual(ladenMitPinDatei(inhalt, zusatz), { meldung: MELDUNG, ursache });
}

test("eingecheckte Pin-Datei liefert Kommentar und Pins aller vier Widgets", () => {
  assert.deepEqual(Object.keys(widgetPins()).sort(), ["_comment", "agent-status", "call", "calls", "my-number"]);
});

test("Pin-Datei mit Kommentar und zwei Widgets wird unverändert gelesen", () => {
  wirdGelesen({ _comment: "Hinweis", call: { 1: "aa", 2: "bb" }, calls: { 7: "cc" } });
});

test("Pin-Datei ohne Kommentar wird gelesen", () => {
  wirdGelesen({ call: { 1: "aa" } });
});

test("Pin-Datei als Liste bricht ab", () => {
  brichtAb('[{"1":"aa"}]', "ZodError");
});

test("Pin-Datei als einzelner Text bricht ab", () => {
  brichtAb('"call"', "ZodError");
});

test("Pin-Datei mit null bricht ab", () => {
  brichtAb("null", "ZodError");
});

test("Pin-Datei mit Zahl als Versionswert bricht ab", () => {
  brichtAb('{"call":{"1":7}}', "ZodError");
});

test("Pin-Datei mit Text statt Versionsobjekt bricht ab", () => {
  brichtAb('{"call":"aa"}', "ZodError");
});

test("Pin-Datei mit Kommentar, der kein Text ist, bricht ab", () => {
  brichtAb('{"_comment":1,"call":{"1":"aa"}}', "ZodError");
});

test("Pin-Datei als leeres Objekt bricht ab", () => {
  brichtAb("{}", "ZodError");
});

test("Pin-Datei nur mit Kommentar bricht ab", () => {
  brichtAb('{"_comment":"Hinweis"}', "ZodError");
});

test("Pin-Datei mit Widget ohne Version bricht ab", () => {
  brichtAb('{"call":{}}', "ZodError");
});

test("leere Pin-Datei bricht ab", () => {
  brichtAb("", "SyntaxError");
});

test("abgeschnittene Pin-Datei bricht ab", () => {
  brichtAb('{"call":{"1":"aa"}', "SyntaxError");
});

test("Pin-Datei als Bytes statt Text bricht ab", () => {
  brichtAb('{"call":{"1":"aa"}}', "ZodError", { PIN_ALS_BYTES: "1" });
});
