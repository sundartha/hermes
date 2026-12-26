import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { argv, env } from "node:process";

import { api } from "../../tools/github.mjs";
import { ART_KURZ, ART_STRESS } from "./arten.mjs";
import { istZahl } from "./messwert.mjs";
import { leseProduktionsStand, vergleicheUmgebungen } from "./umgebungsstand.mjs";

const ERGEBNIS_NAME = "ergebnis.json";
const VERLAUF_NAME = "verlauf.json";
const OHNE_VERLAUFSDATEI = { fehlt: "Der Job hat keinen lesbaren Verlauf abgelegt" };
const NICHT_GEMESSEN = "nicht gemessen";
const PROZENT = 100;
const COMMIT_KURZ = 7;
const SPALTEN = ["Art", "Urteil", "Fehlerquote", "Verlorene Anrufe", "Langsamste Route gegen ihr Budget", "Link"];
const UMGEBUNG_SPALTEN = ["Angabe", "Staging", "Produktion", "Vergleich"];
const MARKDOWN_ZEICHEN = /[\\`*_~<[\]|]/g;
const PROZENT_FORMAT = new Intl.NumberFormat("de-DE", { maximumSignificantDigits: 3 });

const LAUF_ADRESSE = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;

function versuche(wobei, lies, sonst) {
  try {
    return lies();
  } catch (fehler) {
    console.error(`${wobei} nicht lesbar: ${fehler.message}`);
    return sonst;
  }
}

const leseJson = (ordner, datei, sonst) => versuche(datei, () => JSON.parse(readFileSync(join(ordner, datei), "utf8")), sonst);

function leseErgebnisse(ordner) {
  const alle = versuche(ordner, () => readdirSync(ordner, { recursive: true }), []);
  const dateien = alle.filter((datei) => basename(datei) === ERGEBNIS_NAME);
  const abgelegt = dateien.map((datei) => ({ datei, eintrag: leseJson(ordner, datei) })).filter(({ eintrag }) => eintrag);
  return new Map(abgelegt.map(({ datei, eintrag }) => [
    eintrag.art,
    { ...eintrag, verlauf: eintrag.ergebnis && leseJson(ordner, join(dirname(datei), VERLAUF_NAME), OHNE_VERLAUFSDATEI) },
  ]));
}

async function leseGithubJobs() {
  try {
    return (await api(`/actions/runs/${env.GITHUB_RUN_ID}/jobs?per_page=100&filter=latest`)).jobs;
  } catch (fehler) {
    console.error(`Links zu den Jobs fehlen, die Tabelle verlinkt den Lauf: ${fehler.message}`);
    return [];
  }
}

function beurteile(ausgang, abgelegt) {
  if (ausgang === "skipped") return { urteil: "nicht gestartet", gruende: [] };
  if (abgelegt === undefined) return { urteil: "abgebrochen", gruende: ["kein Ergebnis"] };
  if (abgelegt.abbruch !== undefined) return { urteil: "abgebrochen", gruende: [abgelegt.abbruch] };
  const { ergebnis, urteil, verlauf } = abgelegt;
  if (urteil.gruen && ausgang !== "success") {
    return { urteil: "abgebrochen", gruende: ["kein Ergebnis aus diesem Versuch: Der Job endete nicht grün, das abgelegte Ergebnis ist aber grün"] };
  }
  const farbe = urteil.gruen ? "grün" : "rot";
  if (ergebnis.gueltig !== false) return { urteil: farbe, gruende: urteil.gruende, ergebnis, verlauf };
  return { urteil: `${farbe}, aber Messung ungültig`, gruende: [...urteil.gruende, `ungültig: ${ergebnis.grund}`], ergebnis, verlauf };
}

function langsamsteRoute(routen) {
  const gemessen = (routen ?? []).filter(({ istMs, budgetMs }) => istZahl(istMs) && istZahl(budgetMs));
  if (gemessen.length === 0) return NICHT_GEMESSEN;
  const anteil = ({ istMs, budgetMs }) => istMs / budgetMs;
  const route = gemessen.reduce((bisher, weitere) => (anteil(weitere) > anteil(bisher) ? weitere : bisher));
  return `${route.name}: ${Math.round(route.istMs)} von ${route.budgetMs} ms (${Math.round(anteil(route) * PROZENT)} %)`;
}

function kennzahlen({ fehlerquoteProzent, verloreneAnrufe, routen } = {}) {
  return [
    istZahl(fehlerquoteProzent) ? `${PROZENT_FORMAT.format(fehlerquoteProzent)} %` : NICHT_GEMESSEN,
    istZahl(verloreneAnrufe) ? String(verloreneAnrufe) : NICHT_GEMESSEN,
    langsamsteRoute(routen),
  ];
}

const alsText = (text) => String(text).replace(/\s+/g, " ").replace(MARKDOWN_ZEICHEN, String.raw`\$&`);
const tabellenzeile = (zellen) => `| ${zellen.join(" | ")} |`;
const tabelle = (spalten, inhalt) => [spalten, spalten.map(() => "---"), ...inhalt].map(tabellenzeile).join("\n");

function umgebungsTabelle(vergleich) {
  return tabelle(UMGEBUNG_SPALTEN, vergleich.map(({ name, staging, produktion, weichtAb }) => {
    const zellen = [name, staging, produktion].map(alsText);
    return weichtAb ? [...zellen, "weicht ab"].map((zelle) => `**${zelle}**`) : [...zellen, ""];
  }));
}

function linkFuer(art, githubJobs) {
  const job = githubJobs.find(({ name }) => name.endsWith(`(${art})`));
  return job === undefined ? `[Lauf](${LAUF_ADRESSE})` : `[Job](${job.html_url})`;
}

function hinweise(zeilen, kurzGruen) {
  const saetze = [];
  if (!kurzGruen && zeilen.length > 1) saetze.push(`\`${ART_KURZ}\` war nicht grün, deshalb endete die Reihe, und keine weitere Art startete.`);
  if (zeilen.some(({ art, ergebnis }) => art === ART_STRESS && ergebnis)) saetze.push(`Bei \`${ART_STRESS}\` gelten die Zahlen für die erste Stufe, nur die höchste Stufe ohne Engpass im Verlauf gilt für den ganzen Lauf.`);
  return saetze;
}

function verlaufsblock(zeilen) {
  const mitVerlauf = zeilen.filter(({ verlauf }) => verlauf);
  if (mitVerlauf.length === 0) return "";
  const jeArt = mitVerlauf.map(({ art, verlauf: { fehlt, kurzfassung } }) => `- \`${art}\`: ${alsText(fehlt === undefined ? kurzfassung : `Verlauf fehlt: ${fehlt}`)}`);
  return `### Verlauf gegen die letzten Läufe\n\n${jeArt.join("\n")}`;
}

function baueSeite({ zeilen, kurzGruen, githubJobs, vergleich }) {
  const arten = zeilen.map(({ art, urteil, ergebnis }) => [`\`${art}\``, urteil, ...kennzahlen(ergebnis).map(alsText), linkFuer(art, githubJobs)]);
  const gruende = zeilen.flatMap(({ art, gruende: eigene }) => eigene.map((grund) => `- \`${art}\`: ${alsText(grund)}`));
  const bloecke = [`## Ergebnis der Reihe\n\nCommit ${env.GITHUB_SHA.slice(0, COMMIT_KURZ)}`, umgebungsTabelle(vergleich), tabelle(SPALTEN, arten), ...hinweise(zeilen, kurzGruen), gruende.join("\n"), verlaufsblock(zeilen)];
  return `${bloecke.filter(Boolean).join("\n\n")}\n`;
}

const [, , ergebnisOrdner] = argv;
const jobs = JSON.parse(env.JOBS);
const ergebnisse = leseErgebnisse(ergebnisOrdner);
const { arten } = jobs.reihe.outputs;
const zeilen = JSON.parse(arten).map((art) => ({ art, ...beurteile(jobs[art].result, ergebnisse.get(art)) }));
const gemessen = zeilen.filter(({ ergebnis }) => ergebnis).map(({ art }) => ergebnisse.get(art));
const [githubJobs, produktion] = await Promise.all([leseGithubJobs(), leseProduktionsStand(env)]);
const vergleich = vergleicheUmgebungen(gemessen, produktion);
appendFileSync(env.GITHUB_STEP_SUMMARY, baueSeite({ zeilen, kurzGruen: jobs[ART_KURZ].result === "success", githubJobs, vergleich }));
