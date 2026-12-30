import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { saubereUmgebung } from "./abdeckung-im-plan.mjs";
import { mitProbe } from "./mutation-probe.mjs";

const WURZEL = resolve(import.meta.dirname, "../..");

export function spionQuelle(protokoll, wurzel) {
  return `import { appendFileSync } from "node:fs";
import { registerHooks } from "node:module";
const WURZEL = ${JSON.stringify(pathToFileURL(`${wurzel}/`).href)};
registerHooks({
  load(url, kontext, weiter) {
    const { href, pathname } = new URL(url);
    if (pathname.endsWith(".ts")) appendFileSync(${JSON.stringify(protokoll)}, href.replace(WURZEL, "") + "\\n");
    return weiter(url, kontext);
  },
});
`;
}

export function vonNodeUmgewandelt(protokoll) {
  return existsSync(protokoll) ? readFileSync(protokoll, "utf8").split("\n").filter(Boolean).sort() : [];
}

function vorabProbe(probe) {
  const { arbeit, repo } = probe;
  const spion = join(arbeit, "spion.mjs");
  const protokoll = join(arbeit, "von-node-umgewandelt.txt");
  cpSync(join(WURZEL, "tools"), join(repo, "tools"), { recursive: true });
  writeFileSync(spion, spionQuelle(protokoll, repo));
  const ohneVorladen = `--import=${pathToFileURL(spion).href}`;
  const mitVorladen = `${ohneVorladen} --import=${join(repo, "tools/vorab-laden.mjs")}`;

  async function starte(skript, nodeOptionen, umgebung = {}) {
    rmSync(protokoll, { force: true });
    const lauf = await skriptLauf(skript, [process.execPath, skript], { cwd: repo, env: saubereUmgebung({ ...umgebung, NODE_OPTIONS: nodeOptionen }) });
    if (lauf.status !== 0) throw new Error(`${skript} endet mit ${lauf.status}, Ausgabe:\n${lauf.ausgabe}`);
    return { ergebnis: JSON.parse(lauf.stdout), vonNode: vonNodeUmgewandelt(protokoll) };
  }

  async function vorabUmwandeln() {
    const lauf = await skriptLauf("tools/vorab-bauen.mjs", [process.execPath, "tools/vorab-bauen.mjs"], { cwd: repo, env: saubereUmgebung({ NODE_OPTIONS: "" }) });
    if (lauf.status !== 0) throw new Error(`Der Vorab-Schritt endet mit ${lauf.status}, Ausgabe:\n${lauf.ausgabe}`);
    return lauf.ausgabe;
  }

  return {
    ...probe,
    protokoll,
    ohneVorladen,
    mitVorladen,
    vorabUmwandeln,
    starteOhneVorladen: (skript, umgebung) => starte(skript, ohneVorladen, umgebung),
    starteMitVorladen: (skript, umgebung) => starte(skript, mitVorladen, umgebung),
  };
}

export function mitVorabProbe({ vorher, nachher = {} }, ablauf) {
  return mitProbe({ vorher, nachher }, (probe) => ablauf(vorabProbe(probe)));
}
