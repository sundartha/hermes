import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { fasseAnsturmZusammen, meldeAnsturm } from "./ansturm-ergebnis.mjs";
import { legeAb, starteBeobachtung } from "./nachholen-messung.mjs";
import { nichtGemessen } from "./messwert.mjs";
import { HOECHSTENS_SERVER, messeLast, mitAufbau, STANDARD_GROESSE, starteAlsProgramm } from "./nachbau.mjs";
import { starteServermeldungen } from "./servermeldungen.mjs";
import { leseErsatzStatus } from "./vorab.mjs";
import { leseWebsite, zaehleDateien } from "./website-dateien.mjs";
import { LastlaufAbbruch } from "./ziel.mjs";
import { fuelleZwischenspeicher } from "./zwischenspeicher.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const WEBSITE_DES_STANDS = join(WURZEL, "apps/web/dist");
const HOECHSTENS_KAEUFER = 5000;
const STANDARD_KAEUFER = "1000";
const GANZE_ZAHL = /^\d+$/;
const ERSATZ_KERNE = 1;
const JSON_EINRUECKUNG = 2;
const MELDUNGEN_TAKT_MS = 500;
const AUFRUF = `Aufruf: ansturm.mjs [--kaeufer=<ganze Zahl von 1 bis ${HOECHSTENS_KAEUFER}>] [--groesse=<JSON>] [--website=<Ordner der gebauten Website>] --ergebnisse <Ordner> [-- <k6-Befehl>]`;

function zerlege(argumente) {
  const text = { type: "string" };
  try {
    return parseArgs({ args: argumente, options: { kaeufer: { ...text, default: STANDARD_KAEUFER }, groesse: { ...text, default: JSON.stringify(STANDARD_GROESSE) }, website: { ...text, default: WEBSITE_DES_STANDS }, ergebnisse: text }, allowPositionals: true });
  } catch (fehler) {
    const [ersteZeile] = fehler.message.split("\n");
    throw new Error(`${ersteZeile} ${AUFRUF}`, { cause: fehler });
  }
}

function leseKaeufer(angabe) {
  const kaeufer = Number(angabe);
  if (!GANZE_ZAHL.test(angabe) || kaeufer < 1 || kaeufer > HOECHSTENS_KAEUFER) {
    throw new Error(`--kaeufer braucht eine ganze Zahl von 1 bis ${HOECHSTENS_KAEUFER}, nicht „${angabe}“`);
  }
  return kaeufer;
}

const istGrenze = ({ cpu, speicherMb } = {}) => typeof cpu === "number" && cpu > 0 && Number.isSafeInteger(speicherMb) && speicherMb > 0;
const istServerzahl = (anzahl) => Number.isSafeInteger(anzahl) && anzahl >= 1 && anzahl <= HOECHSTENS_SERVER;

function alsJson(angabe) {
  try {
    return JSON.parse(angabe);
  } catch {
    return undefined;
  }
}

function leseGroesse(angabe) {
  const { server, datenbank } = alsJson(angabe) ?? {};
  if (!istGrenze(server) || !istServerzahl(server.anzahl) || !istGrenze(datenbank)) {
    throw new Error(`--groesse braucht 1 bis ${HOECHSTENS_SERVER} Server und je CPU und Speicher, etwa ${JSON.stringify(STANDARD_GROESSE)}, nicht „${angabe}“`);
  }
  return { server, datenbank };
}

function leseArgumente(argumente) {
  const { values, positionals } = zerlege(argumente);
  if (!values.ergebnisse) throw new Error(`--ergebnisse fehlt. ${AUFRUF}`);
  return { kaeufer: values.kaeufer, groesse: values.groesse, ergebnisse: values.ergebnisse, webQuelle: resolve(values.website), k6Befehl: positionals.length > 0 ? positionals : undefined };
}

async function warteAufStripeMeldungen({ ersatz, signal }) {
  for (;;) {
    const { offeneStripeMeldungen, abgewieseneStripeMeldungen, abgewieseneStripeAufrufe } = await leseErsatzStatus({ abfrage: fetch, ersatz });
    if (offeneStripeMeldungen === 0) return { abgewieseneStripeMeldungen, abgewieseneStripeAufrufe };
    await warte(MELDUNGEN_TAKT_MS, undefined, { signal });
  }
}

export async function zaehleAbgewiesene(angaben) {
  try {
    return await warteAufStripeMeldungen(angaben);
  } catch (fehler) {
    if (!(fehler instanceof LastlaufAbbruch)) throw fehler;
    const unbekannt = nichtGemessen(fehler.grund);
    return { abgewieseneStripeMeldungen: unbekannt, abgewieseneStripeAufrufe: unbekannt };
  }
}

async function messeAnsturm(aufbau, { kaeufer, groesse, website, k6Befehl, signal, ergebnisse }) {
  const beobachtung = starteBeobachtung(aufbau);
  const dateienAusZwischenspeicher = await fuelleZwischenspeicher({ hermes: aufbau.hermes, website, signal });
  const { kaeuferBelege, commit, gueltig, grund, ressourcen } = await messeLast(aufbau, { kaeufer, website, k6Befehl, signal }).catch((fehler) => {
    beobachtung.brichAb();
    throw fehler;
  });
  await legeAb(aufbau, { ergebnisse, beobachtet: await beobachtung.beende(), belege: kaeuferBelege });
  const ergebnis = fasseAnsturmZusammen(kaeuferBelege, kaeufer);
  const dateien = { dateienJeKaeufer: zaehleDateien(website), dateienAusZwischenspeicher };
  return { commit, groesse, gueltig, grund, ...ergebnis, ressourcen, ...dateien, ...(await zaehleAbgewiesene({ ersatz: aufbau.ersatz, signal })) };
}

function legeBerichtAn(ergebnisse) {
  const bericht = join(ergebnisse, "bericht.md");
  mkdirSync(ergebnisse, { recursive: true });
  writeFileSync(bericht, "");
  return bericht;
}

async function main(argumente, signal) {
  const seiten = env.GITHUB_STEP_SUMMARY ? [env.GITHUB_STEP_SUMMARY] : [];
  const melde = (text) => seiten.forEach((seite) => appendFileSync(seite, text));
  let gescheitert = "Kein Ergebnis.";
  try {
    const { kaeufer: angabe, groesse: groessenAngabe, ergebnisse, webQuelle, k6Befehl } = leseArgumente(argumente);
    seiten.push(legeBerichtAn(ergebnisse));
    const kaeufer = leseKaeufer(angabe);
    const groesse = leseGroesse(groessenAngabe);
    const website = leseWebsite(webQuelle);
    const servermeldungen = await starteServermeldungen({ server: groesse.server.anzahl, signal });
    const ergebnis = await mitAufbau({ verzeichnis: WURZEL, webQuelle, groesse, verteiler: true, mailversand: true, bremsenWieProduktion: true, servermeldungen, ersatzKerne: ERSATZ_KERNE, signal }, async (aufbau) => {
      const gemessen = await messeAnsturm(aufbau, { kaeufer, groesse, website, k6Befehl, signal, ergebnisse });
      meldeAnsturm(gemessen, { seite: melde, ausgabe: console.log });
      gescheitert = "\nDie Messung ist fertig, danach ist der Lauf gescheitert.";
      return gemessen;
    }).finally(servermeldungen.beende);
    writeFileSync(join(ergebnisse, "ergebnis.json"), `${JSON.stringify(ergebnis, null, JSON_EINRUECKUNG)}\n`);
  } catch (fehler) {
    const grund = signal.aborted ? signal.reason : fehler;
    const [ersteZeile] = grund.message.split("\n");
    melde(`${gescheitert} ${ersteZeile}\n`);
    throw grund;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Ansturm", main);
