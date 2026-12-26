const HERMES_REPO = 1001;
const FORK_REPO = 2002;
const TAG_MS = 86_400_000;
const HEUTE = new Date("2026-12-20T03:00:00.000Z");
const LAEUFT_NOCH_LANGE = "2099-01-01T00:00:00Z";

export const vorTagen = (tage) => new Date(HEUTE.getTime() - tage * TAG_MS).toISOString();

export function artefakt({ lauf, alterTage = 1, erstellt = vorTagen(alterTage), name = "bestand-S1", zweig = "master", ausFork = false, abgelaufen = false }) {
  return {
    id: lauf * 10,
    name,
    size_in_bytes: 1,
    expired: abgelaufen,
    created_at: erstellt,
    updated_at: erstellt,
    expires_at: abgelaufen ? erstellt : LAEUFT_NOCH_LANGE,
    workflow_run: { id: lauf, repository_id: HERMES_REPO, head_repository_id: ausFork ? FORK_REPO : HERMES_REPO, head_branch: zweig, head_sha: "0".repeat(40) },
  };
}
