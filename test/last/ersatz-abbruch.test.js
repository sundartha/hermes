import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { TESTGRUPPE } from "../gemeinsam/testgruppe.mjs";

const TESTFRIST = { timeout: 60_000 };
const HTTP_OK = 200;
const STARTHELFER = new URL("./ersatz-starten.js", import.meta.url).href;
const KEIN_PROZESS = "ESRCH";
const HAENGT = "await new Promise(() => {});";
const ENDET_NORMAL = "";

function testMitErsatz(pidDatei, danach) {
  return `import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import { starteErsatz } from ${JSON.stringify(STARTHELFER)};
test("benutzt den Ersatz-Server", async (t) => {
  const ersatz = await starteErsatz(t);
  assert.equal((await ersatz.hole("/status")).status, ${HTTP_OK});
  writeFileSync(${JSON.stringify(pidDatei)}, String(ersatz.kind.pid));
  ${danach}
});
`;
}

async function starteTestlauf(t, danach) {
  const ordner = mkdtempSync(join(tmpdir(), "ersatz-abbruch-"));
  const datei = join(ordner, "benutzt-ersatz.test.mjs");
  const pidDatei = join(ordner, "ersatz-prozess.txt");
  writeFileSync(datei, testMitErsatz(pidDatei, danach));
  const lauf = spawn(process.execPath, [TESTGRUPPE, "--test", datei], {
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const text = { wert: "" };
  for (const strom of [lauf.stdout, lauf.stderr]) strom.on("data", (teil) => (text.wert += teil));
  const ende = once(lauf, "exit").then(([code, signal]) => ({ code, signal }));
  t.after(async () => {
    lauf.kill("SIGTERM");
    await ende;
    rmSync(ordner, { recursive: true, force: true });
  });
  return { lauf, ende, ausgabe: () => text.wert, ersatzPid: () => (existsSync(pidDatei) ? Number(readFileSync(pidDatei, "utf8")) : 0) };
}

async function warteAufErsatz(t, { lauf, ausgabe, ersatzPid }) {
  while (ersatzPid() === 0) {
    if (t.signal.aborted || lauf.exitCode !== null || lauf.signalCode !== null) assert.fail(`Der Ersatz-Server des Testlaufs hat GET /status nie mit 200 beantwortet. Ausgabe:\n${ausgabe()}`);
    await new Promise((weiter) => setImmediate(weiter));
  }
}

function lebt(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    return fehler.code !== KEIN_PROZESS;
  }
}

test("Wird ein Testlauf abgebrochen, während ein Test den Ersatz-Server benutzt, endet auch der Ersatz-Server", TESTFRIST, async (t) => {
  const testlauf = await starteTestlauf(t, HAENGT);
  await warteAufErsatz(t, testlauf);

  testlauf.lauf.kill("SIGTERM");
  assert.deepEqual(await testlauf.ende, { code: null, signal: "SIGTERM" }, testlauf.ausgabe());

  assert.equal(lebt(testlauf.ersatzPid()), false, "der Ersatz-Server soll nach dem Abbruch des Testlaufs beendet sein");
});

test("Endet ein Test normal, ist sein Ersatz-Server beendet und der Testlauf grün", TESTFRIST, async (t) => {
  const testlauf = await starteTestlauf(t, ENDET_NORMAL);

  assert.deepEqual(await testlauf.ende, { code: 0, signal: null }, testlauf.ausgabe());

  assert.ok(testlauf.ersatzPid() > 0, "der Testlauf hat den Ersatz-Server benutzt");
  assert.equal(lebt(testlauf.ersatzPid()), false, "der Ersatz-Server soll nach dem Ende des Tests beendet sein");
});
