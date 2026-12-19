import { readFileSync } from "node:fs";
import path from "node:path";

import { buildSync, type BuildOptions } from "esbuild";

import { QUELLORDNER } from "../config.ts";

const ARBEITSORDNER = path.dirname(QUELLORDNER);
const WIDGET_WURZEL = "src/ui/widgets/";
const MARKE_AUSSEHEN = "/*__AUSSEHEN__*/";
const MARKE_CODE = "<!--__CODE__-->";
const NAME_FORM = /^[a-z][a-z0-9-]*$/;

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

function einsetzen(geruest: string, marke: string, text: string): string {
  const erste = geruest.indexOf(marke);
  if (erste === -1 || erste !== geruest.lastIndexOf(marke)) throw new Error(`Gerüst: Marke ${marke} muss genau einmal vorkommen`);
  return geruest.replace(marke, () => text);
}

function widgetBuendel(arbeitsordner: string, widget: string, zusatz: Buendel["zusatz"] = {}): string {
  return buendeln(arbeitsordner, { name: widget, einstieg: `${widget}/start.ts`, zusatz });
}

export function gemeinsamesSkript(modul: string, globalName: string): string {
  namePruefen(modul);
  const einstieg = `gemeinsam/${modul}.ts`;
  return buendeln(ARBEITSORDNER, { name: modul, einstieg, zusatz: { globalName, minifyWhitespace: true } });
}

export function widgetSkript(widget: string): string {
  namePruefen(widget);
  return `<script>\n${widgetBuendel(ARBEITSORDNER, widget)}\n</script>`;
}

export function seiteBauen({ arbeitsordner, widget }: { arbeitsordner: string; widget: string }): string {
  namePruefen(widget);
  const code = widgetBuendel(arbeitsordner, widget, { minifyWhitespace: true });
  const ordner = path.join(arbeitsordner, WIDGET_WURZEL, widget);
  const geruest = readFileSync(path.join(ordner, "geruest.html"), "utf8");
  const aussehen = readFileSync(path.join(ordner, "aussehen.css"), "utf8");
  const mitAussehen = einsetzen(geruest, MARKE_AUSSEHEN, aussehen);
  return einsetzen(mitAussehen, MARKE_CODE, `<script>\n${code}\n</script>`);
}

const gemerkt = new Map<string, string>();

export function widgetSeite(widget: string): string {
  const vorhanden = gemerkt.get(widget);
  if (vorhanden !== undefined) return vorhanden;
  const seite = seiteBauen({ arbeitsordner: ARBEITSORDNER, widget });
  gemerkt.set(widget, seite);
  return seite;
}
