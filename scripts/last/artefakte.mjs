import { env } from "node:process";

import { fuehreBefehlAus } from "./befehl.mjs";

export const REPO = env.GITHUB_REPOSITORY ?? "sundartha/hermes";

export function eigeneNeuesteZuerst(artefakte) {
  return artefakte
    .filter(({ expired, workflow_run: lauf }) => !expired && lauf.head_repository_id === lauf.repository_id)
    .sort((links, rechts) => Date.parse(rechts.created_at) - Date.parse(links.created_at));
}

export async function ladeArtefakt(laufId, { name, ordner, signal }) {
  await fuehreBefehlAus("gh", ["run", "download", String(laufId), "--repo", REPO, "--name", name, "--dir", ordner], { signal });
}
