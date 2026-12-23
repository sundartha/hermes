import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { abrufMitFrist, mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { TESTGRUPPE } from "../gemeinsam/testgruppe.mjs";
import { freierPort } from "./ersatz-starten.js";

const TESTFRIST = { timeout: 60_000 };
const HTTP_OK = 200;
const STARTHELFER = new URL("./ersatz-starten.js", import.meta.url).href;
const ABGELEHNT = "ECONNREFUSED";
const HAENGT = "await new Promise(() => {});";
const ENDET_NORMAL = "";

function testMitErsatz(port, danach) {
  return `import assert from "node:assert/strict";
import test from "node:test";
import { starteErsatz } from ${JSON.stringify(STARTHELFER)};
test("benutzt den Ersatz-Server", async (t) => {
  const ersatz = await starteErsatz(t, { PORT: ${JSON.stringify(String(port))} });
  assert.equal((await ersatz.hole("/status")).status, ${HTTP_OK});
  ${danach}
});
`;
}

async function starteTestlauf(t, danach) {
  const port = await freierPort();
  const ordner = mkdtempSync(join(tmpdir(), "ersatz-abbruch-"));
  const datei = join(ordner, "benutzt-ersatz.test.mjs");
  writeFileSync(datei, testMitErsatz(port, danach));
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
  return { port, lauf, ende, ausgabe: () => text.wert };
}

async function statusVon(port) {
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${port}/status`);
    await antwort.arrayBuffer();
    return antwort.status;
  } catch {
    return null;
  }
}

async function warteAufErsatz(t, { port, lauf, ausgabe }) {
  while ((await statusVon(port)) !== HTTP_OK) {
    if (t.signal.aborted || lauf.exitCode !== null || lauf.signalCode !== null) assert.fail(`Der Ersatz-Server des Testlaufs hat GET /status nie mit 200 beantwortet. Ausgabe:\n${ausgabe()}`);
    await new Promise((weiter) => setImmediate(weiter));
  }
}

function verbindungsversuch(port) {
  return new Promise((fertig) => {
    const verbindung = mitAntwortfrist(connect({ host: "127.0.0.1", port }));
    verbindung.once("connect", () => {
      verbindung.destroy();
      fertig("angenommen, der Server lebt noch");
    });
    verbindung.once("error", (fehler) => fertig(fehler.code ?? fehler.message));
  });
}

test("Wird ein Testlauf abgebrochen, während ein Test den Ersatz-Server benutzt, endet auch der Ersatz-Server", TESTFRIST, async (t) => {
  const testlauf = await starteTestlauf(t, HAENGT);
  await warteAufErsatz(t, testlauf);

  testlauf.lauf.kill("SIGTERM");
  assert.deepEqual(await testlauf.ende, { code: null, signal: "SIGTERM" }, testlauf.ausgabe());

  assert.equal(await verbindungsversuch(testlauf.port), ABGELEHNT, `Ersatz-Server auf Port ${testlauf.port} soll nach dem Abbruch des Testlaufs beendet sein`);
});

test("Endet ein Test normal, ist sein Ersatz-Server beendet und der Testlauf grün", TESTFRIST, async (t) => {
  const testlauf = await starteTestlauf(t, ENDET_NORMAL);

  assert.deepEqual(await testlauf.ende, { code: 0, signal: null }, testlauf.ausgabe());

  assert.equal(await verbindungsversuch(testlauf.port), ABGELEHNT, `Ersatz-Server auf Port ${testlauf.port} soll nach dem Ende des Tests beendet sein`);
});
