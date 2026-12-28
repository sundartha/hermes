import assert from "node:assert/strict";
import { test } from "node:test";

import { gemerkt, IM_TESTLAUF, mitProbe, mutationMitGestellterUhr, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const FRIST_JE_TESTDATEI_MS = 180_000;
const REST_BIS_ZUR_FRIST_JE_FEHLER_MS = 1_320_000;
const DATEIEN = Array.from({ length: 12 }, (_, nummer) => `test/haengt-${nummer}.test.js`);
const HAENGT_MIT_UND_OHNE_FEHLER = `import { mkdirSync } from "node:fs";
import { connect } from "node:net";
import { merke, mitFehler, testdatei } from ${JSON.stringify(IM_TESTLAUF)};
const art = mitFehler() ? "mit-fehler" : "kontrolle";
function alsErste() {
  try {
    mkdirSync(process.env.PROBE_MERK + "/uhr-vorgestellt-" + art);
    return true;
  } catch {
    return false;
  }
}
merke(art + ".jsonl", JSON.stringify({ datei: testdatei, pid: process.pid }));
setInterval(() => {}, 1000);
if (alsErste()) connect(process.env.PROBE_UHR).on("error", () => {}).write(mitFehler() ? "${FRIST_JE_TESTDATEI_MS}" : "${REST_BIS_ZUR_FRIST_JE_FEHLER_MS}");
`;

function lebt(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    return fehler.code === "EPERM";
  }
}

const gestartete = (probe, art) => gemerkt(probe, `${art}.jsonl`).map((zeile) => JSON.parse(zeile));
const alleGestarteten = (probe) => [...gestartete(probe, "mit-fehler"), ...gestartete(probe, "kontrolle")];

async function anDerFrist(umgebung, pruefe) {
  const vorher = { "src/quelle.mjs": "export {};\n", [TESTLAUF]: HAENGT_MIT_UND_OHNE_FEHLER, ...Object.fromEntries(DATEIEN.map((datei) => [datei, ""])) };
  await mitProbe({ vorher, nachher: { "src/quelle.mjs": "export const wert = true;\n" } }, async (probe) => {
    try {
      const { ergebnisse, stdout } = await mutationMitGestellterUhr(probe, umgebung);
      assert.equal(ergebnisse[0].ergebnis, "nicht zu Ende geprüft, 0 von 12 Tests, Frist abgelaufen");
      const [, liefNoch] = /Frist abgelaufen, lief noch: (.+) \|$/m.exec(stdout) ?? [];
      assert.ok(liefNoch !== undefined, `Die Tabelle nennt, was an der Frist noch lief: ${stdout}`);
      pruefe({ genannt: liefNoch.split(", ").map((eintrag) => eintrag.replace(/ \d+ s$/, "")), kontrollen: gestartete(probe, "kontrolle"), prozesse: alleGestarteten(probe) });
    } finally {
      for (const { pid } of alleGestarteten(probe)) if (lebt(pid)) process.kill(pid, "SIGTERM");
    }
  });
}

for (const { fall, umgebung, gleichzeitig } of [
  { fall: "in der CI vier", umgebung: { GITHUB_ACTIONS: "true", TEST_TIEFE: undefined }, gleichzeitig: 4 },
  { fall: "innerhalb eines Tests vier", umgebung: { GITHUB_ACTIONS: undefined, TEST_TIEFE: "1" }, gleichzeitig: 4 },
  { fall: "lokal nur eine, weil dort höchstens ein Testlauf je Ordner erlaubt ist", umgebung: { GITHUB_ACTIONS: undefined, TEST_TIEFE: undefined }, gleichzeitig: 1 },
]) {
  test(`Hängen mehr Testdateien, als gleichzeitig laufen dürfen, nennt der Lauf an der Frist jede gerade laufende und beendet sie: ${fall}`, ZEITGRENZE, async () => {
    await anDerFrist({ HERMES_LOKAL_SCHWER: undefined, ...umgebung }, ({ genannt, kontrollen, prozesse }) => {
      assert.equal(new Set(genannt).size, gleichzeitig, `lief noch: ${genannt.join(", ")}`);
      assert.deepEqual(kontrollen.map(({ datei }) => datei).filter((datei) => !genannt.includes(datei)), [], "eine laufende Datei fehlt in „lief noch“");
      assert.deepEqual(prozesse.filter(({ pid }) => lebt(pid)), []);
    });
  });
}
