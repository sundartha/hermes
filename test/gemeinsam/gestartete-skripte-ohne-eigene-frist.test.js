import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { brichOffeneStellenAb, wartestand } from "./instanz-ausgabe.js";
import { skriptLauf } from "./skript-lauf.js";
import { HAENGT_ZEILE, startAnhalten } from "./start-anhalten.js";
import { ersteStdioAntwort } from "./stdio-antwort.js";

const ZEITGRENZE = { timeout: 120_000 };
const EXIT_DES_SKRIPTS = 3;

function neuerOrdner(t) {
  const ordner = mkdtempSync(join(tmpdir(), "skript-ohne-frist-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  return ordner;
}

test("Lässt sich ein Skript nicht starten, ist der Test sofort rot und nennt den Befehl", ZEITGRENZE, async () => {
  await assert.rejects(skriptLauf("Probe", ["/gibt-es-nicht/befehl"]), /\/gibt-es-nicht\/befehl/);
});

test("Stirbt ein Skript an einem Signal, ist der Test rot und nennt Skript, Signal und bisherige Ausgabe", ZEITGRENZE, async () => {
  const lauf = skriptLauf("Probe", ["bash", "-c", "echo noch da; kill -ABRT $$"]);
  await assert.rejects(lauf, /Probe endete durch SIGABRT[^]*noch da/);
});

const LANGE_EINGABE = "ä".repeat(500_000);
const LIEST_BIS_ZUM_ENDE = `
let gelesen = "";
process.stdin.setEncoding("utf8").on("data", (teil) => (gelesen += teil)).on("end", () => process.stdout.write(gelesen));
`;

test("Bekommt ein Skript eine Eingabe, liest es sie vollständig und danach ihr Ende", ZEITGRENZE, async () => {
  const lauf = await skriptLauf("Probe", [process.execPath, "-e", LIEST_BIS_ZUM_ENDE], { input: LANGE_EINGABE });
  assert.equal(lauf.status, 0, lauf.stderr);
  assert.ok(lauf.stdout === LANGE_EINGABE, `gelesen: ${lauf.stdout.length} von ${LANGE_EINGABE.length} Zeichen`);
});

test("Bekommt ein Skript keine Eingabe, liest es sofort das Ende", ZEITGRENZE, async () => {
  const lauf = await skriptLauf("Probe", [process.execPath, "-e", LIEST_BIS_ZUM_ENDE]);
  assert.deepEqual({ status: lauf.status, ausgabe: lauf.ausgabe }, { status: 0, ausgabe: "" });
});

test("Endet ein Skript, ohne seine Eingabe zu lesen, bekommt der Test trotzdem Status und Ausgabe", ZEITGRENZE, async () => {
  const lauf = await skriptLauf("Probe", ["bash", "-c", `echo fertig; exit ${EXIT_DES_SKRIPTS}`], { input: LANGE_EINGABE });
  assert.deepEqual({ status: lauf.status, ausgabe: lauf.ausgabe }, { status: EXIT_DES_SKRIPTS, ausgabe: "fertig\n" });
});

const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

function laeuft(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (fehler) {
    if (fehler.code === "ESRCH") return false;
    throw fehler;
  }
}

test("Hält ein Hintergrundprozess die Ausgabe eines beendeten Skripts offen, endet das Warten trotzdem an der Zeitgrenze", ZEITGRENZE, async (t) => {
  const pids = join(neuerOrdner(t), "pids");
  const lauf = skriptLauf("Probe", ["bash", "-c", `sleep 600 & echo "$$ $!" > '${pids}.neu'; mv '${pids}.neu' '${pids}'`]);
  const ergebnis = assert.rejects(lauf, /Zeitgrenze gerissen/);
  while (!existsSync(pids)) await naechsteRunde();
  const [skript, hintergrund] = readFileSync(pids, "utf8").trim().split(" ").map(Number);
  t.after(() => process.kill(hintergrund));
  while (laeuft(skript)) await naechsteRunde();

  brichOffeneStellenAb(new Error("Zeitgrenze gerissen"));

  await ergebnis;
});

const STDIO_ANFRAGE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "probe", version: "0.0.0" } },
};

test("Endet der MCP-Server über stdio, bevor er antwortet, ist der Test sofort rot und zeigt dessen Fehlerausgabe", ZEITGRENZE, async () => {
  const absturz = encodeURIComponent('console.error("Testabsturz beim Start"); process.exit(7);');
  const antwort = ersteStdioAntwort(STDIO_ANFRAGE, { NODE_OPTIONS: `--import=data:text/javascript,${absturz}` });
  await assert.rejects(antwort, /endete vor der Antwort \(code 7\)[^]*Testabsturz beim Start/);
});

test("Antwortet der MCP-Server über stdio nie, nennt die Zeitgrenze die Anfrage und seine bisherige Fehlerausgabe, und der Prozess ist beendet", ZEITGRENZE, async (t) => {
  const halt = await startAnhalten();
  t.after(() => halt.schliessen());
  const ergebnis = assert.rejects(ersteStdioAntwort(STDIO_ANFRAGE, halt.umgebung), /Zeitgrenze gerissen/);
  await halt.angehalten;
  while (!wartestand().includes(HAENGT_ZEILE)) await naechsteRunde();
  assert.match(wartestand(), /wartet auf: Antwort des MCP-Servers über stdio auf „initialize“/);

  brichOffeneStellenAb(new Error("Zeitgrenze gerissen"));

  await ergebnis;
  await halt.prozessBeendet();
});
