import { HUD_CARD_CSS } from "./hud-card-css.ts";
import {
  WING_CSS_DARK_STATIC, WING_MARKUP_DARK_STATIC,
  WING_CSS_DARK_LIVE, WING_MARKUP_DARK_LIVE,
} from "./wing-markup.ts";

export const WING_DARK_STATIC = "dark-static";
export const WING_DARK_LIVE = "dark-live";
export type WingVariant = typeof WING_DARK_STATIC | typeof WING_DARK_LIVE;

const FLUEGEL_JE_VARIANTE = {
  [WING_DARK_STATIC]: { css: WING_CSS_DARK_STATIC, markup: WING_MARKUP_DARK_STATIC },
  [WING_DARK_LIVE]: { css: WING_CSS_DARK_LIVE, markup: WING_MARKUP_DARK_LIVE },
};

const MARKE_AUSSEHEN = "/*__AUSSEHEN__*/";
const MARKE_CODE = "<!--__CODE__-->";
const MARKE_SCHRIFT = "/*__SCHRIFT__*/";
const MARKE_KARTEN_CSS = "/*__HUD_CARD_CSS__*/";
const MARKE_FLUEGEL_CSS = "/*__WING_CSS__*/";
const MARKE_FLUEGEL_MARKUP = "<!--__WING_MARKUP__-->";

function einsetzen(geruest: string, marke: string, text: string): string {
  const erste = geruest.indexOf(marke);
  if (erste === -1 || erste !== geruest.lastIndexOf(marke)) throw new Error(`Gerüst: Marke ${marke} muss genau einmal vorkommen`);
  return geruest.replace(marke, () => text);
}

interface Karte {
  geruest: string;
  aussehen: string;
  fluegel: WingVariant;
}

export function geruestFuellen({ geruest, aussehen, fluegel }: Karte, schrift: () => string): string {
  const { css, markup } = FLUEGEL_JE_VARIANTE[fluegel];
  const mitSchrift = geruest.replace(MARKE_SCHRIFT, schrift);
  return einsetzen(mitSchrift, MARKE_AUSSEHEN, aussehen)
    .replace(MARKE_KARTEN_CSS, () => HUD_CARD_CSS)
    .replace(MARKE_FLUEGEL_CSS, () => css)
    .replace(MARKE_FLUEGEL_MARKUP, () => markup);
}

export const codeEinsetzen = (geruest: string, skript: string): string => einsetzen(geruest, MARKE_CODE, skript);

const EIGENE_VORGABEN = ":host{all:initial;display:block;visibility:inherit}";

function zwischen(seite: string, anfang: string, ende: string): string {
  const von = seite.indexOf(anfang);
  const bis = seite.indexOf(ende, von);
  if (von === -1 || bis === -1) throw new Error(`Gerüst: ${anfang} … ${ende} fehlt`);
  return seite.slice(von + anfang.length, bis);
}

export function schattenInhalt(karte: Karte): string {
  const seite = codeEinsetzen(geruestFuellen(karte, () => ""), "");
  const stile = zwischen(seite, "<style>", "</style>").replaceAll(":root", ":host");
  return `<style>${EIGENE_VORGABEN}${stile}</style>${zwischen(seite, "<body>", "</body>")}`;
}
