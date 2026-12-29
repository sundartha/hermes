import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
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
  return { kaeufer: leseKaeufer(values.kaeufer), ergebnisse: values.ergebnisse, k6Befehl: positionals.length > 0 ? positionals : undefined };
}

function messeAnsturm({ kaeufer, k6Befehl }, signal) {
  return mitAufbau({ verzeichnis: WURZEL, mailversand: true, bremsenWieProduktion: true, signal }, async (aufbau) => {
    const { kaeuferBelege, commit } = await messeLast(aufbau, { kaeufer, k6Befehl, signal });
    const { abgewieseneStripeMeldungen } = await leseErsatzStatus({ abfrage: fetch, ersatz: aufbau.ersatz });
    return { commit, ...fasseAnsturmZusammen(kaeuferBelege, kaeufer), abgewieseneStripeMeldungen };
  });
}

function melde(text) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
}

async function main(argumente, signal) {
  try {
    const auftrag = leseArgumente(argumente);
    const ergebnis = await messeAnsturm(auftrag, signal);
    mkdirSync(auftrag.ergebnisse, { recursive: true });
    writeFileSync(join(auftrag.ergebnisse, "ergebnis.json"), `${JSON.stringify(ergebnis, null, JSON_EINRUECKUNG)}\n`);
    const text = beschreibeAnsturm(ergebnis);
    console.log(text);
    melde(text);
  } catch (fehler) {
    const grund = signal.aborted ? signal.reason : fehler;
    const [ersteZeile] = grund.message.split("\n");
    melde(`Kein Ergebnis. ${ersteZeile}\n`);
    throw grund;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Ansturm", main);
