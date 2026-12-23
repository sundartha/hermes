import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { VERGLEICH_LINKS_STATUS_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { STATUS_PATH } from "../../src/begriffe/betriebswege.ts";
import { ANRUFE_KOPF } from "../../src/routes/intern-status.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKRIPT = join(REPO, "scripts", "staging-live-vergleich.mjs");
const server = [];

function starte(anfragen) {
  const s = createServer((req, res) => {
    anfragen.push(req.url);
    res.writeHead(200, { "content-type": "application/json", [ANRUFE_KOPF]: "echt" });
    res.end(JSON.stringify({ commit: "aaaaaaa" }));
  });
  server.push(s);
  return new Promise((fertig) => s.listen(0, "127.0.0.1", () => fertig(`http://127.0.0.1:${s.address().port}`)));
}

after(() => {
  for (const s of server) s.close();
});

describe("staging-live-vergleich nutzt Pfad und Kopf der Statusroute", () => {
  it("fragt STATUS_PATH ab und liest die Anruflage aus ANRUFE_KOPF", async () => {
    const anfragen = [];
    const basis = await starte(anfragen);
    const seite = { basis, statusToken: VERGLEICH_LINKS_STATUS_TOKEN };
    const ergebnis = await new Promise((fertig) => {
      const kind = execFile(process.execPath, [SKRIPT], { cwd: REPO, env: { PATH: process.env.PATH }, encoding: "utf8" }, (fehler, stdout) => {
        fertig({ status: fehler ? fehler.code : 0, stdout });
      });
      kind.stdin.end(JSON.stringify({ links: seite, rechts: seite }));
    });
    assert.deepEqual(anfragen, [STATUS_PATH, STATUS_PATH]);
    assert.equal(ergebnis.status, 0);
    assert.match(ergebnis.stdout, /keine Abweichung/);
  });
});
