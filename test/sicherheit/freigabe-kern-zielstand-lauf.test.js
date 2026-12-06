import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { TELNYX_GAP10_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LETZTER_MASTER_STAND_MIT_ZWEIG_SCHRANKE = "d496d166c57b089bfb35e783fa5dcc3386a800e1";
const FREIGABE = "tools/freigabe.mjs";
const GITHUB = "tools/github.mjs";
const PR = 7351;
const EXIT_ROT = 1;
const GRUPPEN_KOPF = "c".repeat(40);
const ANTONIO_PFLICHT = /tools\/github\.mjs[^\n]*Antonio20045|Antonio20045[^\n]*tools\/github\.mjs/;
const ATTRAPPE = `
const pull = { number: ${PR}, head: { sha: process.env.ATTRAPPE_KOPF, ref: "paket/7351-freigabe" }, base: { ref: "master" }, title: "Freigabe", user: { login: "sundartha-agent[bot]" }, labels: [] };
const reviews = [{ user: { login: "sundartha-pruefer[bot]" }, state: "APPROVED", commit_id: process.env.ATTRAPPE_KOPF, body: "PASS" }];
function antwort(url) {
  const { pathname } = new URL(url);
  if (pathname.endsWith("/pulls/${PR}")) return pull;
  if (pathname.endsWith("/pulls/${PR}/reviews")) return reviews;
  return [];
}
globalThis.fetch = async (url) => new Response(JSON.stringify(antwort(String(url))), { status: 200 });
`;

function gitIn(ordner, ...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...argumente], { cwd: ordner, encoding: "utf8" }).trim();
}

function commit(ordner, nachricht, dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(join(ordner, dirname(pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
  gitIn(ordner, "add", "-A");
  gitIn(ordner, "commit", "-q", "--allow-empty", "-m", nachricht);
  return gitIn(ordner, "rev-parse", "HEAD");
}

function einrichten(ordner, zielFassung) {
  const alteFassung = execFileSync("git", ["show", `${LETZTER_MASTER_STAND_MIT_ZWEIG_SCHRANKE}:${FREIGABE}`], { cwd: WURZEL, encoding: "utf8" });
  gitIn(ordner, "init", "-q", "-b", "master");
  gitIn(ordner, "remote", "add", "origin", ordner);
  const abzweig = commit(ordner, "abzweig", { [FREIGABE]: alteFassung, [GITHUB]: "export const ALT = 1;\n" });
  gitIn(ordner, "checkout", "-q", "-b", "paket");
  const kopf = commit(ordner, "kopf", { [GITHUB]: "export const NEU = 1;\n" });
  gitIn(ordner, "update-ref", `refs/pull/${PR}/head`, kopf);
  gitIn(ordner, "checkout", "-q", "master");
  const ziel = zielFassung === "alt" ? abzweig : commit(ordner, "ziel", { [FREIGABE]: readFileSync(join(WURZEL, FREIGABE), "utf8") });
  return { abzweig, kopf, ziel };
}

function ereignisFuer(art, ordner, { abzweig, kopf, ziel }) {
  if (art === "queue") return { merge_group: { head_ref: `refs/heads/gh-readonly-queue/master/pr-${PR}-${"d".repeat(8)}`, base_sha: ziel, head_sha: GRUPPEN_KOPF } };
  if (art === "merge-stand") {
    gitIn(ordner, "checkout", "-q", "--detach", ziel);
    gitIn(ordner, "merge", "-q", "--no-ff", "-m", "merge", kopf);
  } else {
    gitIn(ordner, "checkout", "-q", "--detach", kopf);
  }
  return { pull_request: { number: PR, base: { sha: abzweig } } };
}

function freigabeLauf(art, zielFassung) {
  const ordner = mkdtempSync(join(tmpdir(), "freigabe-zielstand-"));
  const neben = mkdtempSync(join(tmpdir(), "freigabe-zielstand-neben-"));
  try {
    const staende = einrichten(ordner, zielFassung);
    const ereignisDatei = join(neben, "ereignis.json");
    writeFileSync(ereignisDatei, JSON.stringify(ereignisFuer(art, ordner, staende)));
    const attrappe = join(neben, "attrappe.mjs");
    writeFileSync(attrappe, ATTRAPPE);
    return spawnSync(process.execPath, [join(WURZEL, FREIGABE)], {
      cwd: ordner,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS: `--import=${pathToFileURL(attrappe).href}`,
        GITHUB_EVENT_PATH: ereignisDatei,
        GITHUB_TOKEN: TELNYX_GAP10_SCHLUESSEL,
        GITHUB_REPOSITORY: "sundartha/hermes",
        ATTRAPPE_KOPF: staende.kopf,
      },
    });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
    rmSync(neben, { recursive: true, force: true });
  }
}

test("SG-21 freigabe.mjs am PR: Zielstand ist master im Merge-Stand; alte Fassung dort → grün mit dem KI-Urteil", () => {
  const lauf = freigabeLauf("merge-stand", "alt");
  assert.equal(lauf.status, 0, `erwartet: Kern-PR auf einem Zielstand mit der alten Fassung besteht mit dem KI-Urteil\n${lauf.stdout}${lauf.stderr}`);
});

test("SG-21 freigabe.mjs am PR: Abzweig alt, master im Merge-Stand neu → rot, verlangt Antonios Approve", () => {
  const lauf = freigabeLauf("merge-stand", "neu");
  assert.equal(lauf.status, EXIT_ROT, lauf.stdout + lauf.stderr);
  assert.match(lauf.stdout, ANTONIO_PFLICHT, "erwartet: die Meldung nennt tools/github.mjs und Antonio20045");
});

test("SG-21 freigabe.mjs am PR ohne Merge-Stand: Zielstand unbekannt → rot, verlangt Antonios Approve", () => {
  const lauf = freigabeLauf("ohne-merge-stand", "alt");
  assert.equal(lauf.status, EXIT_ROT, lauf.stdout + lauf.stderr);
  assert.match(lauf.stdout, ANTONIO_PFLICHT, "erwartet: ohne Merge-Stand gilt der Zielstand als unbekannt, nicht als base.sha");
});

test("SG-21 freigabe.mjs in der Merge-Queue: Zielstand ist base_sha der Gruppe; alt und allein → grün, neu → rot", () => {
  const alt = freigabeLauf("queue", "alt");
  assert.equal(alt.status, 0, `erwartet: allein auf der alten Basis genügt das KI-Urteil\n${alt.stdout}${alt.stderr}`);
  const neu = freigabeLauf("queue", "neu");
  assert.equal(neu.status, EXIT_ROT, neu.stdout + neu.stderr);
  assert.match(neu.stdout, ANTONIO_PFLICHT, "erwartet: die Meldung nennt tools/github.mjs und Antonio20045");
});
