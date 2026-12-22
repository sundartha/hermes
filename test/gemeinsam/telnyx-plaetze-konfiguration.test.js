import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { ROOT } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";

const PLAETZE = "TELNYX_PLAETZE";
const RESERVE = "TELNYX_PLAETZE_RESERVE";
const SKRIPT = [
  'import("./src/config.ts").then(({ config, CONFIG_NAMESPACES, configFatalErrors }) => {',
  "const store = Object.fromEntries(CONFIG_NAMESPACES.store.map((schluessel) => [schluessel, config.store[schluessel]]));",
  "process.stdout.write(JSON.stringify({ fehler: configFatalErrors(), plaetze: store.telnyxPlaetze ?? null, reserve: store.telnyxPlaetzeReserve ?? null }));",
  "});",
].join("\n");

function konfigurationMit(umgebung) {
  const env = kindUmgebung({ NODE_ENV: "test", ...umgebung });
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", SKRIPT], { cwd: ROOT, env, encoding: "utf8" }));
}

const GUELTIG = [
  { name: "ohne Angabe gelten 100 Plaetze und 10 Reserve", umgebung: {}, plaetze: 100, reserve: 10 },
  { name: "leere Werte gelten als ohne Angabe, 100 Plaetze und 10 Reserve", umgebung: { [PLAETZE]: "", [RESERVE]: "" }, plaetze: 100, reserve: 10 },
  { name: "TELNYX_PLAETZE=10 und Reserve 2 werden gelesen", umgebung: { [PLAETZE]: "10", [RESERVE]: "2" }, plaetze: 10, reserve: 2 },
  { name: "TELNYX_PLAETZE=3 und Reserve 1 werden gelesen", umgebung: { [PLAETZE]: "3", [RESERVE]: "1" }, plaetze: 3, reserve: 1 },
  { name: "genau am Minimum, TELNYX_PLAETZE=1 und Reserve 0, gilt der Wert", umgebung: { [PLAETZE]: "1", [RESERVE]: "0" }, plaetze: 1, reserve: 0 },
  { name: "TELNYX_PLAETZE=11 ohne Reserve ergibt 11 Plaetze und 10 Reserve", umgebung: { [PLAETZE]: "11" }, plaetze: 11, reserve: 10 },
];

for (const { name, umgebung, plaetze, reserve } of GUELTIG) {
  test(`Telnyx-Plaetze in der Konfiguration: ${name}`, () => {
    const ist = konfigurationMit(umgebung);
    assert.deepEqual(ist.fehler, []);
    assert.deepEqual({ plaetze: ist.plaetze, reserve: ist.reserve }, { plaetze, reserve }, `config.store liest ${name}`);
  });
}

const UNGUELTIG = [
  { name: "TELNYX_PLAETZE=0 liegt unter dem Minimum 1", umgebung: { [PLAETZE]: "0" }, einstellung: PLAETZE },
  { name: "TELNYX_PLAETZE=abc ist keine Ganzzahl", umgebung: { [PLAETZE]: "abc" }, einstellung: PLAETZE },
  { name: "TELNYX_PLAETZE=2.5 ist keine Ganzzahl", umgebung: { [PLAETZE]: "2.5" }, einstellung: PLAETZE },
  { name: "TELNYX_PLAETZE_RESERVE=-1 liegt unter dem Minimum 0", umgebung: { [RESERVE]: "-1" }, einstellung: RESERVE },
  { name: "TELNYX_PLAETZE_RESERVE=abc ist keine Ganzzahl", umgebung: { [RESERVE]: "abc" }, einstellung: RESERVE },
];

for (const { name, umgebung, einstellung } of UNGUELTIG) {
  test(`Telnyx-Plaetze in der Konfiguration: ${name} und steht mit Namen in der Fehlerliste`, () => {
    const { fehler } = konfigurationMit(umgebung);
    assert.ok(
      fehler.some((meldung) => meldung.startsWith(`${einstellung}=`)),
      `configFatalErrors() nennt ${einstellung}: ${fehler.join("|")}`,
    );
  });
}

const RESERVE_NICHT_DARUNTER = [
  { name: "TELNYX_PLAETZE=10 ohne Reserve, die Standard-Reserve 10 liegt nicht darunter", umgebung: { [PLAETZE]: "10" } },
  { name: "TELNYX_PLAETZE=3 und Reserve 3", umgebung: { [PLAETZE]: "3", [RESERVE]: "3" } },
  { name: "TELNYX_PLAETZE=3 und Reserve 5", umgebung: { [PLAETZE]: "3", [RESERVE]: "5" } },
];

for (const { name, umgebung } of RESERVE_NICHT_DARUNTER) {
  test(`Telnyx-Plaetze in der Konfiguration: ${name}, dann verweigert Hermes den Start mit Meldung zur Reserve`, () => {
    const { fehler } = konfigurationMit(umgebung);
    assert.ok(
      fehler.some((meldung) => meldung.startsWith(`${RESERVE}=`) && meldung.includes(`${PLAETZE}=`)),
      `configFatalErrors() nennt ${RESERVE} und ${PLAETZE}: ${fehler.join("|")}`,
    );
  });
}
