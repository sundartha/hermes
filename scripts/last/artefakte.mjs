import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "node:process";

import { api } from "../../tools/github.mjs";
import { fuehreBefehlAus } from "./befehl.mjs";

export const REPO = env.GITHUB_REPOSITORY ?? "sundartha/hermes";
const MS_JE_SEKUNDE = 1000;

export const vergleichDerCommits = (vorher, nachher) => `[Vergleich der Commits](${env.GITHUB_SERVER_URL}/${REPO}/compare/${vorher}...${nachher})`;

export function eigeneNeuesteZuerst(artefakte) {
  return artefakte
    .filter(({ expired, workflow_run: lauf }) => !expired && lauf.head_repository_id === lauf.repository_id)
    .sort((links, rechts) => Date.parse(rechts.created_at) - Date.parse(links.created_at));
}

export async function ladeArtefakt(laufId, { name, ordner, signal }) {
  await fuehreBefehlAus("gh", ["run", "download", String(laufId), "--repo", REPO, "--name", name, "--dir", ordner], { signal });
}

async function fruehereLaeufe(name, zweig) {
  const { artifacts } = await api(`/actions/artifacts?name=${name}&per_page=100`);
  const laeufe = eigeneNeuesteZuerst(artifacts).map(({ workflow_run: lauf }) => lauf);
  const gesucht = laeufe.filter(({ head_branch: vonZweig }) => zweig === undefined || vonZweig === zweig).map(({ id }) => String(id));
  return [...new Set(gesucht)].filter((laufId) => laufId !== env.GITHUB_RUN_ID);
}

async function ladeHerunter(laufId, { name, ordner, signal }) {
  try {
    await ladeArtefakt(laufId, { name, ordner, signal });
  } catch (fehler) {
    throw new Error(`Lauf ${laufId} nicht ladbar: ${fehler.message}`, { cause: fehler });
  }
}

async function innerhalbDerFrist(fristMs, arbeite) {
  const abbruch = new AbortController();
  const frist = Promise.withResolvers();
  const uhr = setTimeout(() => {
    frist.reject(new Error(`Die Frist von ${fristMs / MS_JE_SEKUNDE} Sekunden ist abgelaufen`));
    abbruch.abort();
  }, fristMs);
  try {
    return await Promise.race([arbeite(abbruch.signal), frist.promise]);
  } finally {
    clearTimeout(uhr);
  }
}

export async function ladeFruehereErgebnisse(name, { zweig, hoechstensGeladen, hoechstensGezaehlt, fristMs, leseWennGezaehlt }) {
  const ordner = mkdtempSync(join(tmpdir(), "hermes-fruehere-laeufe-"));
  try {
    return await innerhalbDerFrist(fristMs, async (signal) => {
      const neuesteZuerst = [];
      for (const laufId of (await fruehereLaeufe(name, zweig)).slice(0, hoechstensGeladen)) {
        if (neuesteZuerst.length === hoechstensGezaehlt) break;
        const ziel = join(ordner, laufId);
        await ladeHerunter(laufId, { name, ordner: ziel, signal });
        const ergebnis = leseWennGezaehlt(ziel);
        if (ergebnis === undefined) console.log(`Lauf ${laufId} zählt nicht: kein gültiges, vergleichbares Ergebnis.`);
        else neuesteZuerst.push(ergebnis);
      }
      return neuesteZuerst;
    });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}
