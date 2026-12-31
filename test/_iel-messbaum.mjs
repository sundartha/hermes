import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { kindUmgebung } from "./gemeinsam/kind-umgebung.mjs";
import { skriptLauf } from "./gemeinsam/skript-lauf.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FETCH_ATTRAPPE = pathToFileURL(path.join(ROOT, "test", "_iel-fetch-attrappe.mjs")).href;

export const BASIS_ENV = Object.freeze(kindUmgebung({
  NODE_ENV: "test",
  TELNYX_API_KEY: "test-telnyx-schluessel",
  TELNYX_ACCOUNT_SID: "test-account-sid",
  TELNYX_API_BASE: "http://telnyx.test",
  ELEVENLABS_API_KEY: "test-el-schluessel",
  ELEVENLABS_AGENT_ID: "agent_b11_test",
  ELEVENLABS_API_BASE: "http://el.test",
}));

export function ielMessDateiNamen() {
  const scriptsInhalt = fs.readdirSync(path.join(ROOT, "scripts"));
  const treffer = scriptsInhalt.filter(
    (name) => name.startsWith("iel-mess") && fs.statSync(path.join(ROOT, "scripts", name)).isFile(),
  );
  return treffer.sort();
}

export function bauMessBaum(optionen = {}) {
  const { m1Zaehler } = optionen;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iel-b11-"));
  const scriptsDir = path.join(dir, "scripts");
  const tasksDir = path.join(scriptsDir, "iel-mess");
  fs.mkdirSync(scriptsDir);
  fs.mkdirSync(tasksDir);
  for (const datei of ielMessDateiNamen()) {
    fs.copyFileSync(path.join(ROOT, "scripts", datei), path.join(scriptsDir, datei));
  }
  fs.symlinkSync(path.join(ROOT, "src"), path.join(dir, "src"), "dir");
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "dir");
  const m1Pfad = path.join(ROOT, "scripts", "iel-mess", "iel-m1-zaehler.json");
  const m1Inhalt = m1Zaehler ?? JSON.parse(fs.readFileSync(m1Pfad, "utf8"));
  fs.writeFileSync(path.join(tasksDir, "iel-m1-zaehler.json"), JSON.stringify(m1Inhalt));
  fs.writeFileSync(path.join(tasksDir, "iel-nachdeploy-zaehler.json"), JSON.stringify({ ausgeloest: 0, anrufe: [] }));
  return dir;
}

export function faellePfadIn(dir) {
  return path.join(dir, "scripts", "iel-mess.cases.json");
}

function aendereKonfigurationIn(dir, aenderung) {
  const pfad = faellePfadIn(dir);
  const konfiguration = JSON.parse(fs.readFileSync(pfad, "utf8"));
  fs.writeFileSync(pfad, JSON.stringify(aenderung(konfiguration)));
}

export function setzeZusatzFall(dir, name, fall) {
  aendereKonfigurationIn(dir, (konfiguration) => ({
    ...konfiguration,
    faelle: { ...konfiguration.faelle, [name]: fall },
  }));
}

function messlauf(dir, args, { env }) {
  const skriptPfad = path.join(dir, "scripts", "iel-mess.mjs");
  return skriptLauf(`iel-mess.mjs ${args.join(" ")}`, [process.execPath, "--import", FETCH_ATTRAPPE, skriptPfad, ...args], { cwd: dir, env });
}

export function spawnDry(dir, args, zusatzEnv = {}) {
  return messlauf(dir, [...args, "--dry-run"], { env: { ...BASIS_ENV, ...zusatzEnv } });
}

export function trockenAufrufe(stdout) {
  const zeilen = stdout.split("\n");
  const zeile = zeilen.find((einzelne) => einzelne.includes("fetch-Aufrufe in diesem Lauf:"));
  const treffer = zeile?.match(/(\d+)\s*$/);
  return Number(treffer?.[1] ?? NaN);
}
