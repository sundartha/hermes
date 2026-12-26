import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { mitVerbindung } from "../../test/gemeinsam/echtes-postgres.js";
import { ERSATZ_WERTE_BESTAND } from "./arten.mjs";
import { findeAbbildIn, nurFertigImZiel, schreibeBestandAbbild } from "./bestand-abbild.mjs";
import { groesse, zaehleBestand } from "./bestand-datenbank.mjs";
import { STUFEN, teileVon } from "./bestand-stufen.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { legeAbbildAb, leseSekunden, leseZeile, mitAufbau, pruefeObAllesLaeuft, STARTABGLEICH_FRIST_S, starteAlsProgramm } from "./nachbau.mjs";
import { stelleErsatzEin } from "./staging.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const AUFBEWAHRUNG_TAGE = 90;
const ZWISCHENSTAND_TAGE = 3;
const NUR_AUSGEHEND = Object.freeze({ eingehendProzent: 0 });
const NACHARBEIT_FRIST = "nacharbeit-frist-s";
const NACHARBEIT_FRIST_S = 720;
const NACHARBEIT_TAKT_MS = 5000;
const MS_JE_SEKUNDE = 1000;
const AUFRUF = "Aufruf: bestand-nachbau.mjs --stufe <Stufe> --ziel <Ordner> [--teil <Nummer> --vorher <Ordner des vorigen Teils>] [--nacharbeit-frist-s <Sekunden>] [-- <k6-Befehl>] oder bestand-nachbau.mjs --stufe <Stufe> --teile";
const MIGRATION_SQL = "SELECT max(name) AS migration FROM schema_migrations";
const OFFENE_ARBEIT_SQL = `SELECT
  (SELECT count(*)::int FROM call WHERE status = 'active') AS "laufende Anrufe",
  (SELECT count(*)::int FROM call WHERE auswertung = 'offen') AS "Anrufe mit offener Auswertung",
  (SELECT count(*)::int FROM anruf_frist) AS "Zeilen in anruf_frist",
  (SELECT count(*)::int FROM leitung_auflegen) AS "Zeilen in leitung_auflegen",
  (SELECT count(*)::int FROM call WHERE status <> 'active'
    AND NOT EXISTS (SELECT 1 FROM anruf_kosten WHERE call_id = call.id AND NOT elevenlabs_loeschen_offen)) AS "beendete Anrufe ohne fertigen Beleg in anruf_kosten",
  (SELECT count(*)::int FROM kundenmail WHERE freigegeben_at IS NOT NULL AND versendet_at IS NULL AND entfallen_at IS NULL) AS "Kundenmails ohne Versand"`;

async function legeKundenAn({ hermes, ersatz, ersatzZugang, teile }, { stufe, abschnitt, k6Befehl, signal }) {
  const { teil, kundenAb, kunden } = abschnitt;
  const bestand = { stufe, teil, kundenAb, kunden, anrufe: STUFEN[stufe].anrufe, ...NUR_AUSGEHEND };
  await stelleErsatzEin({ abfrage: fetch, ersatz, zugang: ersatzZugang, werte: ERSATZ_WERTE_BESTAND });
  try {
    const { ablaufFehler = 0, verpassteStarts = 0 } = await laufeMitDateien(k6Befehl, { bestand, ziele: [hermes], ersatz, ersatzZugang }, { signal });
    console.log(JSON.stringify({ stufe, teil, ablaufFehler, verpassteStarts }));
  } finally {
    await pruefeObAllesLaeuft(teile);
  }
}

async function warteAufNacharbeit({ datenbank, teile }, { fristS, signal }) {
  const frist = Date.now() + fristS * MS_JE_SEKUNDE;
  for (;;) {
    signal.throwIfAborted();
    await pruefeObAllesLaeuft(teile);
    const offen = Object.entries(await leseZeile(datenbank, OFFENE_ARBEIT_SQL)).filter(([, zahl]) => zahl > 0);
    if (offen.length === 0) return;
    if (Date.now() > frist) throw new Error(`Hermes ist ${fristS} s nach der Last mit der Nacharbeit nicht fertig: ${offen.map(([was, zahl]) => `${zahl} ${was}`).join(", ")}`);
    await warte(NACHARBEIT_TAKT_MS, undefined, { signal });
  }
}

async function zaehleGenau({ datenbankAlsHermes }, { stufe, sollKunden, wann }) {
  const { kunden, ohneAnruf, anrufe } = await mitVerbindung(datenbankAlsHermes, zaehleBestand);
  const soll = { kunden: sollKunden, anrufe: sollKunden * STUFEN[stufe].anrufe };
  if (kunden !== soll.kunden || ohneAnruf !== 0 || anrufe !== soll.anrufe) {
    throw new Error(`Der Bestand ${stufe} ist ${wann} unvollständig: ${kunden} von ${soll.kunden} Testkunden, davon ${ohneAnruf} ohne Anruf, ${anrufe} von ${soll.anrufe} Anrufen`);
  }
  return { kunden, anrufe };
}

async function fuelleOrdner(ordner, aufbau, { stufe, abschnitt, k6Befehl, fristS, signal }) {
  const { teil, kundenAb, kunden } = abschnitt;
  await zaehleGenau(aufbau, { stufe, sollKunden: kundenAb, wann: `vor Teil ${teil}` });
  await legeKundenAn(aufbau, { stufe, abschnitt, k6Befehl, signal });
  await warteAufNacharbeit(aufbau, { fristS, signal });
  const gezaehlt = await zaehleGenau(aufbau, { stufe, sollKunden: kundenAb + kunden, wann: `nach Teil ${teil}` });
  const { migration } = await leseZeile(aufbau.datenbank, MIGRATION_SQL);
  const datenbankBytes = await mitVerbindung(aufbau.datenbankAlsHermes, groesse);
  return schreibeBestandAbbild(ordner, {
    schreibe: (abbild) => legeAbbildAb(aufbau, { abbild, signal }),
    angaben: { stufe, ...gezaehlt, commit: aufbau.commit, migration, datenbankBytes },
  });
}

function pruefeStufe(stufe) {
  if (!Object.hasOwn(STUFEN, stufe)) throw new Error(`Im Nachbau entstehen nur ${Object.keys(STUFEN).join(", ")}, „${stufe}“ gibt es dort nicht`);
  return stufe;
}

function waehleAbschnitt(stufe, angabe) {
  const teile = teileVon(stufe);
  const abschnitt = teile.find(({ teil }) => String(teil) === angabe);
  if (abschnitt === undefined) throw new Error(`Den Teil „${angabe}“ gibt es nicht, ${stufe} hat die Teile 0 bis ${teile.length - 1}`);
  return abschnitt;
}

async function findeVorigenTeil({ teil }, vorher) {
  if (teil === 0) return undefined;
  if (!vorher) throw new Error(`Teil ${teil} baut auf Teil ${teil - 1} auf, --vorher nennt dessen Ordner nicht. ${AUFRUF}`);
  return findeAbbildIn(vorher).catch((fehler) => {
    throw new Error(`Teil ${teil} baut auf Teil ${teil - 1} auf, dessen Abbild fehlt: ${fehler.message}`, { cause: fehler });
  });
}

function nenneTeile(stufe) {
  const zwischenstand = (teil) => `bestand-${stufe}-teil-${teil}`;
  return teileVon(stufe).map(({ teil }, _stelle, { length }) => ({
    nummer: teil,
    ...(teil > 0 && { vorher: zwischenstand(teil - 1) }),
    ...(teil === length - 1 ? { artefakt: `bestand-${stufe}`, tage: AUFBEWAHRUNG_TAGE } : { artefakt: zwischenstand(teil), tage: ZWISCHENSTAND_TAGE }),
  }));
}

function leseArgumente(argumente) {
  const text = { type: "string" };
  const options = { stufe: text, ziel: text, teile: { type: "boolean" }, teil: { ...text, default: "0" }, vorher: text, [NACHARBEIT_FRIST]: { ...text, default: String(NACHARBEIT_FRIST_S) } };
  const { values, positionals } = parseArgs({ args: argumente, options, allowPositionals: true });
  for (const name of values.teile ? ["stufe"] : ["stufe", "ziel"]) {
    if (!values[name]) throw new Error(`--${name} fehlt. ${AUFRUF}`);
  }
  return { ...values, stufe: pruefeStufe(values.stufe), fristS: leseSekunden(NACHARBEIT_FRIST, values[NACHARBEIT_FRIST]), k6Befehl: positionals.length > 0 ? positionals : ["k6"] };
}

async function baueTeil({ stufe, ziel, teil, vorher, fristS, k6Befehl }, signal) {
  const abschnitt = waehleAbschnitt(stufe, teil);
  const abbild = await findeVorigenTeil(abschnitt, vorher);
  const mitBestand = abbild && { abbild, startabgleichFristS: STARTABGLEICH_FRIST_S };
  const { kunden, anrufe, commit, migration, groesseBytes } = await nurFertigImZiel(ziel, (ordner) =>
    mitAufbau({ verzeichnis: WURZEL, ohneCpuGrenze: true, mailversand: true, ...mitBestand, signal }, (aufbau) => fuelleOrdner(ordner, aufbau, { stufe, abschnitt, k6Befehl, fristS, signal })),
  );
  return `Bestand ${stufe} ist nach Teil ${teil} als Abbild abgelegt: ${kunden} von ${STUFEN[stufe].kunden} Testkunden, ${anrufe} Anrufe, ${groesseBytes} Bytes, Commit ${commit}, Migration ${migration}`;
}

function melde(zeile) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${zeile}\n`);
}

async function main(argumente, signal) {
  try {
    const auftrag = leseArgumente(argumente);
    if (auftrag.teile) {
      console.log(`teile=${JSON.stringify(nenneTeile(auftrag.stufe))}`);
      return;
    }
    const fertig = await baueTeil(auftrag, signal);
    console.log(fertig);
    melde(fertig);
  } catch (fehler) {
    const grund = signal.aborted ? signal.reason : fehler;
    const [ersteZeile] = grund.message.split("\n");
    melde(`Kein Abbild. ${ersteZeile}`);
    throw grund;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Bestand im Nachbau", main);
