import { AUSGEHEND_JE_KUNDE } from "../../src/store/leitungsplaetze.js";
import { GRENZE_GLEICHZEITIG, KUNDEN_GRENZEN } from "./arten.mjs";
import { bewerteLauf } from "./schwellen.mjs";

const OHNE_WERT = "–";
const GRENZEN = Object.freeze([
  Object.freeze({ name: "gleichzeitig", grund: "gleichzeitig_limit", wert: AUSGEHEND_JE_KUNDE, ...GRENZE_GLEICHZEITIG }),
]);
const SPALTEN = Object.freeze(["Kunde", "Grenze", "Grenzwert", "Versuche", "zugelassen", "abgewiesen", "ohne klare Antwort", "angelegt"]);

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

function zeile({ grenze, kunde, versuche, zugelassen, abgewiesen, offen, angelegt }) {
  return `| ${[kunde, grenze.name, grenze.wert, versuche, zugelassen, alsText(abgewiesen), offen, angelegt ?? OHNE_WERT].join(" | ")} |`;
}

function bericht(kunden, normale) {
  return [
    "## Grenzen je Kunde",
    "",
    `| ${SPALTEN.join(" | ")} |`,
    `|${SPALTEN.map(() => "---").join("|")}|`,
    ...kunden.map(zeile),
    "",
    `Normale Kunden, abgewiesen wegen einer Grenze je Kunde: ${alsText(normale)}`,
  ].join("\n");
}

export function bewerteGrenzen(ergebnis) {
  const belege = ergebnis.grenzBelege ?? [];
  const kunden = GRENZEN.flatMap((grenze) =>
    [...Array(grenze.kunden).keys()].map((nummer) => zaehleKunde(grenze, `${grenze.szenario}-${nummer}`, belege)),
  );
  const normale = jeGrund(belege.filter((beleg) => beleg.gruppe === "normal" && KUNDEN_GRENZEN.includes(beleg.grund)));
  const gruende = [
    ...bewerteLauf(ergebnis).gruende,
    ...kunden.filter((kunde) => !haeltGrenze(kunde)).map(({ grenze, kunde }) => `${grenze.grund}:${kunde}`),
    ...[...normale.keys()].map((grund) => `normaler_kunde_abgewiesen:${grund}`),
  ];
  return { ergebnis, urteil: { gruen: gruende.length === 0, gruende }, grenzBericht: bericht(kunden, normale) };
}
