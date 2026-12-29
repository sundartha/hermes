import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
import { setTimeout as warte } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { beschreibeAnsturm, fasseAnsturmZusammen } from "./ansturm-ergebnis.mjs";
import { messeLast, mitAufbau, starteAlsProgramm } from "./nachbau.mjs";
import { leseErsatzStatus } from "./vorab.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const HOECHSTENS_KAEUFER = 5000;
const STANDARD_KAEUFER = "1000";
const GANZE_ZAHL = /^\d+$/;
const JSON_EINRUECKUNG = 2;
const MELDUNGEN_TAKT_MS = 500;
const AUFRUF = `Aufruf: ansturm.mjs [--kaeufer=<ganze Zahl von 1 bis ${HOECHSTENS_KAEUFER}>] --ergebnisse <Ordner> [-- <k6-Befehl>]`;

function zerlege(argumente) {
  const text = { type: "string" };
  try {
    return parseArgs({ args: argumente, options: { kaeufer: { ...text, default: STANDARD_KAEUFER }, ergebnisse: text }, allowPositionals: true });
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

function leseArgumente(argumente) {
  const { values, positionals } = zerlege(argumente);
  if (!values.ergebnisse) throw new Error(`--ergebnisse fehlt. ${AUFRUF}`);
  return { kaeufer: values.kaeufer, ergebnisse: values.ergebnisse, k6Befehl: positionals.length > 0 ? positionals : undefined };
}

export async function zaehleAbgewieseneStripeMeldungen({ ersatz, signal }) {
  for (;;) {
    const { offeneStripeMeldungen, abgewieseneStripeMeldungen } = await leseErsatzStatus({ abfrage: fetch, ersatz });
    if (offeneStripeMeldungen === 0) return abgewieseneStripeMeldungen;
    await warte(MELDUNGEN_TAKT_MS, undefined, { signal });
  }
}

async function messeAnsturm(aufbau, { kaeufer, k6Befehl, signal }) {
  const { kaeuferBelege, commit } = await messeLast(aufbau, { kaeufer, k6Befehl, signal });
  const ergebnis = fasseAnsturmZusammen(kaeuferBelege, kaeufer);
  return { commit, ...ergebnis, abgewieseneStripeMeldungen: await zaehleAbgewieseneStripeMeldungen({ ersatz: aufbau.ersatz, signal }) };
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
    const { kaeufer: angabe, ergebnisse, k6Befehl } = leseArgumente(argumente);
    seiten.push(legeBerichtAn(ergebnisse));
    const kaeufer = leseKaeufer(angabe);
    await mitAufbau({ verzeichnis: WURZEL, mailversand: true, bremsenWieProduktion: true, signal }, async (aufbau) => {
      const ergebnis = await messeAnsturm(aufbau, { kaeufer, k6Befehl, signal });
      const text = beschreibeAnsturm(ergebnis);
      console.log(text);
      melde(text);
      gescheitert = "\nDie Messung ist fertig, danach ist der Lauf gescheitert.";
      writeFileSync(join(ergebnisse, "ergebnis.json"), `${JSON.stringify(ergebnis, null, JSON_EINRUECKUNG)}\n`);
    });
  } catch (fehler) {
    const grund = signal.aborted ? signal.reason : fehler;
    const [ersteZeile] = grund.message.split("\n");
    melde(`${gescheitert} ${ersteZeile}\n`);
    throw grund;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Ansturm", main);
