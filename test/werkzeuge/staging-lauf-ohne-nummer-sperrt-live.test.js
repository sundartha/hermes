import assert from "node:assert/strict";
import { test } from "node:test";

import { ausHandStart, letzterStagingLauf } from "../../tools/deploy-weg/herkunft.mjs";

const REPO = "sundartha/hermes";
const COMMIT = "a".repeat(40);
const JOB = "Staging abwarten und prüfen";
const GEBAUT = [{ name: JOB, conclusion: "success" }];
const GEBAUT_ROT = [{ name: JOB, conclusion: "failure" }];

function lauf(id, conclusion, zeit) {
  const eintrag = {
    conclusion,
    status: "completed",
    event: "push",
    created_at: zeit,
    head_branch: "master",
    head_sha: COMMIT,
    head_repository: { full_name: REPO },
    repository: { full_name: REPO },
  };
  return id === undefined ? eintrag : { ...eintrag, id };
}

function gegenstelle(laeufe, jobs) {
  return {
    repository: REPO,
    lesen: async (pfad) => {
      const treffer = /^\/actions\/runs\/(\d+)\/jobs/.exec(pfad);
      if (treffer === null) return { status: 200, daten: { workflow_runs: laeufe } };
      const liste = jobs[treffer[1]] ?? [{ name: JOB, conclusion: "success" }];
      return { status: 200, daten: { jobs: liste } };
    },
  };
}

async function sperren(laeufe, jobs = {}) {
  const gruende = await letzterStagingLauf({ github: gegenstelle(laeufe, jobs) });
  return gruende.map(({ schluessel }) => schluessel);
}

async function handStart(laeufe, jobs = {}) {
  const { gruende } = await ausHandStart({
    nutzlast: {
      inputs: { commit: COMMIT },
      ref: "refs/heads/master",
      repository: { full_name: REPO },
      sender: { login: "Antonio20045" },
    },
    einstellungen: { akteure: [], inActions: false, ref: null, repository: REPO },
    github: gegenstelle(laeufe, jobs),
  });
  return gruende.map(({ schluessel }) => schluessel);
}

test("Handstart: grüner Lauf ohne Nummer ist kein Staging-Beweis", async () => {
  assert.deepEqual(await handStart([lauf(undefined, "success", "2026-11-02T08:00:00Z")]), [
    "rot_hand_kein_staging",
  ]);
});

test("Handstart: Lauf mit Nummer 3 und gebautem Job bleibt frei", async () => {
  assert.deepEqual(await handStart([lauf(3, "success", "2026-11-02T08:00:00Z")], { 3: GEBAUT }), []);
});

test("letzter Lauf grün ohne Nummer und ohne anderen gebauten Lauf: kein Lauf", async () => {
  assert.deepEqual(await sperren([lauf(undefined, "success", "2026-11-02T08:00:00Z")]), [
    "rot_staging_kein_lauf",
  ]);
});

test("Lauf mit nicht ganzzahliger Nummer gilt nicht als gebaut", async () => {
  assert.deepEqual(await sperren([lauf("3", "success", "2026-11-02T08:00:00Z")]), ["rot_staging_kein_lauf"]);
});

test("grüner Lauf ohne Nummer über gebautem grünem Lauf: der mit Nummer zählt", async () => {
  const laeufe = [lauf(undefined, "success", "2026-11-02T08:00:00Z"), lauf(2, "success", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 2: GEBAUT }), []);
});

test("grüner Lauf ohne Nummer über gebautem rotem Lauf bleibt rot", async () => {
  const laeufe = [lauf(undefined, "success", "2026-11-02T08:00:00Z"), lauf(2, "failure", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 2: GEBAUT_ROT }), ["rot_staging_letzter_rot"]);
});
