import { readFileSync } from "node:fs";
import { env } from "node:process";

const LAGE = JSON.parse(readFileSync(env.TESTSCHUTZ_LAGE, "utf8"));
const REPO_PFAD = /^\/repos\/[^/]+\/[^/]+/;
const NICHT_GEFUNDEN = 404;

function antwort(pfad) {
  if (pfad === `/pulls/${LAGE.pr}`) return { number: LAGE.pr, body: LAGE.prText };
  if (pfad === `/issues/${LAGE.pr}/events`) return LAGE.ereignisse;
  const rechte = /^\/collaborators\/(.+)\/permission$/.exec(pfad);
  if (rechte !== null) return { permission: LAGE.rechte[decodeURIComponent(rechte[1])] ?? "none" };
  const kommentare = /^\/issues\/(\d+)\/comments$/.exec(pfad);
  if (kommentare !== null) return LAGE.kommentare[kommentare[1]] ?? [];
  const issue = /^\/issues\/(\d+)$/.exec(pfad);
  if (issue !== null) return LAGE.issues[issue[1]];
  return undefined;
}

globalThis.fetch = async (adresse) => {
  const pfad = new URL(String(adresse)).pathname.replace(REPO_PFAD, "");
  const daten = antwort(pfad);
  if (daten === undefined) return new Response("{}", { status: NICHT_GEFUNDEN });
  return new Response(JSON.stringify(daten), { status: 200, headers: { "content-type": "application/json" } });
};
