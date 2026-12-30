import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { buildSync, type BuildOptions } from "esbuild";

import { QUELLORDNER } from "../config.ts";
import { codeEinsetzen, geruestFuellen } from "./karte-zusammensetzen.ts";

const ARBEITSORDNER = path.dirname(QUELLORDNER);
const WIDGET_WURZEL = "src/ui/widgets/";
const NAME_FORM = /^[a-z][a-z0-9-]*$/;

function schriftEinbetten(datei: string): string {
  const quelle = `url(data:font/woff2;base64,${readFileSync(datei, "base64")}) format("woff2")`;
  return `@font-face{font-family:"Space Grotesk";font-weight:400 600;src:${quelle}}`;
}

function namePruefen(widget: string): void {
  if (!NAME_FORM.test(widget) || widget === "gemeinsam") throw new Error(`Ungültiger Widget-Name: ${widget}`);
}

interface Buendel {
  name: string;
  einstieg: string;
  zusatz?: Pick<BuildOptions, "globalName" | "minifyWhitespace"> | undefined;
}

function buendeln(arbeitsordner: string, { name, einstieg, zusatz }: Buendel): string {
  let ergebnis;
  try {
    ergebnis = buildSync({
      absWorkingDir: arbeitsordner,
      ...zusatz,
      entryPoints: [`${WIDGET_WURZEL}${einstieg}`],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: "es2022",
      charset: "utf8",
      legalComments: "none",
      metafile: true,
      logLevel: "silent",
      tsconfigRaw: {},
    });
  } catch (fehler) {
    const meldung = fehler instanceof Error ? fehler.message : String(fehler);
    throw new Error(`Widget ${name} lässt sich nicht bündeln: ${meldung}`, { cause: fehler });
  }
  for (const eingabe of Object.keys(ergebnis.metafile.inputs)) {
    if (!eingabe.startsWith(WIDGET_WURZEL)) throw new Error(`Widget ${name} bündelt eine Datei außerhalb von ${WIDGET_WURZEL}: ${eingabe}`);
  }
  const ausgabe = ergebnis.outputFiles[0];
  if (!ausgabe) throw new Error(`Widget ${name}: esbuild lieferte keine Ausgabe`);
  return ausgabe.text.trimEnd();
}

function vorabGebaut(arbeitsordner: string, buendel: Buendel): string {
  const { VORAB_WIDGETS, VORAB_WIDGETS_SCHREIBEN } = process.env;
  if (VORAB_WIDGETS === undefined || arbeitsordner !== ARBEITSORDNER) return buendeln(arbeitsordner, buendel);
  const datei = path.join(VORAB_WIDGETS, `${buendel.name}${buendel.zusatz?.minifyWhitespace ? "-klein" : ""}.js`);
  if (existsSync(datei)) return readFileSync(datei, "utf8");
  const code = buendeln(arbeitsordner, buendel);
  if (VORAB_WIDGETS_SCHREIBEN === "ja") writeFileSync(datei, code);
  return code;
}

function widgetBuendel(arbeitsordner: string, widget: string, zusatz: Buendel["zusatz"] = {}): string {
  return vorabGebaut(arbeitsordner, { name: widget, einstieg: `${widget}/start.ts`, zusatz });
}

export function gemeinsamesSkript(modul: string, globalName: string): string {
  namePruefen(modul);
  const einstieg = `gemeinsam/${modul}.ts`;
  return vorabGebaut(ARBEITSORDNER, { name: modul, einstieg, zusatz: { globalName, minifyWhitespace: true } });
}

export function widgetSkript(widget: string): string {
  namePruefen(widget);
  return `<script>\n${widgetBuendel(ARBEITSORDNER, widget)}\n</script>`;
}

interface Seite {
  arbeitsordner: string;
  widget: string;
}

export function seiteBauen({ arbeitsordner, widget }: Seite): string {
  namePruefen(widget);
  const code = widgetBuendel(arbeitsordner, widget, { minifyWhitespace: true });
  const ordner = path.join(arbeitsordner, WIDGET_WURZEL, widget);
  const geruest = readFileSync(path.join(ordner, "geruest.html"), "utf8");
  const aussehen = readFileSync(path.join(ordner, "aussehen.css"), "utf8");
  const schrift = () => schriftEinbetten(path.join(ordner, "schrift.woff2"));
  return codeEinsetzen(geruestFuellen({ geruest, aussehen }, schrift), `<script>\n${code}\n</script>`);
}

export function widgetSeite(widget: string): string {
  return seiteBauen({ arbeitsordner: ARBEITSORDNER, widget });
}
