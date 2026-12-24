import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { zielErlaubt } from "../last/ziel.mjs";
import { normalisiert, probeLaufen } from "./wiederholung.mjs";

const MAX_ERSTVERSUCHE = 5;
const MAX_ANRUFE = 10;
const ANRUFE_JE_PROBE = 2;
const ALARMWEGE = ["SLACK_ALERT_URL", "BETTER_STACK_ALERT_URL"];
const PFLICHT_AUFLEGEN = ["STAGING_PROBE_ZIEL", "STAGING_PROBE_TOKEN"];
const PFLICHT = [...PFLICHT_AUFLEGEN, "STAGING_PROBE_AUFTRAGGEBER", "STAGING_PROBE_VORNAME"];
const COMMIT = /^[0-9a-f]{40}$/;
const EXIT_ROT = 1;
const ECHTE_UHR = Object.freeze({
  jetzt: () => Date.now(),
  warte: (ms) => new Promise((fertig) => setTimeout(fertig, ms)),
});

class Ende extends Error {}

function ende(text) {
  zeile(text);
  throw new Ende(text);
}

function zeile(text) {
  process.stdout.write(`${text}\n`);
}

function uebersprungenText(name) {
  return `probe_uebersprungen_${name.toLowerCase()}_fehlt`;
}

function aufraeumenUebersprungen(name) {
  const text = uebersprungenText(name);
  if (env.GITHUB_EVENT_NAME === "schedule") ende(text);
  zeile(text);
}

function fehlenderName() {
  if (!ALARMWEGE.some((name) => env[name])) return "BETTER_STACK_ALERT_URL";
  return PFLICHT.find((name) => !env[name]);
}

function kindUmgebung() {
  const eigene = Object.entries(env).filter(
    ([name]) => name === "PATH" || ALARMWEGE.includes(name) || name.startsWith("GITHUB_"),
  );
  return Object.fromEntries(eigene);
}

function alarmSenden(seit, grund, messungGrund) {
  const argumente = [
    "tools/deploy-weg.mjs",
    "hoertest",
    "--anlass",
    "probe",
    "--commit",
    env.GITHUB_SHA,
    "--teile",
    "",
    "--seit",
    seit,
    ...(grund === undefined ? [] : ["--grund", grund]),
    ...(messungGrund === undefined ? [] : ["--messung-grund", messungGrund]),
  ];
  const kind = spawn("node", argumente, { env: kindUmgebung(), stdio: "inherit" });
  return new Promise((fertig) => kind.on("close", fertig));
}

async function modulLaden() {
  if (!env.PROBE_ANRUFER_MODUL) return null;
  return import(pathToFileURL(env.PROBE_ANRUFER_MODUL).href);
}

async function tagesStandOk(anrufer) {
  let stand;
  try {
    stand = await anrufer.tagesstand();
  } catch {
    stand = null;
  }
  if (!Number.isInteger(stand?.erstversuche) || !Number.isInteger(stand?.anrufe)) {
    ende("probe_tageszaehl_unklar");
  }
  return stand.erstversuche < MAX_ERSTVERSUCHE && stand.anrufe <= MAX_ANRUFE - ANRUFE_JE_PROBE;
}

const LETZTE_ZIFFERN = 4;

function endziffern(nummer) {
  return normalisiert(nummer).replace(/\D/g, "").slice(-LETZTE_ZIFFERN);
}

const FEHLERCODE = /^[a-z0-9_]+$/;

function nummerGrund(nummer) {
  if (nummer === null || nummer === undefined) return "keine_nummer";
  if (typeof nummer !== "string") return "kein_text";
  return normalisiert(nummer) === "" ? "keine_nummer" : undefined;
}

async function nummerAbrufen(anrufer) {
  try {
    return { eigene: await anrufer.eigeneNummer() };
  } catch (fehler) {
    const code = FEHLERCODE.test(fehler?.message) ? fehler.message : "unbekannt";
    return { grund: `abruf_fehler ${code}` };
  }
}

async function zielGeprueft(anrufer) {
  if (!zielErlaubt(env.STAGING_URL, "staging").erlaubt)
    ende("probe_ziel_unerlaubt: adresse_nicht_staging");
  const { eigene, grund = nummerGrund(eigene) } = await nummerAbrufen(anrufer);
  if (grund !== undefined) {
    zeile(`nummer_nicht_lesbar grund=${grund}`);
    ende("probe_ziel_unerlaubt: nummer_nicht_lesbar");
  }
  if (normalisiert(eigene) !== normalisiert(env.STAGING_PROBE_ZIEL)) {
    ende(
      `probe_ziel_unerlaubt: nummer_weicht_ab eigene=${endziffern(eigene)} ziel=${endziffern(env.STAGING_PROBE_ZIEL)}`,
    );
  }
}

function messenAufruf(anrufer) {
  if (env.ABSICHTLICH_ROT === "true") return () => Promise.resolve(null);
  return async () => {
    const messung = await anrufer.anrufen({ ziel: env.STAGING_PROBE_ZIEL });
    const ergebnis =
      typeof anrufer.ergebnisVorgetragen === "function"
        ? { ergebnisVorgetragen: await anrufer.ergebnisVorgetragen().catch(() => false) }
        : {};
    const klingeln =
      typeof anrufer.klingelnSekunden === "function"
        ? { klingelnSekunden: await anrufer.klingelnSekunden().catch(() => undefined) }
        : {};
    if (typeof anrufer.stimmenAnzahl !== "function") return { ...messung, ...ergebnis, ...klingeln };
    return {
      ...messung,
      ...ergebnis,
      ...klingeln,
      stimmenAnzahl: await anrufer.stimmenAnzahl().catch(() => undefined),
    };
  };
}

function gewaehltMerken() {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "gewaehlt=true\n");
}

function urteilText(urteil) {
  const grund = urteil.grund === undefined ? "" : ` grund=${urteil.grund}`;
  const text = urteil.text === undefined ? "" : ` text="${urteil.text}"`;
  return `${urteil.gerissen.join(",")}${grund}${text}`;
}

async function ausgangMelden(ergebnis) {
  if (ergebnis.ausgang === "gruen") {
    gewaehltMerken();
    return zeile("Probe grün");
  }
  zeile(`Erstversuch rot: ${urteilText(ergebnis.erst)}`);
  if (ergebnis.ausgang === "wiederholung_gruen") {
    gewaehltMerken();
    return zeile("Erstversuch rot, Wiederholung grün");
  }
  zeile(`Probe rot: ${urteilText(ergebnis.zweit)}`);
  await alarmSenden(ergebnis.seit, undefined, ergebnis.zweit.grund);
  throw new Ende("probe_rot");
}

async function vorabGeprueft(anrufer) {
  const maengel = typeof anrufer.vorab === "function" ? await anrufer.vorab() : ["vorab_nicht_lesbar"];
  if (maengel.length === 0) return;
  const grund = maengel.join(",");
  zeile(`Probe rot: ${grund}`);
  await alarmSenden(new Date().toISOString(), grund);
  throw new Ende(grund);
}

async function auflegen() {
  const fehlt = PFLICHT_AUFLEGEN.find((name) => !env[name]);
  if (fehlt !== undefined) return aufraeumenUebersprungen(fehlt);
  const modul = await modulLaden();
  if (modul === null) {
    ende("probe_anrufer_fehlt");
  }
  await zielGeprueft(modul.anrufer);
  zeile(`probe_aufgelegt_${await modul.anrufer.offeneBeenden()}`);
}

async function fehlendMelden(fehlt) {
  zeile(uebersprungenText(fehlt));
  if (ALARMWEGE.some((name) => env[name]) && COMMIT.test(env.GITHUB_SHA ?? "")) {
    await alarmSenden(new Date().toISOString(), uebersprungenText(fehlt));
  }
  throw new Ende(uebersprungenText(fehlt));
}

async function hauptprogramm() {
  if (process.argv[2] === "auflegen") return auflegen();
  const fehlt = fehlenderName();
  if (fehlt !== undefined) return fehlendMelden(fehlt);
  for (const name of PFLICHT) zeile(`::add-mask::${env[name]}`);
  if (!COMMIT.test(env.GITHUB_SHA ?? "")) {
    ende("probe_commit_unklar");
  }
  const modul = await modulLaden();
  if (modul === null) {
    ende("probe_anrufer_fehlt");
  }
  await zielGeprueft(modul.anrufer);
  if (!(await tagesStandOk(modul.anrufer))) ende("probe_tageslimit_erreicht");
  await vorabGeprueft(modul.anrufer);
  const uhr = modul.uhr ?? ECHTE_UHR;
  await ausgangMelden(await probeLaufen({ messen: messenAufruf(modul.anrufer), uhr }));
}

try {
  await hauptprogramm();
} catch (fehler) {
  if (!(fehler instanceof Ende)) throw fehler;
  process.exitCode = EXIT_ROT;
}
