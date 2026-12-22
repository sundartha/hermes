#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { env } from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "../src/config.ts";
import { elevenLabsSchluessel, SCHLUESSELBUND_HINWEIS } from "./lib/schluesselbund.mjs";

const WURZEL = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ARBEITSORDNER = join(WURZEL, "elevenlabs");
const ZUORDNUNG = join(ARBEITSORDNER, "agents.json");
const CLI_PAKET = "@elevenlabs/cli/package.json";
const CLI_START = join("bin", "cli.js");
const EXIT_FEHLER = 1;
const LOG_PREFIX = "[push-elevenlabs]";
const KIND_UMGEBUNG = ["PATH", "HOME", "TMPDIR", "LANG", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"];

function kindUmgebung(schluessel) {
  const aus = Object.fromEntries(KIND_UMGEBUNG.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]));
  return { ...aus, ELEVENLABS_API_KEY: schluessel };
}

function scheitere(text) {
  console.error(`${LOG_PREFIX} ${text}`);
  process.exit(EXIT_FEHLER);
}

const { apiBase } = config.voice.elevenLabsPlayTts;
const apiKey = elevenLabsSchluessel(config.voice.elevenLabsPlayTts.apiKey);
if (!apiKey) scheitere(`ELEVENLABS_API_KEY fehlt. ${SCHLUESSELBUND_HINWEIS}`);

const { agentId } = config.voice.elevenLabsOutbound;
const { agents } = JSON.parse(readFileSync(ZUORDNUNG, "utf8"));
const bekannt = agents.map((eintrag) => eintrag.id);
if (!bekannt.includes(agentId)) scheitere("ELEVENLABS_AGENT_ID ist leer oder steht nicht in elevenlabs/agents.json.");

const cliStart = join(dirname(createRequire(import.meta.url).resolve(CLI_PAKET)), CLI_START);
const kopie = mkdtempSync(join(tmpdir(), "elevenlabs-push-"));
let lauf;
try {
  cpSync(ZUORDNUNG, join(kopie, "agents.json"));
  cpSync(join(ARBEITSORDNER, "agent_configs"), join(kopie, "agent_configs"), { recursive: true });
  lauf = spawnSync(process.execPath, [cliStart, "agents", "push", "--agent", agentId, "--base-url", apiBase], {
    cwd: kopie,
    env: kindUmgebung(apiKey),
    stdio: "inherit",
  });
} finally {
  rmSync(kopie, { recursive: true, force: true });
}
if (lauf.error) scheitere(`ElevenLabs-CLI nicht gestartet: ${lauf.error.message}`);
process.exit(lauf.status ?? EXIT_FEHLER);
