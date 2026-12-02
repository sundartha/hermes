import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startServer } from "../helpers.js";

const GRUND = "FAKE_ORIGINATE=true ist nur mit SKIP_TWILIO_SIGNATURE_CHECK=true";

function vorspann(inhalt) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "startserver-ausgabe-"));
  const datei = path.join(dir, "vorspann.cjs");
  fs.writeFileSync(datei, inhalt);
  return datei;
}

test("startServer: Abbruch beim Start nennt den Grund des Servers im Fehler", async () => {
  await assert.rejects(
    startServer({ env: { FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "false" } }),
    (fehler) => {
      assert.match(fehler.message, /Server vorzeitig beendet \(code 1\)/);
      assert.ok(fehler.message.includes(GRUND), fehler.message);
      return true;
    },
  );
});

test("startServer: Ausgabe, die nach dem Exit des Servers noch in der Leitung steht, bleibt im Fehler", async () => {
  const datei = vorspann(
    [
      'const { spawn } = require("node:child_process");',
      'const nachzuegler = "setTimeout(() => process.stderr.write(\\"SPAETE-MARKE\\\\n\\"), 300)";',
      'spawn(process.execPath, ["-e", nachzuegler], { stdio: ["ignore", "inherit", "inherit"], env: {}, detached: true }).unref();',
      'process.stderr.write("FRUEHE-MARKE\\n");',
      "process.exit(1);",
    ].join("\n"),
  );
  await assert.rejects(startServer({ env: { NODE_OPTIONS: `--require ${datei}` } }), (fehler) => {
    assert.match(fehler.message, /Server vorzeitig beendet \(code 1\)/);
    assert.ok(fehler.message.includes("FRUEHE-MARKE"), fehler.message);
    assert.ok(fehler.message.includes("SPAETE-MARKE"), fehler.message);
    return true;
  });
});

test("startServer: regulärer Start liefert Port und erreichbaren Server", async () => {
  const server = await startServer();
  try {
    assert.ok(server.port > 0);
    assert.equal(server.localUrl, `http://localhost:${server.port}`);
  } finally {
    await server.stop();
  }
});
