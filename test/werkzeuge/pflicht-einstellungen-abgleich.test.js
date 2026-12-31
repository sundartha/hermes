import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";

import { abgleich } from "../../tools/pflicht-einstellungen.mjs";
import { EREIGNISSE, laeuft, laufendeSchritte, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WERKZEUG = join(WURZEL, "tools/pflicht-einstellungen.mjs");
const LISTE = "src/konfiguration/pflicht-einstellungen.json";
const PLATZHALTER = "lokaler-platzhalter-abgleich";
const ordner = [];

after(() => {
  for (const eintrag of ordner) rmSync(eintrag, { recursive: true, force: true });
});

const GRUNDSTAND = {
  liste: [
    { name: "PROBE_LOKAL_SCHLUESSEL", pflicht: ["produktion", "staging", "lokal"], zweck: "Probe für einen lokalen Pflichtschlüssel." },
    { name: "PROBE_STAGING_SCHLUESSEL", pflicht: ["staging"], zweck: "Probe für einen Staging-Pflichtschlüssel." },
    { name: "PROBE_ZUSATZ_SCHLUESSEL", pflicht: [], zweck: "Probe für einen Schlüssel einer Zusatzfunktion." },
  ],
  config: 'export const lokal = env.PROBE_LOKAL_SCHLUESSEL ?? "";\n',
  quellen: {
    "rohwerte-probe.ts": 'export const staging = textEnv(env.PROBE_STAGING_SCHLUESSEL, "");\nexport const zusatz = env.PROBE_ZUSATZ_SCHLUESSEL ?? "";\nexport const port = numEnv(env.PROBE_PORT, 3000);\n',
  },
  beispiel: [`PROBE_LOKAL_SCHLUESSEL=${PLATZHALTER}`, "PROBE_STAGING_SCHLUESSEL=       # SECRET (nie committen)", "PROBE_ZUSATZ_SCHLUESSEL=", "PROBE_PORT=3000"],
};

function schreibe(wurzel, pfad, inhalt) {
  mkdirSync(dirname(join(wurzel, pfad)), { recursive: true });
  writeFileSync(join(wurzel, pfad), inhalt);
}

function probeWurzel(stand) {
  const wurzel = mkdtempSync(join(tmpdir(), "pflicht-einstellungen-"));
  ordner.push(wurzel);
  schreibe(wurzel, LISTE, `${JSON.stringify(stand.liste, null, 2)}\n`);
  schreibe(wurzel, "src/config.ts", stand.config);
  for (const [datei, inhalt] of Object.entries(stand.quellen)) schreibe(wurzel, `src/konfiguration/${datei}`, inhalt);
  schreibe(wurzel, ".env.example", `# Beispielkonfiguration\n${stand.beispiel.join("\n")}\n`);
  return wurzel;
}

const mitBeispiel = (name, zeile) => GRUNDSTAND.beispiel.map((alt) => (alt.startsWith(`${name}=`) ? zeile : alt));
const mitQuelle = (inhalt) => ({ ...GRUNDSTAND.quellen, "rohwerte-neu.ts": inhalt });

const STAENDE = [
  { fall: "Liste, Code und .env.example stimmen überein", stand: {}, befunde: [] },
  {
    fall: "src/config.ts liest einen Namen ohne Standard, der nicht in der Liste steht",
    stand: { config: `${GRUNDSTAND.config}export const neu = env.PROBE_UNGELISTET_CONFIG ?? "";\n` },
    befunde: ["PROBE_UNGELISTET_CONFIG: wird ohne Standard gelesen, steht aber nicht in src/konfiguration/pflicht-einstellungen.json"],
  },
  {
    fall: "eine Datei unter src/konfiguration/ liest mit textEnv einen Namen ohne Standard, der nicht in der Liste steht",
    stand: { quellen: mitQuelle('export const neu = textEnv(env.PROBE_UNGELISTET_TEXTENV, "");\n') },
    befunde: ["PROBE_UNGELISTET_TEXTENV: wird ohne Standard gelesen, steht aber nicht in src/konfiguration/pflicht-einstellungen.json"],
  },
  { fall: "ein ungelisteter Name hat über numEnv einen Standard", stand: { quellen: mitQuelle("export const frist = numEnv(env.PROBE_MIT_STANDARD, 30);\n") }, befunde: [] },
  {
    fall: "ein Listeneintrag wird nirgends gelesen",
    stand: { liste: [...GRUNDSTAND.liste, { name: "PROBE_NIE_GELESEN", pflicht: [], zweck: "Probe für einen Eintrag, den kein Code mehr liest." }], beispiel: [...GRUNDSTAND.beispiel, "PROBE_NIE_GELESEN="] },
    befunde: ["PROBE_NIE_GELESEN: steht in src/konfiguration/pflicht-einstellungen.json, wird aber nirgends gelesen"],
  },
  {
    fall: "ein Listeneintrag wird mit nicht leerem Standard über ?? gelesen",
    stand: { config: `${GRUNDSTAND.config}export const verdeckt = env.PROBE_ZUSATZ_SCHLUESSEL ?? "standard-verdeckt";\n` },
    befunde: ["PROBE_ZUSATZ_SCHLUESSEL: steht in src/konfiguration/pflicht-einstellungen.json, wird aber mit nicht leerem Standard gelesen"],
  },
  {
    fall: "ein Listeneintrag wird mit nicht leerem Standard über textEnv gelesen",
    stand: { quellen: mitQuelle('export const verdeckt = textEnv(env.PROBE_STAGING_SCHLUESSEL, "standard-verdeckt");\n') },
    befunde: ["PROBE_STAGING_SCHLUESSEL: steht in src/konfiguration/pflicht-einstellungen.json, wird aber mit nicht leerem Standard gelesen"],
  },
  {
    fall: "ein Listeneintrag fehlt in .env.example",
    stand: { beispiel: GRUNDSTAND.beispiel.filter((zeile) => !zeile.startsWith("PROBE_ZUSATZ_SCHLUESSEL=")) },
    befunde: ["PROBE_ZUSATZ_SCHLUESSEL: steht in src/konfiguration/pflicht-einstellungen.json, fehlt aber in .env.example"],
  },
  {
    fall: "ein lokaler Pflichtwert ist in .env.example leer",
    stand: { beispiel: mitBeispiel("PROBE_LOKAL_SCHLUESSEL", "PROBE_LOKAL_SCHLUESSEL=") },
    befunde: ["PROBE_LOKAL_SCHLUESSEL: ist lokal Pflicht, in .env.example aber leer"],
  },
  {
    fall: "hinter einem lokalen Pflichtwert steht in .env.example nur ein Kommentar",
    stand: { beispiel: mitBeispiel("PROBE_LOKAL_SCHLUESSEL", "PROBE_LOKAL_SCHLUESSEL=   # SECRET (nie committen)") },
    befunde: ["PROBE_LOKAL_SCHLUESSEL: ist lokal Pflicht, in .env.example aber leer"],
  },
];

for (const { fall, stand, befunde } of STAENDE) {
  test(`Abgleich der Pflicht-Einstellungen: ${fall}, das ergibt ${befunde.length === 0 ? "keinen Befund" : "genau diesen Befund"}`, () => {
    assert.deepEqual(abgleich(probeWurzel({ ...GRUNDSTAND, ...stand })), befunde);
  });
}

test("Ein Befund macht den Abgleich rot, und die Ausgabe nennt den Namen, aber keinen Wert aus .env.example", () => {
  const liste = GRUNDSTAND.liste.filter(({ name }) => name !== "PROBE_LOKAL_SCHLUESSEL");
  const { status, stdout, stderr } = spawnSync(process.execPath, [WERKZEUG, probeWurzel({ ...GRUNDSTAND, liste })], { cwd: WURZEL, encoding: "utf8" });
  assert.equal(status, 1, stdout + stderr);
  assert.match(stderr, /PROBE_LOKAL_SCHLUESSEL/);
  assert.ok(!(stdout + stderr).includes(PLATZHALTER), stdout + stderr);
});

test("der Abgleich auf dem echten Repo endet mit Code 0", () => {
  const lauf = spawnSync(process.execPath, ["tools/pflicht-einstellungen.mjs"], { cwd: WURZEL, encoding: "utf8" });
  assert.equal(lauf.status, 0, `Erwartet: Liste, Code und .env.example des Repos stimmen überein. Ausgabe:\n${lauf.stdout}${lauf.stderr}`);
});

for (const ereignis of ["pull_request", "merge_group"]) {
  test(`die CI prüft den Abgleich bei ${ereignis}`, () => {
    const lage = { github: EREIGNISSE[ereignis] };
    const jobs = Object.values(workflow("ci.yml").jobs).filter((job) => laufendeSchritte(job, lage).some(({ run }) => run?.trim() === "node tools/pflicht-einstellungen.mjs"));
    assert.deepEqual(jobs.map((job) => laeuft(job.if, lage)), [true], "genau ein Job führt node tools/pflicht-einstellungen.mjs aus");
  });
}
