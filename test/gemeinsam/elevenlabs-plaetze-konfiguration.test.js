import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";

const PLAETZE = "ELEVENLABS_PLAETZE";
const RESERVE = "ELEVENLABS_PLAETZE_RESERVE";
const SKRIPT = [
  'import("./src/config.ts").then(({ config, CONFIG_NAMESPACES, configFatalErrors }) => {',
  "const store = Object.fromEntries(CONFIG_NAMESPACES.store.map((schluessel) => [schluessel, config.store[schluessel]]));",
  "process.stdout.write(JSON.stringify({ fehler: configFatalErrors(), plaetze: store.elevenLabsPlaetze ?? null, reserve: store.elevenLabsPlaetzeReserve ?? null }));",
  "});",
].join("\n");

function konfigurationMit(umgebung) {
  const env = kindUmgebung({ NODE_ENV: "test", ...umgebung });
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", SKRIPT], { cwd: ROOT, env, encoding: "utf8" }));
}

const GUELTIG = [
  { name: "ohne Angabe gelten 6 Plaetze und 2 Reserve", umgebung: {}, plaetze: 6, reserve: 2 },
  { name: "ELEVENLABS_PLAETZE=10 ohne Reserve ergibt 10 Plaetze und 2 Reserve", umgebung: { [PLAETZE]: "10" }, plaetze: 10, reserve: 2 },
  { name: "ELEVENLABS_PLAETZE=3 und Reserve 1 werden gelesen", umgebung: { [PLAETZE]: "3", [RESERVE]: "1" }, plaetze: 3, reserve: 1 },
  { name: "ELEVENLABS_PLAETZE=3 ohne Reserve ergibt 3 Plaetze und 2 Reserve", umgebung: { [PLAETZE]: "3" }, plaetze: 3, reserve: 2 },
  { name: "genau am Minimum, ELEVENLABS_PLAETZE=1 und Reserve 0, gilt der Wert", umgebung: { [PLAETZE]: "1", [RESERVE]: "0" }, plaetze: 1, reserve: 0 },
];

for (const { name, umgebung, plaetze, reserve } of GUELTIG) {
  test(`ElevenLabs-Plaetze in der Konfiguration: ${name}`, () => {
    const ist = konfigurationMit(umgebung);
    assert.deepEqual(ist.fehler, []);
    assert.deepEqual({ plaetze: ist.plaetze, reserve: ist.reserve }, { plaetze, reserve }, `config.store liest ${name}`);
  });
}

const UNGUELTIG = [
  { name: "ELEVENLABS_PLAETZE=0 liegt unter dem Minimum 1", umgebung: { [PLAETZE]: "0" }, einstellung: PLAETZE },
  { name: "ELEVENLABS_PLAETZE=abc ist keine Ganzzahl", umgebung: { [PLAETZE]: "abc" }, einstellung: PLAETZE },
  { name: "ELEVENLABS_PLAETZE=2.5 ist keine Ganzzahl", umgebung: { [PLAETZE]: "2.5" }, einstellung: PLAETZE },
  { name: "ELEVENLABS_PLAETZE_RESERVE=-1 liegt unter dem Minimum 0", umgebung: { [RESERVE]: "-1" }, einstellung: RESERVE },
  { name: "ELEVENLABS_PLAETZE_RESERVE=abc ist keine Ganzzahl", umgebung: { [RESERVE]: "abc" }, einstellung: RESERVE },
];

for (const { name, umgebung, einstellung } of UNGUELTIG) {
  test(`ElevenLabs-Plaetze in der Konfiguration: ${name} und steht mit Namen in der Fehlerliste`, () => {
    const { fehler } = konfigurationMit(umgebung);
    assert.ok(
      fehler.some((meldung) => meldung.startsWith(`${einstellung}=`)),
      `configFatalErrors() nennt ${einstellung}: ${fehler.join("|")}`,
    );
  });
}

const RESERVE_NICHT_DARUNTER = [
  { name: "ELEVENLABS_PLAETZE=2 ohne Reserve, die Standard-Reserve 2 liegt nicht darunter", umgebung: { [PLAETZE]: "2" } },
  { name: "ELEVENLABS_PLAETZE=2 und Reserve 2", umgebung: { [PLAETZE]: "2", [RESERVE]: "2" } },
];

for (const { name, umgebung } of RESERVE_NICHT_DARUNTER) {
  test(`ElevenLabs-Plaetze in der Konfiguration: ${name}, dann verweigert Hermes den Start mit Meldung zur Reserve`, () => {
    const { fehler } = konfigurationMit(umgebung);
    assert.ok(
      fehler.some((meldung) => meldung.startsWith(`${RESERVE}=`) && meldung.includes(`${PLAETZE}=`)),
      `configFatalErrors() nennt ${RESERVE} und ${PLAETZE}: ${fehler.join("|")}`,
    );
  });
}
