import { env } from "node:process";

import { api } from "../../tools/github.mjs";
import { fuehreBefehlAus } from "./befehl.mjs";

export const REPO = env.GITHUB_REPOSITORY ?? "sundartha/hermes";
const MS_JE_SEKUNDE = 1000;

export function eigeneNeuesteZuerst(artefakte) {
  return artefakte
    .filter(({ expired, workflow_run: lauf }) => !expired && lauf.head_repository_id === lauf.repository_id)
    .sort((links, rechts) => Date.parse(rechts.created_at) - Date.parse(links.created_at));
}

export async function ladeArtefakt(laufId, { name, ordner, signal }) {
  await fuehreBefehlAus("gh", ["run", "download", String(laufId), "--repo", REPO, "--name", name, "--dir", ordner], { signal });
}

export async function fruehereLaeufe(name) {
  const { artifacts } = await api(`/actions/artifacts?name=${name}&per_page=100`);
  const laeufe = eigeneNeuesteZuerst(artifacts).map(({ workflow_run: lauf }) => String(lauf.id));
  return new Set(laeufe.filter((laufId) => laufId !== env.GITHUB_RUN_ID));
}

export async function ladeHerunter(laufId, { name, ordner, signal }) {
  try {
    await ladeArtefakt(laufId, { name, ordner, signal });
  } catch (fehler) {
    throw new Error(`Lauf ${laufId} nicht ladbar: ${fehler.message}`, { cause: fehler });
  }
}

export async function innerhalbDerFrist(fristMs, arbeite) {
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
