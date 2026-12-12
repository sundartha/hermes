import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WERKZEUG = fileURLToPath(new URL("../../tools/mutation-laeufe.mjs", import.meta.url));
const OHNE_PROGRAMME = { PATH: "" };
const LAUFZEIT_HEUTE = "22.1.0\n";
const NEUE_LTS_LANGE_FAELLIG = [{ version: "v24.1.0", lts: "Krypton", date: "2026-01-01" }];
const HEUTE = "2026-12-12";
const SCHLUESSEL_PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });

async function zaehlendeApi(t) {
  const aufrufe = [];
  const server = createServer((anfrage, antwort) => {
    aufrufe.push(`${anfrage.method} ${anfrage.url}`);
    antwort.writeHead(404, { "content-type": "application/json" });
    antwort.end("{}");
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => server.close());
  return { aufrufe, adresse: `http://127.0.0.1:${server.address().port}` };
}

function arbeitsordner(t) {
  const ordner = mkdtempSync(join(tmpdir(), "alte-update-befehle-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  writeFileSync(join(ordner, ".nvmrc"), LAUFZEIT_HEUTE);
  writeFileSync(join(ordner, "node-liste.json"), JSON.stringify(NEUE_LTS_LANGE_FAELLIG));
  return ordner;
}

function lauf(ordner, argumente, eingabe = "") {
  const kind = spawn(process.execPath, [WERKZEUG, ...argumente], { cwd: ordner, env: OHNE_PROGRAMME, stdio: ["pipe", "pipe", "pipe"] });
  let ausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil));
  kind.stderr.on("data", (teil) => (ausgabe += teil));
  kind.stdin.end(eingabe);
  return new Promise((fertig) => kind.on("exit", (code) => fertig({ code, ausgabe })));
}

async function tutNichts(t, { befehl, argumente, eingabe = "" }) {
  const api = await zaehlendeApi(t);
  const ordner = arbeitsordner(t);
  const ergebnis = await lauf(ordner, [befehl, ...argumente(api.adresse)], eingabe);
  assert.equal(ergebnis.code, 0, `erwartet: ${befehl} endet mit Exit 0, die Datei ist nur noch Bibliothek; bekommen ${ergebnis.code}: ${ergebnis.ausgabe}`);
  assert.equal(ergebnis.ausgabe, "", `erwartet: ${befehl} gibt nichts aus; bekommen: ${ergebnis.ausgabe}`);
  assert.deepEqual(api.aufrufe, [], `erwartet: ${befehl} ruft keine Adresse auf; bekommen: ${api.aufrufe.join(", ")}`);
}

test("node-erkennung mit fälliger Node-Hauptversion tut nichts: Exit 0, keine Ausgabe, kein Aufruf", async (t) => {
  await tutNichts(t, { befehl: "node-erkennung", argumente: () => ["--liste", "node-liste.json", "--heute", HEUTE] });
});

test("node-vorprobe-melden mit Lauf-Adresse tut nichts: Exit 0, keine Ausgabe, kein Aufruf", async (t) => {
  await tutNichts(t, { befehl: "node-vorprobe-melden", argumente: (adresse) => ["--lauf", `${adresse}/lauf`] });
});

test("paket-pr mit App-Schlüssel und Paket-Zweig tut nichts: Exit 0, keine Ausgabe, kein Aufruf", async (t) => {
  const argumente = (adresse) => ["--api", adresse, "--app-id", "1", "--repo", "beispiel/hermes", "--branch", "paket/1-h1"];
  await tutNichts(t, { befehl: "paket-pr", argumente, eingabe: SCHLUESSEL_PEM });
});
