import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PROBE_SKRIPT = fileURLToPath(new URL("../../scripts/probe-auth.sh", import.meta.url));
const COMMIT = "abcdef1234567890";
const HTTP_OK = 200;
const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const BEFUND_ZEILE = /^\S+ +([A-Z]+) +(\/\S*) +\S+ +\d{3} +\S+ +(.+)$/;

async function hermesAntwortetUeberallMit(t, status) {
  const server = createServer((req, res) => {
    const gesundheit = req.url === "/healthz";
    res.writeHead(gesundheit ? HTTP_OK : status, { "Content-Type": "application/json" });
    res.end(gesundheit ? JSON.stringify({ commit: COMMIT }) : "{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function befundeDerProbe(t, status) {
  const adresse = await hermesAntwortetUeberallMit(t, status);
  const ausgabe = await new Promise((fertig) => {
    execFile("bash", [PROBE_SKRIPT, adresse, COMMIT], (_abweichung, stdout) => fertig(stdout));
  });
  const treffer = ausgabe.split("\n").map((zeile) => BEFUND_ZEILE.exec(zeile)).filter(Boolean);
  return new Map(treffer.map(([, methode, pfad, befund]) => [`${methode} ${pfad}`, befund]));
}

for (const { status, lage, befund } of [
  { status: 200, lage: "die Übersicht liegt vor", befund: "OK" },
  { status: 503, lage: "die Preisliste lädt noch", befund: "OK" },
  { status: 401, lage: "die Adresse verlangt eine Anmeldung", befund: "ABWEICHUNG" },
  { status: 404, lage: "die Adresse fehlt", befund: "ABWEICHUNG" },
  { status: 500, lage: "Hermes ist abgestürzt", befund: "ABWEICHUNG" },
]) {
  test(`Antwortet die Übersicht zum Minutenverbrauch mit ${status} (${lage}), meldet die Auth-Probe ${befund}`, ZEITGRENZE, async (t) => {
    const befunde = await befundeDerProbe(t, status);
    assert.equal(befunde.get("GET /api/minutenverbrauch"), befund);
  });
}

test("Antwortet Hermes überall mit 503, lässt die Auth-Probe das nur bei der Übersicht zum Minutenverbrauch gelten", ZEITGRENZE, async (t) => {
  const befunde = await befundeDerProbe(t, 503);
  const inOrdnung = [...befunde].filter(([, befund]) => befund === "OK").map(([route]) => route);
  assert.deepEqual(inOrdnung, ["GET /healthz", "GET /api/minutenverbrauch"]);
});
