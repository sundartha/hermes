import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { echtesDockerMitEingriff, nachbauBisZumEnde } from "./nachbau-hilfe.js";

export const PROGRAMM = join(ROOT, "scripts/last/bestand-nachbau.mjs");
const LAST = join(ROOT, "test/last/bestand-last.mjs");

export async function baueBestand(t, { auftrag = {}, schalter = [], docker = echtesDockerMitEingriff(t) } = {}) {
  const ordner = neuerTempOrdner();
  const [ziel, beobachtungsDatei, zusammenfassung] = ["ziel", "beobachtung.json", "zusammenfassung.md"].map((name) => join(ordner, name));
  const k6Befehl = [process.execPath, LAST, beobachtungsDatei, JSON.stringify(auftrag)];
  const lauf = await nachbauBisZumEnde(t, ["--stufe", "S1", "--ziel", ziel, ...schalter, "--", ...k6Befehl], { pfad: docker.pfad, programm: PROGRAMM, umgebung: { GITHUB_STEP_SUMMARY: zusammenfassung } });
  assert.ok(existsSync(beobachtungsDatei), `das Programm startet Hermes und danach die Last, endete aber vorher mit ${lauf.status}:\n${lauf.ausgabe}`);
  assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr, auch keinen gestoppten");
  assert.deepEqual(lauf.uebrigeProzesse, [], "kein Prozess des Aufbaus läuft weiter");
  return {
    ...lauf,
    ziel,
    beobachtung: JSON.parse(readFileSync(beobachtungsDatei, "utf8")),
    zusammenfassung: existsSync(zusammenfassung) ? readFileSync(zusammenfassung, "utf8") : "",
  };
}

export function pruefeOhneAbbild({ ziel }) {
  assert.deepEqual(existsSync(ziel) ? readdirSync(ziel) : [], [], "im Zielordner liegt kein Abbild und keine Beschreibung");
}
