#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { STATUS_PATH } from "../src/begriffe/betriebswege.ts";
import { ANRUFE_KOPF } from "../src/betrieb/routen/intern-status.ts";

const EXIT_GLEICH = 0;
const EXIT_ABWEICHUNG = 1;
const EXIT_UNVOLLSTAENDIG = 2;
const STANDARD_FRIST_MS = 10000;
const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const FEHLT = "fehlt";
const SEITEN = ["links", "rechts"];
const TELEFONNUMMER = /\+\d[\d ()-]{5,}\d/g;
export function vergleiche(links, rechts) {
  const felder = [...new Set([...Object.keys(links), ...Object.keys(rechts)])];
  const abweichungen = [];
  for (const feld of felder) {
    const linker = Object.hasOwn(links, feld) ? links[feld] : FEHLT;
    const rechter = Object.hasOwn(rechts, feld) ? rechts[feld] : FEHLT;
    if (JSON.stringify(linker) !== JSON.stringify(rechter)) abweichungen.push({ feld, links: linker, rechts: rechter });
  }
  return abweichungen;
}

function istAngabe(wert) {
  return typeof wert === "string" && wert !== "";
}

function einstellung(eingabe, seite) {
  const angaben = eingabe[seite] ?? {};
  if (!istAngabe(angaben.basis)) return { fehler: `${seite}.basis fehlt` };
  if (!istAngabe(angaben.statusToken)) return { fehler: `${seite}.statusToken fehlt` };
  return { basis: angaben.basis.replace(/\/+$/, ""), token: angaben.statusToken };
}

async function lese({ basis, token }, fristMs) {
  let antwort;
  try {
    antwort = await fetch(`${basis}${STATUS_PATH}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(fristMs),
    });
  } catch {
    return { fehler: `nicht erreichbar innerhalb von ${fristMs} ms` };
  }
  if (antwort.status !== HTTP_OK && antwort.status !== HTTP_SERVICE_UNAVAILABLE) return { fehler: `Antwort ${antwort.status}` };
  try {
    return { werte: { ...(await antwort.json()), anrufe: antwort.headers.get(ANRUFE_KOPF) ?? FEHLT } };
  } catch {
    return { fehler: `Antwort ${antwort.status} ohne lesbaren Inhalt` };
  }
}

function anzeige(wert) {
  return typeof wert === "string" ? wert : JSON.stringify(wert);
}

function maskiere(text, tokens) {
  let ergebnis = text.replace(TELEFONNUMMER, "<nummer>");
  for (const token of tokens) ergebnis = ergebnis.replaceAll(token, "<geheim>");
  return ergebnis;
}

function abweichungsZeile(abweichung) {
  return `${abweichung.feld}: links=${anzeige(abweichung.links)} rechts=${anzeige(abweichung.rechts)}`;
}

function bericht(gelesen) {
  const abweichungen = vergleiche(gelesen[0].werte, gelesen[1].werte);
  const gleich = abweichungen.length === 0;
  const zeilen = gleich ? ["keine Abweichung"] : abweichungen.map(abweichungsZeile);
  return { status: gleich ? EXIT_GLEICH : EXIT_ABWEICHUNG, stdout: zeilen.join("\n"), stderr: "" };
}

function unvollstaendig(zeilen, maske) {
  return { status: EXIT_UNVOLLSTAENDIG, stderr: maske(zeilen.join("\n")), stdout: "" };
}

export async function vergleicheUmgebungen(eingabe) {
  const fristMs = Number(eingabe.fristMs) || STANDARD_FRIST_MS;
  const einstellungen = Object.fromEntries(SEITEN.map((seite) => [seite, einstellung(eingabe, seite)]));
  const tokens = Object.values(einstellungen).flatMap((angabe) => (angabe.token ? [angabe.token] : []));
  const maske = (text) => maskiere(text, tokens);
  const fehler = SEITEN.filter((seite) => einstellungen[seite].fehler).map((seite) => `${seite}: ${einstellungen[seite].fehler}`);
  if (fehler.length > 0) return unvollstaendig(fehler, maske);
  const gelesen = await Promise.all(SEITEN.map((seite) => lese(einstellungen[seite], fristMs)));
  const lesefehler = SEITEN.flatMap((seite, i) => (gelesen[i].fehler ? [`${seite}: ${gelesen[i].fehler}`] : []));
  if (lesefehler.length > 0) return unvollstaendig(lesefehler, maske);
  const ergebnis = bericht(gelesen);
  return { ...ergebnis, stdout: maske(ergebnis.stdout) };
}

async function leseEingabe() {
  const stuecke = [];
  for await (const stueck of process.stdin) stuecke.push(stueck);
  try {
    const eingabe = JSON.parse(Buffer.concat(stuecke).toString("utf8"));
    return eingabe !== null && typeof eingabe === "object" ? eingabe : {};
  } catch {
    return {};
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ergebnis = await vergleicheUmgebungen(await leseEingabe());
  if (ergebnis.stdout) console.log(ergebnis.stdout);
  if (ergebnis.stderr) console.error(ergebnis.stderr);
  process.exitCode = ergebnis.status;
}
