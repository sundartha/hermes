import { readFileSync } from "node:fs";

import { parse } from "yaml";

import { minutenJeTarif } from "../../src/konfiguration/minuten-je-tarif.ts";
import { rohwerteSafety } from "../../src/konfiguration/rohwerte-safety.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";
import { AUSGEHEND_JE_KUNDE } from "../../src/store/leitungsplaetze.js";
import { GRENZE_GLEICHZEITIG, GRENZ_PLATZ_BEDARF, KUNDEN_GRENZEN } from "./arten.mjs";
import { bewerteLauf } from "./schwellen.mjs";
import { abbruch } from "./stress.mjs";

const OHNE_WERT = "–";
const INSTANZEN_MINDESTENS = 2;
const BLUEPRINT = new URL("../../render.yaml", import.meta.url);
const ANBIETER = Object.freeze(["ELEVENLABS", "TELNYX"]);
const GRENZEN = Object.freeze([
  Object.freeze({ name: "gleichzeitig", grund: "gleichzeitig_limit", wert: AUSGEHEND_JE_KUNDE, ...GRENZE_GLEICHZEITIG }),
]);
const SPALTEN = Object.freeze(["Kunde", "Grenze", "Grenzwert", "Versuche", "zugelassen", "abgewiesen", "ohne klare Antwort", "angelegt", "Instanzen"]);

function produktionsWerte() {
  const einstellungen = parse(readFileSync(BLUEPRINT, "utf8")).services.flatMap((dienst) => dienst.envVars ?? []);
  const env = Object.fromEntries(einstellungen.map(({ key, value }) => [key, value]));
  const umgebung = umgebungMit([], env);
  const { maxCallsPerHour, perTargetCallCap, perTargetWindowMs } = rohwerteSafety(env, umgebung);
  return Object.entries({
    MAX_CALLS_PER_HOUR: maxCallsPerHour,
    PER_TARGET_CALL_CAP: perTargetCallCap,
    PER_TARGET_WINDOW_MS: perTargetWindowMs,
    MINUTEN_STARTER: minutenJeTarif(env, umgebung).starter,
  });
}

export function pruefeGrenzwerte(grenzwerte) {
  for (const [name, soll] of produktionsWerte()) {
    const ist = grenzwerte?.[name];
    if (ist === undefined || ist !== soll) abbruch(`${name} ist ${ist ?? "nicht genannt"}, soll ${soll}`);
  }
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

function zaehleKunde(grenze, kunde, belege) {
  const eigene = belege.filter((beleg) => beleg.kunde === kunde);
  const versuche = eigene.filter((beleg) => beleg.ausgang !== undefined);
  const mit = (ausgang) => versuche.filter((beleg) => beleg.ausgang === ausgang);
  return {
    grenze,
    kunde,
    versuche: versuche.length,
    zugelassen: mit("zugelassen").length,
    abgewiesen: jeGrund(mit("abgewiesen")),
    offen: mit("offen").length,
    instanzNamen: versuche.map((beleg) => beleg.instanz).filter(Boolean),
    angelegt: eigene.find((beleg) => beleg.angelegt !== undefined)?.angelegt,
  };
}

function haeltGrenze({ grenze, versuche, zugelassen, abgewiesen, angelegt }) {
  return (
    versuche === grenze.versuche &&
    zugelassen === grenze.wert &&
    abgewiesen.get(grenze.grund) === grenze.versuche - grenze.wert &&
    angelegt === zugelassen
  );
}

function instanzenJeGrenze(kunden) {
  return new Map(
    GRENZEN.map((grenze) => [grenze, new Set(kunden.filter((kunde) => kunde.grenze === grenze).flatMap((kunde) => kunde.instanzNamen)).size]),
  );
}

function zeile({ grenze, kunde, versuche, zugelassen, abgewiesen, offen, angelegt }, instanzen) {
  return `| ${[kunde, grenze.name, grenze.wert, versuche, zugelassen, alsText(abgewiesen), offen, angelegt ?? OHNE_WERT, instanzen.get(grenze)].join(" | ")} |`;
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
  const kunden = GRENZEN.flatMap((grenze) =>
    [...Array(grenze.kunden).keys()].map((nummer) => zaehleKunde(grenze, `${grenze.szenario}-${nummer}`, belege)),
  );
  const normale = jeGrund(belege.filter((beleg) => beleg.gruppe === "normal" && KUNDEN_GRENZEN.includes(beleg.grund)));
  const instanzen = instanzenJeGrenze(kunden);
  const gruende = [
    ...bewerteLauf(ergebnis).gruende,
    ...kunden.filter((kunde) => !haeltGrenze(kunde)).map(({ grenze, kunde }) => `${grenze.grund}:${kunde}`),
    ...GRENZEN.filter((grenze) => instanzen.get(grenze) < INSTANZEN_MINDESTENS).map(({ grund }) => `${grund}:nur_eine_instanz`),
    ...[...normale.keys()].map((grund) => `normaler_kunde_abgewiesen:${grund}`),
  ];
  return { ergebnis, urteil: { gruen: gruende.length === 0, gruende }, grenzBericht: bericht({ kunden, instanzen, normale, grenzwerte }) };
}
