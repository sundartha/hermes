#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { besesseneFeldNamen, eintraegeAus, kuerzeText, vergleicheBesitz, wertAnPfad } from "./lib/elevenlabs-besitz.mjs";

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
const SPRACHE_PFAD = "conversation_config.agent.language";
const SPRACH_PRESETS_PFAD = "conversation_config.language_presets";
const WIE_VORLAGE = "wie Vorlage";
const VERBORGEN = "<verborgen>";
const VERBORGENE_FELDER = new Set(["werkzeug_api_header"]);
const OHNE_AGENTEN = "Agent-Felder nicht verglichen: links.agentId und rechts.agentId fehlen";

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

export function vorlagenUrteil({ abweichungen, verletzungen, nichtPruefbar, fehler }) {
  if (abweichungen.length > 0 || verletzungen.length > 0) return "ja";
  return nichtPruefbar.length > 0 || fehler.length > 0 ? "nicht pruefbar" : "nein";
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

function agentAngaben(eingabe) {
  const ids = SEITEN.map((seite) => eingabe[seite]?.agentId);
  const gewuenscht = ids.some(istAngabe);
  const ohneId = gewuenscht ? SEITEN.filter((seite) => !istAngabe(eingabe[seite]?.agentId)) : [];
  return { ids, gewuenscht, fehler: ohneId.map((seite) => `${seite}: ${seite}.agentId fehlt`) };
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

function sprachliste(live) {
  const sprachen = eintraegeAus(wertAnPfad(live, SPRACH_PRESETS_PFAD).wert).map(([name]) => name);
  const haupt = wertAnPfad(live, SPRACHE_PFAD);
  if (haupt.gefunden) sprachen.push(haupt.wert);
  return [...new Set(sprachen)].sort();
}

function feldText(abweichung, maske) {
  if (VERBORGENE_FELDER.has(abweichung.feld)) return VERBORGEN;
  if (!abweichung.ist.vorhanden) return FEHLT;
  return kuerzeText(maske(JSON.stringify(abweichung.ist.wert)));
}

function agentBild({ vorlage, live, maske }) {
  const befund = vergleicheBesitz({ vorlage, live });
  const werte = {
    sprachliste: sprachliste(live),
    ...Object.fromEntries(besesseneFeldNamen(vorlage).map((feld) => [`besitz.${feld}`, WIE_VORLAGE])),
    verbote: befund.verletzungen,
    nicht_pruefbar: [...befund.nichtPruefbar, ...befund.fehler],
  };
  const texte = {};
  for (const abweichung of befund.abweichungen) {
    werte[`besitz.${abweichung.feld}`] = abweichung.ist;
    texte[`besitz.${abweichung.feld}`] = feldText(abweichung, maske);
  }
  return { werte, texte, urteil: vorlagenUrteil(befund), version: live.version_id ?? FEHLT };
}

async function agentenZugang(tokens) {
  const anbieter = await import("./lib/elevenlabs-agent-lesen.mjs");
  const maske = (text) => anbieter.ohneSchluessel(maskiere(text, tokens));
  const lies = async (agentId, fristMs) => {
    try {
      const live = await anbieter.holeLiveAgenten(agentId, fristMs);
      return agentBild({ vorlage: anbieter.ladeVorlage(), live, maske });
    } catch (err) {
      return { fehler: `Agent nicht lesbar: ${err.message}` };
    }
  };
  return { maske, lies, schluesselGrund: anbieter.schluesselFehlt() };
}

async function leseSeite({ angabe, agentId, fristMs, agenten }) {
  const zustand = await lese(angabe, fristMs);
  if (zustand.fehler || !agenten) return zustand;
  const agent = await agenten.lies(agentId, fristMs);
  if (agent.fehler) return agent;
  return { ...agent, werte: { ...zustand.werte, ...agent.werte } };
}

function abweichungsZeile(abweichung, gelesen) {
  const [links, rechts] = SEITEN.map((seite, i) => gelesen[i].texte?.[abweichung.feld] ?? anzeige(abweichung[seite]));
  return `${abweichung.feld}: links=${links} rechts=${rechts}`;
}

function bericht(gelesen, mitAgenten) {
  const abweichungen = vergleiche(gelesen[0].werte, gelesen[1].werte);
  const gleich = abweichungen.length === 0;
  const zeilen = gleich ? ["keine Abweichung"] : abweichungen.map((abweichung) => abweichungsZeile(abweichung, gelesen));
  if (mitAgenten) {
    zeilen.push(...SEITEN.map((seite, i) => `${seite}: weicht von der Repo-Vorlage ab: ${gelesen[i].urteil}`));
    zeilen.push(...SEITEN.map((seite, i) => `${seite}: begruessungsversion: ${gelesen[i].version}`));
  }
  return { status: gleich ? EXIT_GLEICH : EXIT_ABWEICHUNG, stdout: zeilen.join("\n"), stderr: mitAgenten ? "" : OHNE_AGENTEN };
}

function unvollstaendig(zeilen, maske) {
  return { status: EXIT_UNVOLLSTAENDIG, stderr: maske(zeilen.join("\n")), stdout: "" };
}

export async function vergleicheUmgebungen(eingabe) {
  const fristMs = Number(eingabe.fristMs) || STANDARD_FRIST_MS;
  const einstellungen = Object.fromEntries(SEITEN.map((seite) => [seite, einstellung(eingabe, seite)]));
  const tokens = Object.values(einstellungen).flatMap((angabe) => (angabe.token ? [angabe.token] : []));
  const { ids, gewuenscht, fehler: agentFehler } = agentAngaben(eingabe);
  const nurTokens = (text) => maskiere(text, tokens);
  const fehler = SEITEN.filter((seite) => einstellungen[seite].fehler).map((seite) => `${seite}: ${einstellungen[seite].fehler}`);
  if (fehler.length + agentFehler.length > 0) return unvollstaendig([...fehler, ...agentFehler], nurTokens);
  const agenten = gewuenscht ? await agentenZugang(tokens) : null;
  const maske = agenten?.maske ?? nurTokens;
  if (agenten?.schluesselGrund) return unvollstaendig(SEITEN.map((seite) => `${seite}: ${agenten.schluesselGrund}`), maske);
  const gelesen = await Promise.all(
    SEITEN.map((seite, i) => leseSeite({ angabe: einstellungen[seite], agentId: ids[i], fristMs, agenten })),
  );
  const lesefehler = SEITEN.flatMap((seite, i) => (gelesen[i].fehler ? [`${seite}: ${gelesen[i].fehler}`] : []));
  if (lesefehler.length > 0) return unvollstaendig(lesefehler, maske);
  const ergebnis = bericht(gelesen, gewuenscht);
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
