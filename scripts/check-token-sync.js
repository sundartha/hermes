#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { befundeMeldenUndScheitern } from "./lib/befunde.mjs";
import { EXIT_ROT, alsHauptprogramm } from "./lib/pruefskript.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MCP_MOCKUP_DIR = "design-system/mcp";
const WIDGET_DIR = "src/ui/widgets";
const HTML_EXT = ".html";
const GERUEST_NAME = "geruest.html";
const AUSSEHEN_NAME = "aussehen.css";
const DSCARD_MARKER = "@dsCard";
const IMPORT_AT_RULE = "@import";
const LOG_PREFIX = "[check-token-sync]";

function fileMissingProblem(rel) {
  return `Datei fehlt (fail-closed): ${rel}`;
}

function readTextOrProblem(rootDir, rel, problems) {
  try {
    return readFileSync(join(rootDir, rel), "utf8");
  } catch {
    problems.push(fileMissingProblem(rel));
    return null;
  }
}

function listHtmlRels(rootDir, relDir, problems) {
  const absDir = join(rootDir, relDir);
  if (!existsSync(absDir)) {
    problems.push(`Verzeichnis fehlt (fail-closed): ${relDir}`);
    return [];
  }
  return readdirSync(absDir)
    .filter((name) => name.endsWith(HTML_EXT))
    .map((name) => `${relDir}/${name}`);
}

function listOrdnerRels(rootDir, relDir, name) {
  const absDir = join(rootDir, relDir);
  if (!existsSync(absDir)) return [];
  return readdirSync(absDir, { withFileTypes: true })
    .filter((eintrag) => eintrag.isDirectory() && existsSync(join(absDir, eintrag.name, name)))
    .map((eintrag) => `${relDir}/${eintrag.name}/${name}`);
}

function assertNoImport(rootDir, rel, problems) {
  const content = readTextOrProblem(rootDir, rel, problems);
  if (content === null) return;
  if (content.includes(IMPORT_AT_RULE)) {
    problems.push(`${rel} enthaelt ${IMPORT_AT_RULE} (Iframe-Sandbox-Verbot)`);
  }
}

function assertDsCardLine1(rootDir, rel, problems) {
  const content = readTextOrProblem(rootDir, rel, problems);
  if (content === null) return;
  const firstLine = content.split("\n", 1)[0];
  if (!firstLine.includes(DSCARD_MARKER)) {
    problems.push(`${rel} hat ${DSCARD_MARKER} nicht in Zeile 1`);
  }
}

export function checkTokens({ rootDir = REPO_ROOT } = {}) {
  const problems = [];

  const mockupRels = listHtmlRels(rootDir, MCP_MOCKUP_DIR, problems);
  const widgetRels = listHtmlRels(rootDir, WIDGET_DIR, problems);

  const geruestRels = listOrdnerRels(rootDir, WIDGET_DIR, GERUEST_NAME);
  const aussehenRels = listOrdnerRels(rootDir, WIDGET_DIR, AUSSEHEN_NAME);

  for (const rel of [...widgetRels, ...geruestRels, ...aussehenRels]) assertNoImport(rootDir, rel, problems);

  for (const rel of geruestRels) assertDsCardLine1(rootDir, rel, problems);

  for (const rel of mockupRels) assertDsCardLine1(rootDir, rel, problems);

  return { ok: problems.length === 0, problems };
}

function runCli() {
  const { ok, problems } = checkTokens({});
  if (ok) {
    console.log(`${LOG_PREFIX} OK - Widgets und Entwuerfe in Ordnung.`);
    return 0;
  }
  befundeMeldenUndScheitern(problems.map((befund) => `${LOG_PREFIX} ${befund}`));
  return EXIT_ROT;
}

alsHauptprogramm(import.meta.url, LOG_PREFIX, runCli);
