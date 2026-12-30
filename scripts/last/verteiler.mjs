import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { renderKonto } from "../../tools/deploy-weg/netz.mjs";
import { beendeMitErgebnis } from "./ergebnis-datei.mjs";
import { datenbankId } from "./ressourcen-render.mjs";
import { leseZugaenge, ZUGAENGE } from "./vorab.mjs";
import { leseRenderZugang, leseWertAmDienst, renderNichtLesbar } from "./wechsel.mjs";
import { abbruch } from "./ziel.mjs";

const EXIT_GRUEN = 0;
const HTTP_OK = 200;
const EINGESCHALTET = "pgbouncer";
const ABHILFE = "Einschalten nach docs/RUNBOOK-LAB-LIVE.md, Abschnitt „Verbindungsverteiler einschalten“.";

export function fehlenderVerteiler({ connectionPool, verteiler, datenbank }) {
  const id = datenbankId(datenbank);
  if (id === undefined) return "DATABASE_URL am Dienst hermes-staging nennt keine Datenbank bei Render";
  if (connectionPool !== EINGESCHALTET) return `An der Staging-Datenbank ist connectionPool nicht ${EINGESCHALTET}`;
  if (!verteiler) return "DATABASE_POOLER_URL fehlt am Dienst hermes-staging oder ist leer";
  if (datenbankId(verteiler) !== id) return "DATABASE_POOLER_URL am Dienst hermes-staging nennt nicht dieselbe Datenbank wie DATABASE_URL";
  return undefined;
}

async function leseConnectionPool(zugang, id) {
  const { status, daten } = await renderKonto(zugang).datenbank(id);
  if (status !== HTTP_OK || daten === null) renderNichtLesbar(status, "die Staging-Datenbank");
  return daten.connectionPool;
}

async function main() {
  const { renderSchluessel } = leseZugaenge(env, { renderSchluessel: ZUGAENGE.renderSchluessel });
  const zugang = leseRenderZugang(env, renderSchluessel);
  const [datenbank, verteiler] = await Promise.all(["DATABASE_URL", "DATABASE_POOLER_URL"].map((name) => leseWertAmDienst(zugang, name)));
  const id = datenbankId(datenbank);
  const connectionPool = id === undefined ? undefined : await leseConnectionPool(zugang, id);
  const grund = fehlenderVerteiler({ connectionPool, verteiler, datenbank });
  if (grund !== undefined) abbruch("verteiler_fehlt", `${grund}. ${ABHILFE}`);
  console.log("Der Verbindungsverteiler von Staging ist eingeschaltet");
  return EXIT_GRUEN;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await beendeMitErgebnis(main);
