import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fuehreLastlaufAus } from "../../scripts/last/lauf.mjs";
import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { EREIGNISSE, bashSchritt, laeuft, laufendeSchritte, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

const ZEITGRENZE_MS = 300_000;
const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const LAUF = fileURLToPath(new URL("../../scripts/last/lauf.mjs", import.meta.url));
const WORKFLOW = workflow("ci.yml");
const LASTLAUF_JOB = WORKFLOW.jobs.lastlauf;
const IN_DER_MERGE_SCHLANGE = { github: EREIGNISSE.merge_group, inputs: {} };

function schrittDerMergeSchlange(befehl) {
  const treffer = laufendeSchritte(LASTLAUF_JOB, IN_DER_MERGE_SCHLANGE).filter((schritt) => befehl.test(schritt.run ?? ""));
  assert.equal(treffer.length, 1, `Im Job Lastlauf läuft genau ein Schritt mit ${befehl}`);
  return treffer[0];
}

test("H2b CI: Lastlauf-Job laeuft nur in der Merge-Queue, nicht bei push auf master, am Pull Request oder im Tageslauf", () => {
  assert.ok(Object.hasOwn(WORKFLOW.on, "merge_group"), "ci.yml startet in der Merge-Queue");
  for (const [name, github] of Object.entries(EREIGNISSE)) {
    assert.equal(laeuft(LASTLAUF_JOB.if, { github, inputs: {} }), name === "merge_group", name);
  }
});

test("H2b CI: ein roter Lastlauf und eine rote Rotprobe machen den Job rot", () => {
  const messung = schrittDerMergeSchlange(/scripts\/last\/lauf\.mjs k6/);
  const rotprobe = schrittDerMergeSchlange(/--rotprobe=/);
  for (const eintrag of [LASTLAUF_JOB, messung, rotprobe]) assert.ok(!eintrag["continue-on-error"], `„${eintrag.name}“ läuft nach einem Fehler weiter`);
});

const rotWegen = (...gruende) => JSON.stringify({ urteil: { gruen: false, gruende } });
const GRUENER_LAUF = JSON.stringify({ urteil: { gruen: true, gruende: [] } });
const ABBRUCH_OHNE_URTEIL = "";
const WIE_ERWARTET = { fehler: rotWegen("fehlerquote"), verwerfen: rotWegen("verlorene_anrufe") };

async function rotprobeSchritt(ausgaben) {
  const ordner = mkdtempSync(join(tmpdir(), "rotprobe-"));
  try {
    const faelle = Object.entries(ausgaben).map(([art, zeile]) => `"scripts/last/lauf.mjs --rotprobe=${art} k6") echo "Lastlauf startet"; echo '${zeile}'; exit 1;;`);
    writeFileSync(join(ordner, "node"), `#!/usr/bin/env bash\ncase "$*" in\n${faelle.join("\n")}\nesac\necho "unerwarteter Aufruf: $*" >&2\nexit 97\n`);
    chmodSync(join(ordner, "node"), 0o755);
    return await bashSchritt(schrittDerMergeSchlange(/--rotprobe=/), { cwd: ordner, umgebung: runnerUmgebung({ PATH: `${ordner}:${process.env.PATH}` }) });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("H2b CI: der Schritt Rotprobe ist grün, wenn beide Rotproben aus ihrem Grund rot werden", async () => {
  const lauf = await rotprobeSchritt(WIE_ERWARTET);
  assert.equal(lauf.status, 0, lauf.ausgabe);
});

const UNTAUGLICHE_ROTPROBEN = [
  ["bleibt der Lauf mit erzwungenen Fehlern grün", { fehler: GRUENER_LAUF }],
  ["bleibt der Lauf mit verworfenem Anruf grün", { verwerfen: GRUENER_LAUF }],
  ["wird der Lauf mit erzwungenen Fehlern aus einem anderen Grund rot", { fehler: rotWegen("verlorene_anrufe") }],
  ["wird der Lauf mit verworfenem Anruf aus einem anderen Grund rot", { verwerfen: rotWegen("fehlerquote") }],
  ["bricht der Lauf ohne Urteil ab", { fehler: ABBRUCH_OHNE_URTEIL }],
];

for (const [fall, abweichend] of UNTAUGLICHE_ROTPROBEN) {
  test(`H2b CI: ${fall}, ist der Schritt Rotprobe rot und nennt die Probe`, async () => {
    const lauf = await rotprobeSchritt({ ...WIE_ERWARTET, ...abweichend });
    assert.notEqual(lauf.status, 0, lauf.ausgabe);
    assert.match(lauf.stdout, new RegExp(`Rotprobe ${Object.keys(abweichend)[0]}: der Lauf wurde nicht`));
  });
}

test("H2b Treiber: unbekannte Rotprobe-Art bricht ab, bevor eine Umgebung startet", async () => {
  let gestartet = 0;
  const starte = async () => void (gestartet += 1);
  await assert.rejects(fuehreLastlaufAus({ rotprobe: "unsinn", starte }), /Lastlauf abgebrochen: rotprobe/);
  assert.equal(gestartet, 0);
});

test("H2b Treiber: --rotprobe mit unbekanntem Wert beendet den Aufruf mit Exit 1 und nennt den Grund", { timeout: ZEITGRENZE_MS }, async () => {
  const lauf = await skriptLauf("scripts/last/lauf.mjs", [process.execPath, LAUF, "--rotprobe=unsinn", process.execPath], { cwd: WURZEL });
  assert.equal(lauf.status, 1);
  assert.match(lauf.stderr, /Lastlauf abgebrochen: rotprobe/);
  assert.equal(lauf.stdout, "");
});

test("H2b Treiber: die Rotprobe-Art kommt in der Umgebung an", async () => {
  const gesehen = [];
  const starte = async (optionen) => {
    gesehen.push(optionen);
    throw new Error("stopp");
  };
  await assert.rejects(fuehreLastlaufAus({ rotprobe: "fehler", starte }), /stopp/);
  await assert.rejects(fuehreLastlaufAus({ starte }), /stopp/);
  assert.deepEqual(gesehen, [{ rotprobe: "fehler" }, { rotprobe: undefined }]);
});

const ROTPROBEN = [
  ["H2b Lauf: erzwungene Fehlerquote macht den Lauf rot", "fehler", "fehlerquote"],
  ["H2b Lauf: ein verworfener Anruf macht den Lauf rot", "verwerfen", "verlorene_anrufe"],
];

for (const [name, rotprobe, grund] of ROTPROBEN) {
  test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!process.env.K6_BEFEHL) return t.skip("kein k6 (K6_BEFEHL fehlt)");
    if (!postgresVorhanden()) return;
    const lauf = await fuehreLastlaufAus({ k6Befehl: process.env.K6_BEFEHL.split(" "), rotprobe });
    assert.equal(lauf.urteil.gruen, false);
    assert.ok(lauf.urteil.gruende.includes(grund));
  });
}
