import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";
import { staging } from "../../tools/deploy-weg/staging.mjs";
import { EREIGNISSE, laufendeSchritte, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const COMMIT = "e".repeat(40);
const STATUS_TOKEN = "s".repeat(40);
const TESTSCHLUESSEL = crypto.generateKeyPairSync("ed25519");
const PEM = TESTSCHLUESSEL.privateKey.export({ type: "pkcs8", format: "pem" });
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

function mitTestschluesselSigniert(anfrage, koerper) {
  return crypto.verify(
    null,
    Buffer.from(`${anfrage.headers["telnyx-timestamp"] ?? ""}|${koerper}`),
    TESTSCHLUESSEL.publicKey,
    Buffer.from(anfrage.headers["telnyx-signature-ed25519"] ?? "", "base64"),
  );
}

async function starten(antwort) {
  const anfragen = [];
  const dienst = createServer((anfrage, rueckgabe) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => {
      const koerper = Buffer.concat(teile).toString();
      const pfad = new URL(anfrage.url, "http://127.0.0.1").pathname;
      anfragen.push({ pfad, mitTestschluessel: mitTestschluesselSigniert(anfrage, koerper) });
      const [status, daten] = antwort(pfad);
      rueckgabe.writeHead(status, { "content-type": "application/json", "x-hermes-anrufe": "echt" });
      rueckgabe.end(JSON.stringify(daten));
    });
  });
  await new Promise((fertig) => dienst.listen(0, "127.0.0.1", fertig));
  server.push(dienst);
  return { adresse: `http://127.0.0.1:${dienst.address().port}`, anfragen };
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
  const { adresse, anfragen } = await starten(stagingMit(abweichung));
  const einstellungen = { stagingUrl: adresse, statusToken: STATUS_TOKEN, telnyxSchluessel: PEM, absichtlichRot: false };
  const uhr = { jetzt: () => 1_700_000_123_000, warten: async () => undefined };
  const zeilen = [];
  const ergebnis = await staging({
    einstellungen,
    commit: COMMIT,
    ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)),
    uhr,
    probeAuth: async () => 0,
  });
  return { ergebnis, anfragen, zeilen };
}

test("Staging mit echtem Telnyx-Schlüssel: die Prüfung bleibt grün und sendet nichts mit dem Testschlüssel", async () => {
  const { ergebnis, anfragen, zeilen } = await laufen();
  assert.equal(ergebnis, true);
  const voice = anfragen.filter((a) => a.pfad.startsWith("/voice/"));
  assert.deepEqual(voice.map((a) => a.pfad), ["/voice/outbound", "/voice/status"]);
  assert.ok(voice.every((a) => !a.mitTestschluessel));
  assert.ok(!zeilen.some((z) => z.includes("Richtig signierter")));
  assert.ok(zeilen.includes("Mit fremdem Schlüssel signierter Test-Webhook voice/outbound: HTTP 403, erwartet 403"));
  assert.ok(zeilen.includes("Mit fremdem Schlüssel signierter Test-Webhook voice/status: HTTP 403, erwartet 403"));
});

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
    const { ergebnis } = await laufen(abweichung);
    assert.equal(ergebnis, false);
  });
}

test("Der Nachtlauf prüft Staging mit seinen Zugängen aus dem Ablauf und wird nicht absichtlich rot", () => {
  const kontext = { github: { ...EREIGNISSE.schedule, token: "github-token" }, secrets: { STAGING_STATUS_TOKEN: STATUS_TOKEN, RENDER_API_KEY: "render-schluessel" } };
  const pruefungen = laufendeSchritte(workflow("staging.yml").jobs.staging, kontext).filter(({ run }) => /^node tools\/deploy-weg\.mjs staging --commit "\$GITHUB_SHA"$/.test(run ?? ""));
  assert.equal(pruefungen.length, 1, "im Zeitplan läuft die Prüfung von Staging genau einmal, für den Commit des Laufs");
  const { githubToken, statusToken, renderSchluessel, absichtlichRot } = einstellungenLesen("staging", { GITHUB_REPOSITORY: "sundartha/hermes", ...umgebungVon(pruefungen[0], kontext) }, ausgabeAnlegen(() => undefined));
  assert.deepEqual({ githubToken, statusToken, renderSchluessel, absichtlichRot }, { githubToken: "github-token", statusToken: STATUS_TOKEN, renderSchluessel: "render-schluessel", absichtlichRot: false });
});
