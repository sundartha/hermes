#!/usr/bin/env node
import { pathToFileURL } from "node:url";

const EXIT_GLEICH = 0;
const EXIT_ABWEICHUNG = 1;
const EXIT_UNVOLLSTAENDIG = 2;
const STANDARD_FRIST_MS = 10000;
const STATUS_PFAD = "/intern/status";
const ANRUFE_KOPF = "x-hermes-anrufe";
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

function einstellung(eingabe, seite) {
  const angaben = eingabe[seite] ?? {};
  if (typeof angaben.basis !== "string" || angaben.basis === "") return { fehler: `${seite}.basis fehlt` };
  if (typeof angaben.statusToken !== "string" || angaben.statusToken === "") return { fehler: `${seite}.statusToken fehlt` };
  return { basis: angaben.basis.replace(/\/+$/, ""), token: angaben.statusToken };
}

async function lese({ basis, token }, fristMs) {
  let antwort;
  try {
    antwort = await fetch(`${basis}${STATUS_PFAD}`, {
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

export async function vergleicheUmgebungen(eingabe) {
  const fristMs = Number(eingabe.fristMs) || STANDARD_FRIST_MS;
  const einstellungen = Object.fromEntries(SEITEN.map((seite) => [seite, einstellung(eingabe, seite)]));
  const tokens = Object.values(einstellungen).flatMap((angabe) => (angabe.token ? [angabe.token] : []));
  const fehler = SEITEN.filter((seite) => einstellungen[seite].fehler).map((seite) => `${seite}: ${einstellungen[seite].fehler}`);
  if (fehler.length > 0) return { status: EXIT_UNVOLLSTAENDIG, stderr: maskiere(fehler.join("\n"), tokens), stdout: "" };
  const gelesen = await Promise.all(SEITEN.map((seite) => lese(einstellungen[seite], fristMs)));
  const lesefehler = SEITEN.flatMap((seite, i) => (gelesen[i].fehler ? [`${seite}: ${gelesen[i].fehler}`] : []));
  if (lesefehler.length > 0) return { status: EXIT_UNVOLLSTAENDIG, stderr: maskiere(lesefehler.join("\n"), tokens), stdout: "" };
  const abweichungen = vergleiche(gelesen[0].werte, gelesen[1].werte);
  if (abweichungen.length === 0) return { status: EXIT_GLEICH, stdout: "keine Abweichung", stderr: "" };
  const zeilen = abweichungen.map((abweichung) => `${abweichung.feld}: links=${anzeige(abweichung.links)} rechts=${anzeige(abweichung.rechts)}`);
  return { status: EXIT_ABWEICHUNG, stdout: maskiere(zeilen.join("\n"), tokens), stderr: "" };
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
