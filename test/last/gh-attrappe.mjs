import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { starteElternwaechterPerPpid } from "../gemeinsam/elternwaechter.mjs";

const { GH_TOKEN, GITHUB_TOKEN, TEST_ARTEFAKTE_DATEI, TEST_LAUF_TOKEN } = process.env;

function scheitere(meldung) {
  console.error(meldung);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { repo: { type: "string", short: "R" }, name: { type: "string", short: "n" }, dir: { type: "string", short: "D", default: "." } },
});
const [befehl, unterbefehl, laufId] = positionals;
if (`${befehl} ${unterbefehl}` !== "run download") scheitere(`unknown command: ${positionals.join(" ")}`);
if ((GH_TOKEN || GITHUB_TOKEN) !== TEST_LAUF_TOKEN) scheitere("HTTP 401: Bad credentials");
if (values.repo !== "sundartha/hermes") scheitere("HTTP 404: Not Found");

const alle = JSON.parse(readFileSync(TEST_ARTEFAKTE_DATEI, "utf8"));
const treffer = alle.find(({ artefakt }) => String(artefakt.workflow_run.id) === laufId && artefakt.name === values.name && !artefakt.expired);
if (!treffer) scheitere("no valid artifacts found to download");
if (treffer.download === "scheitert") scheitere(`error downloading ${values.name}: HTTP 502`);
if (treffer.download === "hängt") {
  starteElternwaechterPerPpid(process.ppid);
  createServer().listen(0, "127.0.0.1");
} else {
  mkdirSync(values.dir, { recursive: true });
  for (const [datei, inhalt] of Object.entries(treffer.dateien)) writeFileSync(join(values.dir, datei), inhalt, { flag: "wx" });
}
