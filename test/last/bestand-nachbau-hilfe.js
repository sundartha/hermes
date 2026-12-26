import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { dockerMitschrift, echtesDockerMitEingriff, nachbauBisZumEnde } from "./nachbau-hilfe.js";

const PROGRAMM = join(ROOT, "scripts/last/bestand-nachbau.mjs");
const LAST = join(ROOT, "test/last/bestand-last.mjs");
const STARTET_CONTAINER = /^(run|create|start)\b/m;
const STAPELZEILE = /^\s+at .+:\d+:\d+\)?$/m;

export const vorZeit = (spalte, dauer) => `to_char((${spalte}::timestamptz - interval '${dauer}') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
export const KOSTENLAUF_NIMMT_DEN_ANRUF_SOFORT = `UPDATE call SET answered_at = ${vorZeit("answered_at", "3 minutes")}, ended_at = ${vorZeit("ended_at", "3 minutes")} WHERE elevenlabs_conversation_id IS NOT NULL`;

export function mailSql({ kunde, spalten = "freigegeben_at", werte = "NULL", anzahl = 1 }) {
  return `INSERT INTO kundenmail (anlass, tenant_id, abo_kennung, sprache, vertragsschluss_at, angelegt_at, zustellung_ab, ${spalten})
    SELECT 'willkommen', 'bestand-${kunde}', 'abo-${kunde}-' || n, 'de', now(), now(), '2100-01-01', ${werte} FROM generate_series(1, ${anzahl}) n`;
}

export async function starteBestand(t, { stufe = "S1", auftrag = {}, schalter = [], docker = echtesDockerMitEingriff(t) } = {}) {
  const ordner = neuerTempOrdner();
  const [ziel, beobachtungsDatei, zusammenfassung] = ["ziel", "beobachtung.json", "zusammenfassung.md"].map((name) => join(ordner, name));
  const k6Befehl = [process.execPath, LAST, beobachtungsDatei, JSON.stringify(auftrag)];
  const lauf = await nachbauBisZumEnde(t, ["--stufe", stufe, "--ziel", ziel, ...schalter, "--", ...k6Befehl], { pfad: docker.pfad, programm: PROGRAMM, umgebung: { GITHUB_STEP_SUMMARY: zusammenfassung } });
  assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr, auch keinen gestoppten");
  assert.deepEqual(lauf.uebrigeProzesse, [], "kein Prozess des Aufbaus läuft weiter");
  return {
    ...lauf,
    ziel,
    beobachtung: existsSync(beobachtungsDatei) ? JSON.parse(readFileSync(beobachtungsDatei, "utf8")) : undefined,
    zusammenfassung: existsSync(zusammenfassung) ? readFileSync(zusammenfassung, "utf8") : "",
  };
}

export async function baueBestand(t, angaben) {
  const lauf = await starteBestand(t, angaben);
  assert.ok(lauf.beobachtung, `das Programm startet Hermes und danach die Last, endete aber vorher mit ${lauf.status}:\n${lauf.ausgabe}`);
  return lauf;
}

export function pruefeOhneAbbild({ ziel }) {
  assert.deepEqual(existsSync(ziel) ? readdirSync(ziel) : [], [], "im Zielordner liegt kein Abbild und keine Beschreibung");
}

export async function pruefeEndeVorDemErstenContainer(t, { argumente, nennt }) {
  const { pfad, aufrufe } = dockerMitschrift();
  const ziel = join(neuerTempOrdner(), "ziel");
  const lauf = await nachbauBisZumEnde(t, [...argumente, "--ziel", ziel], { pfad, programm: PROGRAMM });
  assert.notEqual(lauf.status, 0);
  assert.doesNotMatch(lauf.ausgabe, STAPELZEILE, "die Meldung ist ein Satz und kein Absturz");
  assert.match(lauf.ausgabe, nennt, "die Meldung nennt den Grund");
  assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  pruefeOhneAbbild({ ziel });
}
