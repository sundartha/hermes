import { readFileSync } from "node:fs";

import { parse } from "yaml";

import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { rohwerteSafety } from "../../src/konfiguration/rohwerte-safety.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { AUSGEHEND_JE_KUNDE } from "../../src/store/leitungsplaetze.js";
import { GRENZ_PLATZ_BEDARF, GRENZEN, INSTANZEN_MINDESTENS, KUNDEN_GRENZEN, vorabAnrufe } from "./arten.mjs";
import { bewerteLauf } from "./schwellen.mjs";
import { abbruch } from "./stress.mjs";

const OHNE_WERT = "–";
const BLUEPRINT = new URL("../../render.yaml", import.meta.url);
const ANBIETER = Object.freeze(["ELEVENLABS", "TELNYX"]);
const SPALTEN = Object.freeze(["Kunde", "Grenze", "Grenzwert", "Versuche", "zugelassen", "abgewiesen", "Dubletten", "ohne klare Antwort", "angelegt", "Instanzen"]);

const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";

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
  for (const anbieter of ANBIETER) {
    const plaetze = grenzwerte[`${anbieter}_PLAETZE`];
    const reserve = grenzwerte[`${anbieter}_PLAETZE_RESERVE`];
    if (!(plaetze - reserve >= GRENZ_PLATZ_BEDARF)) {
      abbruch(`${anbieter}_PLAETZE ${plaetze ?? "nicht genannt"} abzüglich Reserve ${reserve ?? "nicht genannt"} unter dem Bedarf ${GRENZ_PLATZ_BEDARF}`);
    }
  }
  return grenzwerte;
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
    instanzNamen: versuche.filter((beleg) => beleg.runde > 0).map((beleg) => beleg.instanz).filter(Boolean),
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

function bericht({ kunden, instanzen, normale, grenzwerte }) {
  return [
    "## Grenzen je Kunde",
    "",
    `| ${SPALTEN.join(" | ")} |`,
    `|${SPALTEN.map(() => "---").join("|")}|`,
    ...kunden.map((kunde) => zeile(kunde, instanzen)),
    "",
    `Normale Kunden, abgewiesen wegen einer Grenze je Kunde: ${alsText(normale)}`,
    "",
    ...werteTabelle(grenzwerte),
  ].join("\n");
}

export function bewerteGrenzen(ergebnis, grenzwerte) {
  const belege = ergebnis.grenzBelege ?? [];
  const grenzen = mitWerten(grenzwerte);
  const kunden = grenzen.flatMap((grenze) =>
    [...Array(grenze.kunden).keys()].map((nummer) => zaehleKunde(grenze, `${grenze.szenario}-${nummer}`, belege)),
  );
  const normale = jeGrund(belege.filter((beleg) => beleg.gruppe === "normal" && KUNDEN_GRENZEN.includes(beleg.grund)));
  const instanzen = instanzenJeGrenze(grenzen, kunden);
  const gruende = [
    ...bewerteLauf(ergebnis).gruende,
    ...kunden.filter((kunde) => !haeltGrenze(kunde)).map(({ grenze, kunde }) => `${grenze.grund}:${kunde}`),
    ...grenzen.filter((grenze) => instanzen.get(grenze) < INSTANZEN_MINDESTENS).map(({ grund }) => `${grund}:nur_eine_instanz`),
    ...[...normale.keys()].map((grund) => `normaler_kunde_abgewiesen:${grund}`),
  ];
  return { ergebnis, urteil: { gruen: gruende.length === 0, gruende }, grenzBericht: bericht({ kunden, instanzen, normale, grenzwerte }) };
}
