import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";

async function probeLaufen(antwort) {
  const dienst = createServer((anfrage, rueckgabe) => {
    anfrage.resume();
    anfrage.on("end", () => {
      rueckgabe.writeHead(antwort);
      rueckgabe.end("{}");
    });
  });
  await new Promise((fertig) => dienst.listen(0, "127.0.0.1", fertig));
  const env = {
    PATH: process.env.PATH,
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "79",
    SLACK_ALERT_URL: `http://127.0.0.1:${dienst.address().port}/slack`,
  };
  const kind = spawn("node", ["tools/deploy-weg.mjs", "alarmprobe"], { env });
  const code = await new Promise((fertig) => kind.on("close", fertig));
  dienst.close();
  return code;
}

for (const { antwort, code, fall } of [
  { antwort: 299, code: 0, fall: "Slack nimmt den Alarm an" },
  { antwort: 300, code: 1, fall: "Slack nimmt den Alarm nicht an" },
]) {
  test(`Alarmprobe: ${fall} (${antwort}), die Probe endet mit ${code}`, async () => {
    assert.equal(await probeLaufen(antwort), code);
  });
}
