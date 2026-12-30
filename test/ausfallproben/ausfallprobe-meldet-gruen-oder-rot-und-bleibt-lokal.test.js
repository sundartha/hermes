import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { anbieterStoerung } from "../../scripts/ausfallproben/proben/anbieter-stoerung.mjs";
import { SCHWELLEN } from "../../scripts/ausfallproben/schwellen.mjs";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { AUSFALLPROBE_MARKER } from "../gemeinsam/erfundene-geheimnisse.js";
import { POSTGRES_VARIABLE, echteDatenbank, mitVerbindung } from "../gemeinsam/postgres-datenbank.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHWELLE_MS = 2000;
const KURZE_SCHWELLE_MS = 100;
const OHNE_POSTGRES = `kein Postgres, uebersprungen (${POSTGRES_VARIABLE} fehlt)`;
const NICHT_LOKAL = "Postgres ist nicht lokal (nur 127.0.0.1 oder localhost)";
const LOKALE_WEGWERF_DATENBANK = /^postgres(ql)?:\/\/([^/@]*@)?(127\.0\.0\.1|localhost)(:\d+)?\/ausfallprobe_\w+$/;

function umgebungsNamen() {
  const text = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
  return [...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((treffer) => treffer[1]);
}

function markerUmgebung() {
  return Object.fromEntries(umgebungsNamen().map((name) => [name, AUSFALLPROBE_MARKER]));
}

function fuehreAus(args, zusatz = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["scripts/ausfallproben.mjs", ...args],
      { cwd: ROOT, env: kindUmgebung({ ...markerUmgebung(), ...zusatz }) },
      (fehler, stdout, stderr) => {
        const zeilen = stdout.trim().split("\n").filter(Boolean);
        const zeile = zeilen.pop();
        resolve({
          code: fehler ? fehler.code : 0,
          stdout,
          stderr,
          zeile: zeile ? JSON.parse(zeile) : null,
        });
      },
    );
  });
}

function beobachteZweiEbenen(tempOrdner) {
  const angelegt = [];
  const waechter = [];
  const beobachte = (ordner, praefix, tiefer) => {
    const waechterDesOrdners = fs.watch(ordner, (_art, name) => {
      if (!name || String(name) === path.basename(ordner)) return;
      const eintrag = path.join(praefix, String(name));
      angelegt.push(eintrag);
      const unterordner = path.join(ordner, String(name));
      const schonBeobachtet = waechter.some((bekannt) => bekannt.ordner === unterordner);
      const art = fs.statSync(unterordner, { throwIfNoEntry: false });
      if (tiefer && !schonBeobachtet && art?.isDirectory()) beobachte(unterordner, eintrag, false);
    });
    waechterDesOrdners.on("error", () => {});
    waechter.push({ ordner, waechterDesOrdners });
  };
  beobachte(tempOrdner, "", true);
  const beende = () => {
    for (const bekannt of waechter) bekannt.waechterDesOrdners.close();
  };
  return { angelegt, beende };
}

async function fuehreBeobachtetAus(args, zusatz = {}) {
  const tempOrdner = fs.mkdtempSync(path.join(os.tmpdir(), "ausfallprobe-beobachtet-"));
  const beobachtung = beobachteZweiEbenen(tempOrdner);
  try {
    const lauf = await fuehreAus(args, { ...zusatz, TMPDIR: tempOrdner });
    return { ...lauf, angelegt: beobachtung.angelegt };
  } finally {
    beobachtung.beende();
    fs.rmSync(tempOrdner, { recursive: true, force: true });
  }
}

const postgres = () => ({ [POSTGRES_VARIABLE]: process.env[POSTGRES_VARIABLE] });

let gruenerLauf = null;
const gruen = () =>
  (gruenerLauf ??= fuehreBeobachtetAus(["elevenlabs-aus", "--ziel", "127.0.0.1"], postgres()));

function datenbankName(adresse) {
  return decodeURIComponent(new URL(adresse).pathname.slice(1));
}

test("elevenlabs-aus: Hermes bleibt bei Anbieter-Ausfall binnen 2000 ms auf /healthz 200, Exit 0", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  assert.equal(lauf.code, 0, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.probe, "elevenlabs-aus");
  assert.equal(lauf.zeile.ergebnis, "gruen");
  assert.equal(lauf.zeile.schwelle, SCHWELLE_MS);
  assert.ok(
    lauf.zeile.gemessen >= 0 && lauf.zeile.gemessen <= SCHWELLE_MS,
    `gemessen ${lauf.zeile.gemessen}`,
  );
  assert.ok(lauf.zeile.grund.length > 0);
});

test("elevenlabs-aus: gruen zaehlt nur, wenn die Weiche einen Anbieter-Aufruf abgelehnt hat", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  assert.ok(lauf.zeile.beleg.anbieterAufrufe >= 1);
});

test("elevenlabs-aus: antwortet /healthz waehrend des Ausfalls langsamer als erlaubt, ist die Probe rot mit der gemessenen Zeit", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const kontext = {
    aufraeumer: [],
    messVerzugMs: KURZE_SCHWELLE_MS * 3,
    ohneSaat: false,
    postgresUrl: process.env[POSTGRES_VARIABLE],
  };
  try {
    const ergebnis = await anbieterStoerung(kontext, {
      ...SCHWELLEN["elevenlabs-aus"],
      healthzMs: KURZE_SCHWELLE_MS,
    });
    assert.equal(ergebnis.ergebnis, "rot", ergebnis.grund);
    assert.equal(ergebnis.grund, "/healthz zu langsam");
    assert.ok(ergebnis.gemessen > KURZE_SCHWELLE_MS, `gemessen ${ergebnis.gemessen}`);
  } finally {
    for (const raeume of kontext.aufraeumer.reverse()) await raeume();
  }
});

test("elevenlabs-aus: ohne gesehenen Anbieter-Aufruf ist die Probe rot, Exit 1", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await fuehreAus(["elevenlabs-aus"], {
    ...postgres(),
    AUSFALLPROBE_OHNE_SAAT: "1",
  });
  assert.equal(lauf.code, 1, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.ergebnis, "rot");
  assert.equal(lauf.zeile.grund, "Die Weiche sah keinen Anbieter-Aufruf");
});

test("Aufruf: Ziel ausser 127.0.0.1 bricht mit Exit 2 ab, ohne Probe und ohne Ergebnis", async () => {
  for (const ziel of ["192.0.2.1", "example.com:443", "0.0.0.0", ""]) {
    const lauf = await fuehreAus(["elevenlabs-aus", "--ziel", ziel]);
    assert.equal(lauf.code, 2, `Ziel ${ziel}: ${lauf.stdout}${lauf.stderr}`);
    assert.equal(lauf.stdout, "");
    assert.match(lauf.stderr, /Aufruf abgelehnt/);
  }
});

test("Aufruf: unbekannte Probe, fehlende Probe und fremde Angaben enden mit Exit 2", async () => {
  for (const args of [
    ["gibt-es-nicht"],
    [],
    ["elevenlabs-aus", "--ziel"],
    ["elevenlabs-aus", "--anders", "127.0.0.1"],
  ]) {
    const lauf = await fuehreAus(args);
    assert.equal(lauf.code, 2, `${args.join(" ")}: ${lauf.stdout}${lauf.stderr}`);
    assert.equal(lauf.stdout, "");
  }
});

test("Kindprozess: OUTBOUND_FROZEN true, erfundene Schluessel, kein Wert der aufrufenden Umgebung", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  const umgebung = lauf.zeile.beleg.umgebung;
  assert.equal(umgebung.OUTBOUND_FROZEN, "true");
  assert.match(
    umgebung.DATABASE_URL ?? "",
    LOKALE_WEGWERF_DATENBANK,
    "das Kind laeuft auf einer lokalen Wegwerf-Datenbank ausfallprobe_…",
  );
  assert.equal(umgebung.ELEVENLABS_API_KEY, lauf.zeile.beleg.schluessel);
  assert.notEqual(umgebung.ELEVENLABS_API_KEY, AUSFALLPROBE_MARKER);
  assert.ok(
    !lauf.stdout.includes(AUSFALLPROBE_MARKER),
    "Marker darf nirgends in der Ausgabe stehen",
  );
  for (const [name, wert] of Object.entries(umgebung))
    assert.ok(!wert.includes(AUSFALLPROBE_MARKER), name);
});

test("Kindprozess: alle Anbieter-Adressen zeigen auf 127.0.0.1, Arbeitsverzeichnis ist ein Temp-Verzeichnis", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const umgebung = (await gruen()).zeile.beleg.umgebung;
  const basen = [
    "ELEVENLABS_API_BASE",
    "TELNYX_API_BASE",
    "STRIPE_API_BASE",
    "WORKOS_API_BASE",
    "EXA_API_BASE",
    "ANTHROPIC_BASE_URL",
  ];
  for (const name of basen) assert.match(umgebung[name], /^http:\/\/127\.0\.0\.1:\d+$/, name);
  assert.equal(umgebung.PORT, "0", "das Betriebssystem vergibt den Port erst beim Belegen");
  assert.match(umgebung.PUBLIC_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(umgebung.DATA_DIR.includes("ausfallprobe-"));
  assert.ok(!fs.existsSync(umgebung.DATA_DIR), "Temp-Verzeichnis wird aufgeraeumt");
});

test("elevenlabs-aus: im Datenverzeichnis entsteht keine store.json, die Wegwerf-Datenbank ist nach dem Lauf weg", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const lauf = await gruen();
  assert.equal(lauf.code, 0, lauf.stdout + lauf.stderr);
  const speicherDateien = lauf.angelegt.filter((name) => path.basename(name) === "store.json");
  assert.deepEqual(speicherDateien, [], "die Probe darf keinen Dateispeicher store.json anlegen");
  const { umgebung } = lauf.zeile.beleg;
  const adresse = umgebung.DATABASE_URL ?? "";
  assert.match(adresse, LOKALE_WEGWERF_DATENBANK, "das Kind laeuft auf einer Wegwerf-Datenbank");
  const name = datenbankName(adresse);
  const uebrig = await mitVerbindung(process.env[POSTGRES_VARIABLE], (verbindung) =>
    verbindung.query("SELECT datname FROM pg_database WHERE datname = $1", [name]),
  );
  assert.equal(uebrig.rowCount, 0, `Wegwerf-Datenbank ${name} bleibt nach dem Lauf zurueck`);
});

test("elevenlabs-aus: ohne HERMES_TEST_POSTGRES_URL ist die Probe rot mit Grund, Exit 1, ohne Hermes-Kind", async () => {
  const lauf = await fuehreBeobachtetAus(["elevenlabs-aus", "--ziel", "127.0.0.1"], { [POSTGRES_VARIABLE]: undefined });
  assert.equal(lauf.code, 1, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.probe, "elevenlabs-aus");
  assert.equal(lauf.zeile.ergebnis, "rot");
  assert.equal(lauf.zeile.grund, "HERMES_TEST_POSTGRES_URL fehlt");
  assert.deepEqual(lauf.angelegt, [], "ohne Postgres entsteht kein Datenverzeichnis fuer ein Hermes-Kind");
});

test("elevenlabs-aus: eine Postgres-Adresse ausser Loopback ist rot mit Grund, Exit 1, ohne Hermes-Kind", async () => {
  const lauf = await fuehreBeobachtetAus(["elevenlabs-aus", "--ziel", "127.0.0.1"], {
    [POSTGRES_VARIABLE]: "postgres://nutzer@192.0.2.1:5432/postgres",
  });
  assert.equal(lauf.code, 1, lauf.stdout + lauf.stderr);
  assert.equal(lauf.zeile.ergebnis, "rot");
  assert.equal(lauf.zeile.grund, NICHT_LOKAL);
  assert.deepEqual(lauf.angelegt, [], "mit fremder Adresse entsteht kein Datenverzeichnis fuer ein Hermes-Kind");
});

test("starteKind: ohne Datenbankadresse startet kein Hermes-Prozess, der Fehler nennt DATABASE_URL", async () => {
  const { starteKind, stoppeKind, legeDatenVerzeichnisAn, raeumeDatenVerzeichnisAuf } =
    await import("../../scripts/ausfallproben/hermes-kind.mjs");
  const datenVerzeichnis = legeDatenVerzeichnisAn();
  let kind = null;
  try {
    await assert.rejects(
      async () => {
        kind = await starteKind({ weicheUrl: "http://127.0.0.1:1", datenVerzeichnis });
      },
      /DATABASE_URL/,
      "starteKind ohne Datenbankadresse muss mit DATABASE_URL abbrechen, statt Hermes zu starten",
    );
  } finally {
    if (kind) await stoppeKind(kind);
    raeumeDatenVerzeichnisAuf(datenVerzeichnis);
  }
});

test("Kindprozess bindet jeden Port-Server nur an 127.0.0.1, auch bei angegebener offener Adresse", async () => {
  const skript = [
    "const net = require('node:net');",
    "const a = net.createServer().listen(0, () => {",
    "  const b = net.createServer().listen(0, '0.0.0.0', () => {",
    "    console.log(JSON.stringify([a.address().address, b.address().address]));",
    "    process.exit(0);",
    "  });",
    "});",
  ].join("\n");
  const ausgabe = await new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--import", path.join(ROOT, "scripts/ausfallproben/nur-loopback.mjs"), "-e", skript],
      { cwd: ROOT, env: kindUmgebung() },
      (fehler, stdout) => (fehler ? reject(fehler) : resolve(stdout)),
    );
  });
  assert.deepEqual(JSON.parse(ausgabe), ["127.0.0.1", "127.0.0.1"]);
});

function legeWurzelMitEnvDateiAn() {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "ausfallprobe-wurzel-"));
  for (const name of ["src", "scripts"])
    fs.cpSync(path.join(ROOT, name), path.join(wurzel, name), { recursive: true });
  for (const name of ["package.json", "node_modules", "public", "elevenlabs", "apps", "test"])
    fs.symlinkSync(path.join(ROOT, name), path.join(wurzel, name));
  fs.writeFileSync(path.join(wurzel, ".env"), `STRIPE_SECRET_KEY=${AUSFALLPROBE_MARKER}\n`);
  return wurzel;
}

const LIES_STRIPE_SCHLUESSEL = [
  "import { config } from './src/config.ts';",
  "console.log(JSON.stringify(config.billing.stripeSecretKey || null));",
].join("\n");

const STARTE_KIND_UND_LIES = [
  "import { execFileSync } from 'node:child_process';",
  "import * as hermes from './scripts/ausfallproben/hermes-kind.mjs';",
  "const [, datenbankUrl, lies] = process.argv;",
  "const liesIn = (cwd) => {",
  "  const ausgabe = execFileSync(process.execPath, ['--input-type=module', '-e', lies], { cwd, encoding: 'utf8' });",
  "  return JSON.parse(ausgabe.trim().split('\\n').pop());",
  "};",
  "const datenVerzeichnis = hermes.legeDatenVerzeichnisAn();",
  "const kind = await hermes.starteKind({ weicheUrl: 'http://127.0.0.1:1', datenVerzeichnis, datenbankUrl });",
  "try {",
  "  const ergebnis = { kopie: kind.kopie, nebenDemCode: liesIn('.'), imKind: liesIn(kind.kopie) };",
  "  console.log(JSON.stringify(ergebnis));",
  "} finally {",
  "  await hermes.stoppeKind(kind);",
  "  hermes.raeumeDatenVerzeichnisAuf(datenVerzeichnis);",
  "}",
].join("\n");

function starteKindAus(wurzel, datenbankUrl) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--input-type=module", "-e", STARTE_KIND_UND_LIES, datenbankUrl, LIES_STRIPE_SCHLUESSEL],
      { cwd: wurzel, env: kindUmgebung({ NODE_ENV: "production" }) },
      (fehler, stdout) => (fehler ? reject(fehler) : resolve(JSON.parse(stdout))),
    );
  });
}

test("Kindprozess laedt keine .env, die neben dem Code liegt: er laeuft aus einer Kopie ohne sie", async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return t.skip(OHNE_POSTGRES);
  const datenbank = await echteDatenbank(t);
  const wurzel = legeWurzelMitEnvDateiAn();
  try {
    const { kopie, nebenDemCode, imKind } = await starteKindAus(wurzel, datenbank.adresse);
    assert.equal(nebenDemCode, AUSFALLPROBE_MARKER, "neben dem Code wird die .env gelesen");
    assert.equal(imKind, null, "die .env neben dem Code erreicht das Kind");
    for (const ordner of [ROOT, wurzel])
      assert.ok(!kopie.startsWith(ordner), `das Kind laeuft ausserhalb von ${ordner}`);
  } finally {
    fs.rmSync(wurzel, { recursive: true, force: true });
  }
});
