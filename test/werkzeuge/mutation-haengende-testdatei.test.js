import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { mutationUrteil } from "../../tools/pruefen.mjs";
import { warteAufErgebnis } from "../gemeinsam/instanz-ausgabe.js";
import { TESTGRUPPE } from "../gemeinsam/testgruppe.mjs";
import { gemerkt, IM_TESTLAUF, MIT_GESTELLTER_UHR, mitProbe, mutationMitGestellterUhr, probeUmgebung, PRUEFEN, quelldateien, TESTLAUF, ZEITGRENZE } from "../helpers/mutation-probe.mjs";

const FRIST_JE_TESTDATEI_MS = 180_000;
const FRIST_JE_FEHLER_MS = 1_500_000;
const HAENGT = "test/haengt.test.js";
const VORHER = { "src/quelle.mjs": "export {};\n", [HAENGT]: "" };
const NACHHER = { "src/quelle.mjs": "export const wert = true;\n" };

const haengtWenn = (bedingung, uhrVorMs) => `import { connect } from "node:net";
import { gemerkteLaeufe, merke, merkeLauf, mitFehler } from ${JSON.stringify(IM_TESTLAUF)};
merkeLauf();
const ersterLauf = gemerkteLaeufe().length === 1;
if (${bedingung}) {
  merke("haengende-prozesse.txt", process.pid);
  setInterval(() => {}, 1000);
  connect(process.env.PROBE_UHR).on("error", () => {}).write(String(${uhrVorMs}));
}
`;

function lebt(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    return fehler.code === "EPERM";
  }
}

const haengende = (probe) => gemerkt(probe, "haengende-prozesse.txt").map(Number);

async function haengenderLauf(testlauf, pruefe) {
  await mitProbe({ vorher: { ...VORHER, [TESTLAUF]: testlauf }, nachher: NACHHER }, async (probe) => {
    try {
      const { ergebnisse, stdout } = await mutationMitGestellterUhr(probe);
      const [{ ergebnis, test: toeter }] = ergebnisse;
      pruefe({ urteil: { ergebnis, test: toeter }, stdout, prozesse: haengende(probe) });
    } finally {
      for (const pid of haengende(probe)) if (lebt(pid)) process.kill(pid, "SIGTERM");
    }
  });
}

test("Hängt unter dem Mutanten eine Testdatei, aber läuft sie ohne Mutant grün, gilt der Mutant als von genau dieser Datei getötet, und der hängende Testlauf ist beendet", ZEITGRENZE, async () => {
  await haengenderLauf(haengtWenn("mitFehler()", FRIST_JE_TESTDATEI_MS), ({ urteil, prozesse }) => {
    assert.deepEqual(urteil, { ergebnis: "getötet", test: HAENGT });
    assert.equal(prozesse.length, 2, "der erste Lauf und die Bestätigung hängen");
    assert.deepEqual(prozesse.filter(lebt), []);
  });
});

test("Hängt eine Testdatei auch ohne Mutant (Basis), bleibt das sichtbar „nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen“, nennt die Datei mit ihrer Laufzeit und gilt nicht als getötet", ZEITGRENZE, async () => {
  await haengenderLauf(haengtWenn("true", `ersterLauf ? ${FRIST_JE_TESTDATEI_MS} : ${FRIST_JE_FEHLER_MS - FRIST_JE_TESTDATEI_MS}`), ({ urteil, stdout }) => {
    assert.deepEqual(urteil, { ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen", test: "" });
    assert.match(stdout, /Frist abgelaufen, lief noch: test\/haengt\.test\.js 1320 s \|$/m);
    assert.doesNotMatch(stdout, /"unbemerkt":true/, "Nach abgelaufener Frist ist offen, ob der Fehler unbemerkt bliebe");
  });
});

test("Hängt eine Testdatei beim ersten Mutant-Lauf nur wegen Last, läuft derselbe Lauf bei der Bestätigung grün, gilt der Mutant nicht als von dieser Datei getötet, sondern als überlebt", ZEITGRENZE, async () => {
  await haengenderLauf(haengtWenn("ersterLauf", FRIST_JE_TESTDATEI_MS), ({ urteil }) => {
    assert.deepEqual(urteil, { ergebnis: "überlebt", test: "" });
  });
});

const LANGE_KONTROLLE_MS = 1_200_000;
const REST_BIS_ZUR_FRIST_JE_FEHLER_MS = FRIST_JE_FEHLER_MS - FRIST_JE_TESTDATEI_MS - LANGE_KONTROLLE_MS;
const LANGE_GRUENE_KONTROLLE = `${haengtWenn("mitFehler()", `ersterLauf ? ${FRIST_JE_TESTDATEI_MS} : ${REST_BIS_ZUR_FRIST_JE_FEHLER_MS}`)}
if (!mitFehler()) connect(process.env.PROBE_UHR).end("${LANGE_KONTROLLE_MS}");
`;

test("Läuft die Gesamtfrist bei der Bestätigung mit Mutant ab, zählt der grüne Kontrolllauf ohne Mutant nicht als geprüfter Test", ZEITGRENZE, async () => {
  await haengenderLauf(LANGE_GRUENE_KONTROLLE, ({ urteil }) => {
    assert.deepEqual(urteil, { ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen", test: "" });
  });
});

const MELDET_SICH_UND_HAENGT = `import { connect } from "node:net";
connect(process.env.PROBE_LEITUNG).on("connect", function melden() { this.write(String(process.pid)); }).on("close", () => process.exit()).resume();
setInterval(() => {}, 1000);
`;

const HAENGT_IN_EIGENER_PROZESSGRUPPE_WIE_DER_ECHTE_TESTLAUF = `import { gruppenlauf } from ${JSON.stringify(pathToFileURL(TESTGRUPPE).href)};
gruppenlauf(["--input-type=module", "--eval", ${JSON.stringify(MELDET_SICH_UND_HAENGT)}], { stdio: "ignore" });
`;

const NACHFRIST_NACH_ABBRUCH_MS = 10_000;
const UEBERGEHT_SIGTERM = `${MELDET_SICH_UND_HAENGT}
process.on("SIGTERM", () => connect(process.env.PROBE_UHR).on("error", () => {}).write("${NACHFRIST_NACH_ABBRUCH_MS}"));
`;

async function mitLaufendemTestlauf(testlauf, ablauf) {
  const ordner = mkdtempSync("/tmp/leitung-");
  const leitung = join(ordner, "leitung");
  const server = createServer();
  await once(server.listen(leitung), "listening");
  try {
    await mitProbe({ vorher: { ...VORHER, [TESTLAUF]: testlauf }, nachher: { ...NACHHER, "src/neu.mjs": "export const neu = true;\n" } }, async (probe) => {
      const vorDemLauf = quelldateien(probe);
      const werkzeug = spawn(process.execPath, [...MIT_GESTELLTER_UHR, PRUEFEN, "mutation", "--basis", probe.basis], { cwd: probe.repo, env: probeUmgebung(probe, { PROBE_LEITUNG: leitung, PROBE_UHR: join(ordner, "uhr") }), stdio: "ignore", detached: true });
      const beendet = once(werkzeug, "exit");
      const zuFrueh = beendet.then(([code]) => assert.fail(`Das Werkzeug endete mit ${code}, bevor ein Testlauf mit Fehler begann`));
      const [verbindung] = await warteAufErgebnis(() => "Start des Testlaufs mit Fehler", () => Promise.race([once(server, "connection"), zuFrueh]));
      const [pid] = await once(verbindung, "data");
      const testlaufBeendet = once(verbindung, "close");
      try {
        await ablauf({ probe, vorDemLauf, werkzeug, beendet, testprozess: Number(pid) });
      } finally {
        if (lebt(-werkzeug.pid)) process.kill(-werkzeug.pid, "SIGTERM");
        verbindung.end();
        await testlaufBeendet;
      }
    });
  } finally {
    server.close();
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Wird der Lauf mit SIGKILL beendet, während ein Test mit Fehler läuft, steht unter src/ kein eingebauter Fehler, und nicht eingecheckte Änderungen sind noch da", ZEITGRENZE, async () => {
  await mitLaufendemTestlauf(MELDET_SICH_UND_HAENGT, async ({ probe, vorDemLauf, werkzeug, beendet }) => {
    werkzeug.kill("SIGKILL");
    await beendet;
    assert.deepEqual(quelldateien(probe), vorDemLauf);
  });
});

for (const [signal, code] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
  test(`Wird der Lauf mit ${signal} abgebrochen, endet er mit ${code}, der Testprozess in seiner eigenen Prozessgruppe ist beendet, src/ unverändert, und im Temp-Ordner bleibt nichts liegen`, ZEITGRENZE, async () => {
    await mitLaufendemTestlauf(HAENGT_IN_EIGENER_PROZESSGRUPPE_WIE_DER_ECHTE_TESTLAUF, async ({ probe, vorDemLauf, werkzeug, beendet, testprozess }) => {
      werkzeug.kill(signal);
      assert.deepEqual(await beendet, [code, null]);
      assert.deepEqual({ testprozessLebt: lebt(testprozess), imTempOrdner: readdirSync(probe.temp) }, { testprozessLebt: false, imTempOrdner: [] });
      assert.deepEqual(quelldateien(probe), vorDemLauf);
    });
  });
}

test("Übergeht ein Testlauf nach dem Abbruch das SIGTERM, beendet ihn das Werkzeug nach 10 Sekunden hart, endet mit 143 und lässt im Temp-Ordner nichts liegen", ZEITGRENZE, async () => {
  await mitLaufendemTestlauf(UEBERGEHT_SIGTERM, async ({ probe, werkzeug, beendet, testprozess }) => {
    werkzeug.kill("SIGTERM");
    assert.deepEqual(await warteAufErgebnis(() => "Ende des Werkzeugs nach dem Abbruch", () => beendet), [143, null]);
    assert.deepEqual({ testprozessLebt: lebt(testprozess), imTempOrdner: readdirSync(probe.temp) }, { testprozessLebt: false, imTempOrdner: [] });
  });
});

test("Die Zusammenfassung nennt jede Testdatei aus liefNoch mit Laufzeit in der Zeile des Mutanten, und der Mutant bleibt rot", () => {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-haengt-urteil-"));
  const zusammenfassung = join(ordner, "zusammenfassung.md");
  const vorher = { GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY };
  process.env.GITHUB_STEP_SUMMARY = zusammenfassung;
  try {
    const mutant = { schluessel: "src/quelle.mjs:3/1", mutation: "StringLiteral: \"\"", ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen", liefNoch: [{ datei: "test/a.test.js", sekunden: 1234 }, { datei: "test/b.test.js", sekunden: 7 }] };
    assert.equal(mutationUrteil([mutant], 1), false);
    const zeile = readFileSync(zusammenfassung, "utf8").split("\n").find((text) => text.includes("src/quelle.mjs:3/1`"));
    assert.ok(zeile.endsWith("| nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen, lief noch: test/a.test.js 1234 s, test/b.test.js 7 s |"), `Die Zeile endet mit Ergebnis und Laufzeiten, ohne Spalte für eine Begründung: ${zeile}`);
    assert.equal(zeile.includes("hängt"), false);
  } finally {
    for (const [name, wert] of Object.entries(vorher)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
    rmSync(ordner, { recursive: true, force: true });
  }
});

test("Ohne hängende Testdatei bleibt die Zeile der Tabelle ohne Zusatz", () => {
  const ordner = mkdtempSync(join(tmpdir(), "mutation-haengt-urteil-"));
  const zusammenfassung = join(ordner, "zusammenfassung.md");
  const vorher = process.env.GITHUB_STEP_SUMMARY;
  process.env.GITHUB_STEP_SUMMARY = zusammenfassung;
  try {
    mutationUrteil([{ schluessel: "src/quelle.mjs:3/1", mutation: "StringLiteral: \"\"", ergebnis: "nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen" }], 1);
    assert.match(readFileSync(zusammenfassung, "utf8"), /\| nicht zu Ende geprüft, 0 von 1 Tests, Frist abgelaufen \|$/m, "Die Zeile endet mit dem Ergebnis, ohne Spalte für eine Begründung");
  } finally {
    if (vorher === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = vorher;
    rmSync(ordner, { recursive: true, force: true });
  }
});
