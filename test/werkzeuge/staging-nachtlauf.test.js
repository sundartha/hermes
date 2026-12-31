import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";
import { staging } from "../../tools/deploy-weg/staging.mjs";
import { EREIGNISSE, laufendeSchritte, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const COMMIT = "e".repeat(40);
const STATUS_TOKEN = "s".repeat(40);
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

async function starten(antwort) {
  const dienst = createServer((anfrage, rueckgabe) => {
    anfrage.resume();
    anfrage.on("end", () => {
      const [status, daten] = antwort(new URL(anfrage.url, "http://127.0.0.1").pathname);
      rueckgabe.writeHead(status, { "content-type": "application/json", "x-hermes-anrufe": "echt" });
      rueckgabe.end(JSON.stringify(daten));
    });
  });
  await new Promise((fertig) => dienst.listen(0, "127.0.0.1", fertig));
  server.push(dienst);
  return `http://127.0.0.1:${dienst.address().port}`;
}

function stagingMit({ webhook = () => 403, mcp = 401 } = {}) {
  const commit = COMMIT;
  return (pfad) => {
    if (pfad === "/healthz") return [200, { ok: true, commit }];
    if (pfad === "/intern/status") return [200, { datenbank: true, commit, telnyxSignaturSchluessel: "ok" }];
    if (pfad === "/mcp") return [mcp, {}];
    if (pfad.startsWith("/voice/")) return [webhook(pfad), {}];
    return [404, {}];
  };
}

async function laufen(abweichung) {
  const einstellungen = { stagingUrl: await starten(stagingMit(abweichung)), statusToken: STATUS_TOKEN, absichtlichRot: false };
  const uhr = { jetzt: () => 1_700_000_123_000, warten: async () => undefined };
  return staging({
    einstellungen,
    commit: COMMIT,
    ausgabe: ausgabeAnlegen(() => undefined),
    uhr,
    probeAuth: async () => 0,
  });
}

const ROT = [
  ["fremd signiertes outbound wird mit 200 angenommen", { webhook: (p) => (p === "/voice/outbound" ? 200 : 403) }],
  ["fremd signiertes status wird mit 200 angenommen", { webhook: (p) => (p === "/voice/status" ? 200 : 403) }],
  ["outbound antwortet 500", { webhook: (p) => (p === "/voice/outbound" ? 500 : 403) }],
  ["status antwortet 404", { webhook: (p) => (p === "/voice/status" ? 404 : 403) }],
  ["tools/list ohne Anmeldung liefert 200", { mcp: 200 }],
  ["tools/list ohne Anmeldung liefert 403", { mcp: 403 }],
];

for (const [name, abweichung] of ROT) {
  test(`Rot: ${name}`, async () => {
    assert.equal(await laufen(abweichung), false);
  });
}

test("Der Nachtlauf prüft Staging mit seinen Zugängen aus dem Ablauf und wird nicht absichtlich rot", () => {
  const kontext = { github: { ...EREIGNISSE.schedule, token: "github-token" }, secrets: { STAGING_STATUS_TOKEN: STATUS_TOKEN, RENDER_API_KEY: "render-schluessel" } };
  const pruefungen = laufendeSchritte(workflow("staging.yml").jobs.staging, kontext).filter(({ run }) => /^node tools\/deploy-weg\.mjs staging --commit "\$GITHUB_SHA"$/.test(run ?? ""));
  assert.equal(pruefungen.length, 1, "im Zeitplan läuft die Prüfung von Staging genau einmal, für den Commit des Laufs");
  const { githubToken, statusToken, renderSchluessel, absichtlichRot } = einstellungenLesen("staging", { GITHUB_REPOSITORY: "sundartha/hermes", ...umgebungVon(pruefungen[0], kontext) }, ausgabeAnlegen(() => undefined));
  assert.deepEqual({ githubToken, statusToken, renderSchluessel, absichtlichRot }, { githubToken: "github-token", statusToken: STATUS_TOKEN, renderSchluessel: "render-schluessel", absichtlichRot: false });
});
