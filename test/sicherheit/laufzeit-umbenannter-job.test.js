import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { laufBefunde } from "../../tools/freigabe.mjs";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const KOPF = "b".repeat(40);
const NODE_NPM_CI = "./.github/actions/node-npm-ci";
const POSTGRES = "./.github/actions/postgres";
const CHROMIUM = "./.github/actions/chromium";
const NEUER_BAUSTEIN = "./.github/actions/neuer-baustein";
const BAUSTEIN_AUS_GELOESCHTEM_JOB = "./.github/actions/node26";
const AKTION_PFAD = ".github/actions/node-npm-ci/action.yml";
const CI = ".github/workflows/ci.yml";
const TESTSCHUTZ = ".github/workflows/testschutz.yml";
const NODE_ERKENNUNG = ".github/workflows/node-erkennung.yml";
const LAUFZEIT_NVMRC = "22.23.5\n";
const OHNE_LABEL = "Node-Hauptversion ohne Label node-hauptversion.";
const BRAUCHT_JA = "Node-Hauptversion braucht Antonios Ja";
const ECHTE_AKTION = readFileSync(join(WURZEL, AKTION_PFAD), "utf8");
const JETZT = Date.parse("2026-12-10T12:00:00Z");
const TAGE_ALT = 400;
const MS_JE_TAG = 86_400_000;

const BASIS_DATEIEN = { ".nvmrc": LAUFZEIT_NVMRC, [AKTION_PFAD]: ECHTE_AKTION };

const ALLES_ALT = {
  veroeffentlicht: async () => new Date(JETZT - TAGE_ALT * MS_JE_TAG).toISOString(),
  kopfGepusht: async () => new Date(JETZT - TAGE_ALT * MS_JE_TAG).toISOString(),
  ersterFix: async () => false,
  nodeLtsSeit: async () => "2025-01-01",
  queueEintraege: async () => [],
  liegtVor: async () => false,
  pull: async () => ({ head: { ref: "paket/fach" }, labels: [] }),
  offenePRs: async () => [],
  dateienVon: async () => [],
  notAus: async () => [],
};

function status([alt, neu]) {
  if (alt === undefined) return "A";
  return neu === undefined ? "D" : "M";
}

function lauf(aenderung) {
  const pull = { number: 7608, head: { sha: KOPF, ref: "paket/7602-h2" }, base: { ref: "master" }, title: "Wiederholung in ci.yml", user: { login: "sundartha-agent[bot]" }, labels: [] };
  const dateien = Object.entries(aenderung).map(([pfad, staende]) => ({ status: status(staende), pfad }));
  const lesen = (ref, pfad) => (Object.hasOwn(aenderung, pfad) ? aenderung[pfad][ref === "basis" ? 0 : 1] : BASIS_DATEIEN[pfad]);
  return laufBefunde({ pull, reviews: [], dateien, imQueue: true, basis: "basis", kopf: "kopf", lesen, jetzt: JETZT, quellen: ALLES_ALT });
}

async function istFrei(aenderung) {
  const befunde = await lauf(aenderung);
  const nodeBefunde = befunde.filter((befund) => /node-hauptversion/i.test(befund));
  assert.deepEqual(nodeBefunde, [], `erwartet: kein Befund zur Node-Hauptversion, der Job ist nur umbenannt oder verschoben und bleibt auf Node 22; bekommen: ${befunde.join(" | ")}`);
}

async function brauchtBeideBefunde(aenderung) {
  const befunde = await lauf(aenderung);
  assert.ok(befunde.includes(OHNE_LABEL), `erwartet: „${OHNE_LABEL}“, die Laufzeit wechselt; bekommen: ${befunde.join(" | ")}`);
  assert.ok(befunde.some((befund) => befund.startsWith(BRAUCHT_JA)), `erwartet: „${BRAUCHT_JA} …“, die Laufzeit wechselt; bekommen: ${befunde.join(" | ")}`);
}

async function istNichtFrei(aenderung) {
  const befunde = await lauf(aenderung);
  const verlangtJa = befunde.includes(OHNE_LABEL) || befunde.some((befund) => /Antonios Ja/.test(befund));
  assert.ok(verlangtJa, `erwartet: ein Befund, der Antonios Ja verlangt, der neue lokale Baustein ist nicht lesbar; bekommen: ${befunde.join(" | ")}`);
}

function workflow(...jobs) {
  return `name: probe\n\non:\n  pull_request:\n\njobs:\n${jobs.join("\n")}`;
}

function job(id, ...schritte) {
  return `  ${id}:\n    runs-on: ubuntu-latest\n    steps:\n${schritte.join("\n")}`;
}

function npmCi() {
  return `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with:\n          web: "false"\n`;
}

function npmCiMit(version) {
  return `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with:\n          node-version: ${version}\n          web: "false"\n`;
}

function lokal(pfad) {
  return `      - name: Baustein\n        uses: ${pfad}\n`;
}

function testlauf() {
  return "      - name: Tests\n        run: npm test\n";
}

function rotprobeSchritte() {
  return [npmCi(), lokal(POSTGRES), lokal(CHROMIUM), testlauf()];
}

const ANDERER_JOB = job("lint", npmCi(), "      - name: Lint\n        run: npm run lint\n");

test("Kriterium 1: ein Job mit Node 22 und lokalen Bausteinen postgres und chromium wird in derselben Datei nur umbenannt, das bleibt frei", async () => {
  await istFrei({ [CI]: [workflow(ANDERER_JOB, job("rotprobe", ...rotprobeSchritte())), workflow(ANDERER_JOB, job("wiederholung", ...rotprobeSchritte()))] });
});

test("Kriterium 2: ein Job mit Node 22 und lokalen Bausteinen wird unverändert von testschutz.yml nach ci.yml verschoben und umbenannt, das bleibt frei", async () => {
  await istFrei({
    [TESTSCHUTZ]: [workflow(job("testschutz", npmCi(), testlauf()), job("rotprobe", ...rotprobeSchritte())), workflow(job("testschutz", npmCi(), testlauf()))],
    [CI]: [workflow(ANDERER_JOB), workflow(ANDERER_JOB, job("wiederholung", ...rotprobeSchritte()))],
  });
});

test("Kriterium 2: ein Job mit Node 22 und lokalen Bausteinen zieht mit Umbenennung in eine neue Datei, die alte fällt weg, das bleibt frei", async () => {
  await istFrei({
    [TESTSCHUTZ]: [workflow(job("rotprobe", ...rotprobeSchritte())), undefined],
    [CI]: [workflow(ANDERER_JOB), workflow(ANDERER_JOB, job("wiederholung", ...rotprobeSchritte()))],
  });
});

test("Kriterium 3: ein Job mit Node 22 wird umbenannt und auf node-version 24 gesetzt, die lokalen Bausteine bleiben, das braucht Antonios Ja", async () => {
  const neu = [npmCiMit('"24"'), lokal(POSTGRES), lokal(CHROMIUM), testlauf()];
  await brauchtBeideBefunde({ [CI]: [workflow(ANDERER_JOB, job("rotprobe", ...rotprobeSchritte())), workflow(ANDERER_JOB, job("wiederholung", ...neu))] });
});

test("Kriterium 4: ein Job mit Node 22 wird umbenannt und bekommt einen im alten Job nicht vorhandenen lokalen Baustein, das ist nicht frei", async () => {
  const neu = [...rotprobeSchritte(), lokal(NEUER_BAUSTEIN)];
  await istNichtFrei({ [CI]: [workflow(ANDERER_JOB, job("rotprobe", ...rotprobeSchritte())), workflow(ANDERER_JOB, job("wiederholung", ...neu))] });
});

test("Kriterium 4: ein umbenannter Job mit Node 22 bekommt einen lokalen Baustein, den nur ein anderer, gelöschter Job hatte, das ist nicht frei", async () => {
  await istNichtFrei({
    [NODE_ERKENNUNG]: [workflow(job("vorprobe-node26", lokal(BAUSTEIN_AUS_GELOESCHTEM_JOB), testlauf())), undefined],
    [CI]: [workflow(ANDERER_JOB, job("rotprobe", ...rotprobeSchritte())), workflow(ANDERER_JOB, job("wiederholung", ...rotprobeSchritte(), lokal(BAUSTEIN_AUS_GELOESCHTEM_JOB)))],
  });
});

test("Kriterium 5 Fall A: der Job mit Node 26 fällt weg und ein umbenannter Job mit Node 22 bekommt node-version 26, das braucht Label und Antonios Ja", async () => {
  await brauchtBeideBefunde({
    [NODE_ERKENNUNG]: [workflow(job("vorprobe-node26", npmCiMit('"26"'), lokal(POSTGRES), testlauf())), undefined],
    [CI]: [workflow(ANDERER_JOB, job("rotprobe", ...rotprobeSchritte())), workflow(ANDERER_JOB, job("wiederholung", npmCiMit('"26"'), lokal(POSTGRES), lokal(CHROMIUM), testlauf()))],
  });
});

test("Kriterium 5 Fall B: ein Job mit Node 26 und ein Job mit Node 22 fallen weg und ein neuer Job mit Node 26 kommt dazu, das braucht Label und Antonios Ja", async () => {
  await brauchtBeideBefunde({
    [NODE_ERKENNUNG]: [workflow(job("vorprobe-node26", npmCiMit('"26"'), lokal(POSTGRES), testlauf())), undefined],
    [CI]: [workflow(ANDERER_JOB, job("rotprobe", ...rotprobeSchritte())), workflow(ANDERER_JOB, job("tests-node26", npmCiMit('"26"'), lokal(POSTGRES), testlauf()))],
  });
});
