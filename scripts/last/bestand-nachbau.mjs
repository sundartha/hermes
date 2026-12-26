import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { mitVerbindung } from "../../test/gemeinsam/echtes-postgres.js";
import { ERSATZ_WERTE_BESTAND } from "./arten.mjs";
import { nurFertigImZiel, schreibeBestandAbbild } from "./bestand-abbild.mjs";
import { zaehleBestand } from "./bestand-datenbank.mjs";
import { sollAnrufe, STUFEN, teileVon } from "./bestand-stufen.mjs";
import { laufeMitDateien } from "./lauf.mjs";
import { legeAbbildAb, leseSekunden, mitAufbau, pruefeObAllesLaeuft, starteAlsProgramm } from "./nachbau.mjs";
import { stelleErsatzEin } from "./staging.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const STUFE_IN_EINEM_TEIL = "S1";
const NUR_AUSGEHEND = Object.freeze({ eingehendProzent: 0 });
const NACHARBEIT_FRIST = "nacharbeit-frist-s";
const NACHARBEIT_FRIST_S = 720;
const NACHARBEIT_TAKT_MS = 5000;
const MS_JE_SEKUNDE = 1000;
const AUFRUF = "Aufruf: bestand-nachbau.mjs --stufe S1 --ziel <Ordner> [--nacharbeit-frist-s <Sekunden>] [-- <k6-Befehl>]";
const MIGRATION_SQL = "SELECT max(name) AS migration FROM schema_migrations";
const OFFENE_ARBEIT_SQL = `SELECT
  (SELECT count(*)::int FROM call WHERE status = 'active') AS "laufende Anrufe",
  (SELECT count(*)::int FROM call WHERE auswertung = 'offen') AS "Anrufe mit offener Auswertung",
  (SELECT count(*)::int FROM anruf_frist) AS "Zeilen in anruf_frist",
  (SELECT count(*)::int FROM leitung_auflegen) AS "Zeilen in leitung_auflegen",
  (SELECT count(*)::int FROM call WHERE status <> 'active'
    AND NOT EXISTS (SELECT 1 FROM anruf_kosten WHERE call_id = call.id AND NOT elevenlabs_loeschen_offen)) AS "beendete Anrufe ohne fertigen Beleg in anruf_kosten",
  (SELECT count(*)::int FROM kundenmail WHERE freigegeben_at IS NOT NULL AND versendet_at IS NULL AND entfallen_at IS NULL) AS "Kundenmails ohne Versand"`;

async function leseZeile(datenbank, sql) {
  const { rows } = await mitVerbindung(datenbank, (verbindung) => verbindung.query(sql));
  return rows[0];
}

async function legeKundenAn({ hermes, ersatz, ersatzZugang, teile }, { stufe, k6Befehl, signal }) {
  const [{ teil, kundenAb, kunden }] = teileVon(stufe);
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

async function zaehleVollstaendig({ datenbankAlsHermes }, stufe) {
  const { kunden, ohneAnruf, anrufe } = await mitVerbindung(datenbankAlsHermes, zaehleBestand);
  const soll = { kunden: STUFEN[stufe].kunden, anrufe: sollAnrufe(stufe, 0, 0) };
  if (kunden !== soll.kunden || ohneAnruf !== 0 || anrufe !== soll.anrufe) {
    throw new Error(`Der Bestand ${stufe} ist unvollständig: ${kunden} von ${soll.kunden} Testkunden, davon ${ohneAnruf} ohne Anruf, ${anrufe} von ${soll.anrufe} Anrufen`);
  }
  return { kunden, anrufe };
}

async function fuelleOrdner(ordner, aufbau, { stufe, k6Befehl, fristS, signal }) {
  await legeKundenAn(aufbau, { stufe, k6Befehl, signal });
  await warteAufNacharbeit(aufbau, { fristS, signal });
  const gezaehlt = await zaehleVollstaendig(aufbau, stufe);
  const { migration } = await leseZeile(aufbau.datenbank, MIGRATION_SQL);
  return schreibeBestandAbbild(ordner, {
    schreibe: (abbild) => legeAbbildAb(aufbau, { abbild, signal }),
    angaben: { stufe, ...gezaehlt, commit: aufbau.commit, migration },
  });
}

function leseArgumente(argumente) {
  const text = { type: "string" };
  const options = { stufe: text, ziel: text, [NACHARBEIT_FRIST]: { ...text, default: String(NACHARBEIT_FRIST_S) } };
  const { values, positionals } = parseArgs({ args: argumente, options, allowPositionals: true });
  for (const name of ["stufe", "ziel"]) {
    if (!values[name]) throw new Error(`--${name} fehlt. ${AUFRUF}`);
  }
  if (values.stufe !== STUFE_IN_EINEM_TEIL) throw new Error(`Im Nachbau entsteht nur der Bestand ${STUFE_IN_EINEM_TEIL}, „${values.stufe}“ gibt es dort nicht`);
  return { stufe: values.stufe, ziel: values.ziel, fristS: leseSekunden(NACHARBEIT_FRIST, values[NACHARBEIT_FRIST]), k6Befehl: positionals.length > 0 ? positionals : ["k6"] };
}

function melde(zeile) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${zeile}\n`);
}

async function main(argumente, signal) {
  try {
    const { ziel, ...auftrag } = leseArgumente(argumente);
    const { stufe, kunden, anrufe, commit, migration, groesseBytes } = await nurFertigImZiel(ziel, (ordner) =>
      mitAufbau({ verzeichnis: WURZEL, ohneCpuGrenze: true, mailversand: true, signal }, (aufbau) => fuelleOrdner(ordner, aufbau, { ...auftrag, signal })),
    );
    const fertig = `Bestand ${stufe} ist als Abbild abgelegt: ${kunden} Testkunden, ${anrufe} Anrufe, ${groesseBytes} Bytes, Commit ${commit}, Migration ${migration}`;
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
