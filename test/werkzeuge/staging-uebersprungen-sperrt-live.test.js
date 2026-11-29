import assert from "node:assert/strict";
import { test } from "node:test";

import { ausHandStart, letzterStagingLauf } from "../../tools/deploy-weg/herkunft.mjs";

const REPO = "sundartha/hermes";
const COMMIT = "a".repeat(40);
const JOB = "Staging abwarten und prüfen";

function lauf(id, conclusion, zeit) {
  return {
    id,
    conclusion,
    status: "completed",
    event: "push",
    created_at: zeit,
    head_branch: "master",
    head_sha: COMMIT,
    head_repository: { full_name: REPO },
    repository: { full_name: REPO },
  };
}

function gegenstelle(laeufe, jobs) {
  return {
    repository: REPO,
    lesen: async (pfad) => {
      const treffer = /^\/actions\/runs\/(\d+)\/jobs/.exec(pfad);
      if (treffer === null) return { status: 200, daten: { workflow_runs: laeufe } };
      const liste = jobs[treffer[1]];
      if (liste === undefined) return { status: 500, daten: {} };
      return { status: 200, daten: { jobs: liste } };
    },
  };
}

const GEBAUT = [{ name: JOB, conclusion: "success" }];
const UEBERSPRUNGEN = [{ name: JOB, conclusion: "skipped" }];
const GEBAUT_ROT = [{ name: JOB, conclusion: "failure" }];

async function sperren(laeufe, jobs) {
  const gruende = await letzterStagingLauf({ github: gegenstelle(laeufe, jobs) });
  return gruende.map(({ schluessel }) => schluessel);
}

async function handStart(laeufe, jobs) {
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

test("übersprungener jüngster Lauf über gebautem grünem Lauf sperrt nicht", async () => {
  const laeufe = [lauf(3, "success", "2026-11-02T08:00:00Z"), lauf(2, "success", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 3: UEBERSPRUNGEN, 2: GEBAUT }), []);
});

test("übersprungener jüngster Lauf versteckt keinen gebauten roten Lauf davor", async () => {
  const laeufe = [lauf(3, "success", "2026-11-02T08:00:00Z"), lauf(2, "failure", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 3: UEBERSPRUNGEN, 2: GEBAUT_ROT }), ["rot_staging_letzter_rot"]);
});

test("gebauter roter jüngster Lauf sperrt weiter, auch über übersprungenem grünem", async () => {
  const laeufe = [lauf(3, "failure", "2026-11-02T08:00:00Z"), lauf(2, "success", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 3: GEBAUT_ROT, 2: UEBERSPRUNGEN }), ["rot_staging_letzter_rot"]);
});

test("roter Lauf zählt auch dann, wenn sein Staging-Job nicht lief", async () => {
  const laeufe = [lauf(3, "failure", "2026-11-02T08:00:00Z"), lauf(2, "success", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 3: UEBERSPRUNGEN, 2: GEBAUT }), ["rot_staging_letzter_rot"]);
});

test("nur übersprungene Läufe sind kein Staging-Beweis", async () => {
  const laeufe = [lauf(3, "success", "2026-11-02T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, { 3: UEBERSPRUNGEN }), ["rot_staging_kein_lauf"]);
});

test("Lauf mit nicht lesbaren Jobs gilt nicht als gebaut", async () => {
  const laeufe = [lauf(3, "success", "2026-11-02T08:00:00Z")];
  assert.deepEqual(await sperren(laeufe, {}), ["rot_staging_kein_lauf"]);
});

test("Handstart für übersprungenen Commit bleibt gesperrt", async () => {
  const laeufe = [lauf(3, "success", "2026-11-02T08:00:00Z")];
  assert.deepEqual(await handStart(laeufe, { 3: UEBERSPRUNGEN }), ["rot_hand_kein_staging"]);
});

test("Handstart bei nicht lesbaren Jobs bleibt gesperrt", async () => {
  const laeufe = [lauf(3, "success", "2026-11-02T08:00:00Z")];
  assert.deepEqual(await handStart(laeufe, {}), ["rot_hand_kein_staging"]);
});

test("Handstart für gebauten Commit ist frei, auch wenn ein anderer Lauf übersprungen wurde", async () => {
  const laeufe = [lauf(4, "success", "2026-11-02T08:00:00Z"), lauf(3, "success", "2026-11-01T08:00:00Z")];
  assert.deepEqual(await handStart(laeufe, { 4: UEBERSPRUNGEN, 3: GEBAUT }), []);
});
