import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, env } from "node:process";

import { apiSenden } from "../../tools/github.mjs";
import { beurteile } from "./art-urteil.mjs";
import { alsText } from "./markdown.mjs";
import { fasseSkalierenZusammen } from "./skalieren-bericht.mjs";

const ISSUE = 10370;
const COMMIT_KURZ = 7;
const LAUF_ADRESSE = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

function leseErgebnis(ordner) {
  try {
    return JSON.parse(readFileSync(join(ordner, "ergebnis.json"), "utf8"));
  } catch (fehler) {
    console.error(`Kein Ergebnis lesbar: ${fehler.message}`);
    return undefined;
  }
}

function bericht(abgelegt) {
  const { ergebnis, gruende } = beurteile(env.AUSGANG, abgelegt);
  if (ergebnis === undefined) return [`Abgebrochen: ${gruende.map(alsText).join("; ")}`];
  return [...(ergebnis.gueltig === false ? [`Ergebnis ungültig: ${ergebnis.grund}`] : []), fasseSkalierenZusammen(abgelegt)];
}

const [, , ergebnisOrdner] = argv;
const kopf = `## Lasttest \`skalieren\`\n\n[Lauf ${env.GITHUB_RUN_ID}](${LAUF_ADRESSE}), Commit ${env.GITHUB_SHA.slice(0, COMMIT_KURZ)}`;
const body = [kopf, ...bericht(leseErgebnis(ergebnisOrdner))].join("\n\n");
await apiSenden(`/issues/${ISSUE}/comments`, "POST", { body });
console.log(`Das Ergebnis steht als Kommentar an #${ISSUE}`);
