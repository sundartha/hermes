import { readFileSync } from "node:fs";

import { parse } from "yaml";

import { MINUTEN_LESEN_FRIST_MS, MINUTEN_WACHE_TAKT_MS } from "../../src/begriffe/anrufe.ts";
import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { rohwerteSafety } from "../../src/konfiguration/rohwerte-safety.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { AUSGEHEND_JE_KUNDE } from "../../src/store/leitungsplaetze.js";
import { GRENZ_PLATZ_BEDARF, GRENZEN, INSTANZEN_MINDESTENS, KUNDEN_GRENZEN, RESTMINUTEN, vorabAnrufe } from "./arten.mjs";
import { leseHoechstwert, leseZunahme } from "./metrik.mjs";
import { bewerteLauf } from "./schwellen.mjs";
import { abbruch } from "./ziel.mjs";

const OHNE_WERT = "–";
const BLUEPRINT = new URL("../../render.yaml", import.meta.url);
const ANBIETER = Object.freeze(["ELEVENLABS", "TELNYX"]);
const SPALTEN = Object.freeze(["Kunde", "Grenze", "Grenzwert", "Versuche", "zugelassen", "abgewiesen", "Dubletten", "ohne klare Antwort", "angelegt", "Instanzen"]);

const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const MINDEST_REST_S = (RESTMINUTEN.gespraeche + 1) * SEKUNDEN_JE_MINUTE;
const RUNDE_METRIK = "hermes_deadline_round_max_milliseconds";
const VERSAEUMT_METRIK = "hermes_call_deadline_missed_total";

function produktionsWerte() {
  const einstellungen = parse(readFileSync(BLUEPRINT, "utf8")).services.flatMap((dienst) => dienst.envVars ?? []);
  const env = Object.fromEntries(einstellungen.map(({ key, value }) => [key, value]));
  const umgebung = umgebungMit([], env);
  const { maxCallsPerHour, perTargetWindowMs } = rohwerteSafety(env, umgebung);
  return Object.entries({
    MAX_CALLS_PER_HOUR: maxCallsPerHour,
    PER_TARGET_WINDOW_MS: perTargetWindowMs,
    MINUTEN_STARTER: minutenJeTarif(env, umgebung).starter,
  });
}

function pruefeZielGrenzeUnterStundenlimit(grenzwerte) {
  const zielGrenze = grenzwerte[ZIEL_GRENZE];
  if (!(zielGrenze > 0 && zielGrenze < grenzwerte.MAX_CALLS_PER_HOUR)) {
    abbruch(`${ZIEL_GRENZE} ist ${zielGrenze ?? "nicht genannt"}, soll über 0 und unter MAX_CALLS_PER_HOUR liegen`);
  }
}

export function pruefeGrenzwerte(grenzwerte) {
  for (const [name, soll] of produktionsWerte()) {
    const ist = grenzwerte?.[name];
    if (ist === undefined || ist !== soll) abbruch(`${name} ist ${ist ?? "nicht genannt"}, soll ${soll}`);
  }
  pruefeZielGrenzeUnterStundenlimit(grenzwerte);
  if (!(grenzwerte.FRISTEN_TAKT_MS > 0)) abbruch("FRISTEN_TAKT_MS ist nicht genannt");
  pruefePlaetze(grenzwerte);
  return grenzwerte;
}

function pruefePlaetze(grenzwerte) {
  for (const anbieter of ANBIETER) {
    const plaetze = grenzwerte[`${anbieter}_PLAETZE`];
    const reserve = grenzwerte[`${anbieter}_PLAETZE_RESERVE`];
    if (!(plaetze - reserve >= GRENZ_PLATZ_BEDARF)) {
      abbruch(`${anbieter}_PLAETZE ${plaetze ?? "nicht genannt"} abzüglich Reserve ${reserve ?? "nicht genannt"} unter dem Bedarf ${GRENZ_PLATZ_BEDARF}`);
    }
  }
}

function jeGrund(belege) {
  const anzahl = new Map();
  for (const { grund } of belege) anzahl.set(grund, (anzahl.get(grund) ?? 0) + 1);
  return anzahl;
}

const alsText = (anzahl) => [...anzahl].map(([grund, menge]) => `${grund} ${menge}`).join(", ") || OHNE_WERT;

function mitWerten(grenzwerte) {
  return GRENZEN.map((grenze) => ({
    ...grenze,
    wert: grenze.einstellung === undefined ? AUSGEHEND_JE_KUNDE : grenzwerte[grenze.einstellung],
    vorab: vorabAnrufe(grenze, grenzwerte),
  }));
}

function zaehleKunde(grenze, kunde, belege) {
  const eigene = belege.filter((beleg) => beleg.kunde === kunde);
  const versuche = eigene.filter((beleg) => beleg.ausgang !== undefined);
  const mit = (ausgang) => versuche.filter((beleg) => beleg.ausgang === ausgang);
  return {
    grenze,
    kunde,
    belege: versuche,
    versuche: versuche.length,
    zugelassen: mit("zugelassen").length,
    abgewiesen: jeGrund(mit("abgewiesen")),
    dubletten: mit("dublette").length,
    offen: mit("offen").length,
    instanzNamen: versuche.filter((beleg) => beleg.runde === 1).map((beleg) => beleg.instanz).filter(Boolean),
    angelegt: eigene.find((beleg) => beleg.angelegt !== undefined)?.angelegt,
  };
}

function haeltRunde(grenze, belege, { versuche, zugelassen }) {
  const neue = belege.filter((beleg) => beleg.ausgang === "zugelassen").map((beleg) => beleg.anruf);
  const abgewiesen = (beleg) => beleg.ausgang === "abgewiesen" && beleg.grund === grenze.grund;
  const dubletteDesNeuen = (beleg) => grenze.eineNummer === true && beleg.ausgang === "dublette" && neue.includes(beleg.anruf);
  return (
    belege.length === versuche &&
    neue.length === zugelassen &&
    belege.every((beleg) => beleg.ausgang === "zugelassen" || abgewiesen(beleg) || dubletteDesNeuen(beleg))
  );
}

function haeltGrenze({ grenze, belege, zugelassen, angelegt }) {
  const inRunde = (runde) => belege.filter((beleg) => beleg.runde === runde);
  const stoesse = [...Array(grenze.stoesse).keys()].map((stoss) => stoss + 1);
  return (
    haeltRunde(grenze, inRunde(0), { versuche: grenze.vorab, zugelassen: grenze.vorab }) &&
    stoesse.every((runde) => haeltRunde(grenze, inRunde(runde), { versuche: grenze.versuche, zugelassen: runde === 1 ? grenze.wert - grenze.vorab : 0 })) &&
    angelegt === zugelassen
  );
}

function instanzenJeGrenze(grenzen, kunden) {
  return new Map(
    grenzen.map((grenze) => [grenze, new Set(kunden.filter((kunde) => kunde.grenze === grenze).flatMap((kunde) => kunde.instanzNamen)).size]),
  );
}

function zeile({ grenze, kunde, versuche, zugelassen, abgewiesen, dubletten, offen, angelegt }, instanzen) {
  return `| ${[kunde, grenze.name, grenze.wert, versuche, zugelassen, alsText(abgewiesen), dubletten, offen, angelegt ?? OHNE_WERT, instanzen.get(grenze)].join(" | ")} |`;
}

function werteTabelle(grenzwerte) {
  return ["## Wirksame Grenzwerte", "", "| Einstellung | Wert |", "|---|---|", ...Object.entries(grenzwerte).map(([name, wert]) => `| ${name} | ${wert} |`)];
}

export async function leseFristenMesswerte(zugang, fensterS) {
  try {
    const [rundeMs, versaeumt] = await Promise.all([
      leseHoechstwert(zugang, RUNDE_METRIK, fensterS),
      leseZunahme(zugang, VERSAEUMT_METRIK, fensterS),
    ]);
    return { rundeMs, versaeumt: Math.round(versaeumt) };
  } catch (fehler) {
    return { fehler: fehler.message };
  }
}

function schrankeS({ FRISTEN_TAKT_MS }) {
  const jeGespraechMs = MINUTEN_WACHE_TAKT_MS + MINUTEN_LESEN_FRIST_MS + FRISTEN_TAKT_MS;
  return (RESTMINUTEN.gespraeche * jeGespraechMs) / MS_JE_SEKUNDE;
}

function zaehleRestminuten(kunde, belege, schranke) {
  const eigene = belege.filter((beleg) => beleg.kunde === kunde);
  const rest = eigene.find((beleg) => beleg.rest !== undefined)?.rest;
  const gespraeche = eigene.filter((beleg) => beleg.beginn !== undefined);
  const zugleich =
    gespraeche.length === RESTMINUTEN.gespraeche &&
    Math.max(...gespraeche.map((beleg) => beleg.beginn)) < Math.min(...gespraeche.map((beleg) => beleg.ende));
  const verbraucht = Math.round(gespraeche.reduce((summe, beleg) => summe + beleg.ende - beleg.beginn, 0) / MS_JE_SEKUNDE);
  const ueberziehung = rest === undefined ? undefined : verbraucht - rest;
  return { kunde, rest, verbraucht, ueberziehung, schranke, zugleich };
}

function restminutenGrund({ kunde, rest, ueberziehung, schranke, zugleich }) {
  if (rest < MINDEST_REST_S) return `minuten_vorverbrauch:${kunde}`;
  const geprueft = zugleich && ueberziehung > 0;
  return geprueft && ueberziehung < schranke ? undefined : `minuten:${kunde}`;
}

function restminutenTabelle(zeilen, grenzwerte) {
  return [
    "## Restminuten",
    "",
    "| Kunde | Rest in s | verbraucht in s | Überziehung in s | Schranke in s |",
    "|---|---|---|---|---|",
    ...zeilen.map(({ kunde, rest, verbraucht, ueberziehung, schranke }) => `| ${[kunde, rest ?? OHNE_WERT, verbraucht, ueberziehung ?? OHNE_WERT, schranke].join(" | ")} |`),
    "",
    `- Gespräche gleichzeitig je Kunde: ${RESTMINUTEN.gespraeche}`,
    `- Abstand der Minuten-Prüfungen (MINUTEN_WACHE_TAKT_MS): ${MINUTEN_WACHE_TAKT_MS} ms`,
    `- Lesefrist (MINUTEN_LESEN_FRIST_MS): ${MINUTEN_LESEN_FRIST_MS} ms`,
    `- Lease (FRISTEN_TAKT_MS): ${grenzwerte.FRISTEN_TAKT_MS} ms`,
  ];
}

function fristenBericht({ rundeMs, versaeumt, fehler }, { FRISTEN_TAKT_MS }) {
  if (fehler !== undefined) return [`Fristen-Runde und ${VERSAEUMT_METRIK} nicht lesbar: ${fehler}`];
  const zeilen = [`- Längste Fristen-Runde (${RUNDE_METRIK}): ${rundeMs} ms`, `- Zunahme ${VERSAEUMT_METRIK} im Lauf: ${versaeumt}`];
  if (rundeMs >= FRISTEN_TAKT_MS) zeilen.push("- Die längste Runde ist nicht kürzer als der Takt: Die Schranke ist für diesen Lauf nicht hergeleitet.");
  return zeilen;
}

function bericht({ kunden, instanzen, normale, grenzwerte, restminuten, messwerte }) {
  return [
    "## Grenzen je Kunde",
    "",
    `| ${SPALTEN.join(" | ")} |`,
    `|${SPALTEN.map(() => "---").join("|")}|`,
    ...kunden.map((kunde) => zeile(kunde, instanzen)),
    "",
    `Normale Kunden, abgewiesen wegen einer Grenze je Kunde: ${alsText(normale)}`,
    "",
    ...restminutenTabelle(restminuten, grenzwerte),
    ...fristenBericht(messwerte, grenzwerte),
    "",
    ...werteTabelle(grenzwerte),
  ].join("\n");
}

export function bewerteGrenzen(ergebnis, grenzwerte, messwerte) {
  const belege = ergebnis.grenzBelege ?? [];
  const grenzen = mitWerten(grenzwerte);
  const kunden = grenzen.flatMap((grenze) =>
    [...Array(grenze.kunden).keys()].map((nummer) => zaehleKunde(grenze, `${grenze.szenario}-${nummer}`, belege)),
  );
  const normale = jeGrund(belege.filter((beleg) => beleg.gruppe === "normal" && KUNDEN_GRENZEN.includes(beleg.grund)));
  const instanzen = instanzenJeGrenze(grenzen, kunden);
  const restminuten = [...Array(RESTMINUTEN.kunden).keys()].map((nummer) =>
    zaehleRestminuten(`${RESTMINUTEN.szenario}-${nummer}`, belege, schrankeS(grenzwerte)),
  );
  const gruende = [
    ...bewerteLauf(ergebnis).gruende,
    ...kunden.filter((kunde) => !haeltGrenze(kunde)).map(({ grenze, kunde }) => `${grenze.grund}:${kunde}`),
    ...grenzen.filter((grenze) => instanzen.get(grenze) < INSTANZEN_MINDESTENS).map(({ grund }) => `${grund}:nur_eine_instanz`),
    ...[...normale.keys()].map((grund) => `normaler_kunde_abgewiesen:${grund}`),
    ...restminuten.map(restminutenGrund).filter(Boolean),
    ...(messwerte.fehler === undefined ? [] : ["fristen_metrik_fehlt"]),
  ];
  return { ergebnis, urteil: { gruen: gruende.length === 0, gruende }, grenzBericht: bericht({ kunden, instanzen, normale, grenzwerte, restminuten, messwerte }) };
}
