import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { QUELLORDNER } from "../config.ts";
import { BIND_SCRIPT } from "./widget-bind.js";
import { I18N_SCRIPT } from "./widget-i18n.js";
import {
  WING_CSS_DARK_STATIC, WING_MARKUP_DARK_STATIC,
  WING_CSS_DARK_LIVE, WING_MARKUP_DARK_LIVE,
} from "./wing-markup.ts";
import { HUD_CARD_CSS } from "./hud-card-css.ts";
import { AWAIT_SUMMARY } from "../i18n/platzhalter/warte-texte.ts";

export const WIDGET_AGENT_STATUS = "agent-status";
export const WIDGET_MY_NUMBER = "my-number";
export const WIDGET_CALLS = "calls";
export const WIDGET_CALL = "call";

export type WidgetId =
  | typeof WIDGET_AGENT_STATUS
  | typeof WIDGET_MY_NUMBER
  | typeof WIDGET_CALLS
  | typeof WIDGET_CALL;

const WING_DARK_STATIC = "dark-static";
const WING_DARK_LIVE = "dark-live";
type WingVariant = typeof WING_DARK_STATIC | typeof WING_DARK_LIVE;

interface WidgetDef {
  file: string;
  title: string;
  wing: WingVariant;
}

const WING_ASSETS_BY_VARIANT = {
  [WING_DARK_STATIC]: { css: WING_CSS_DARK_STATIC, markup: WING_MARKUP_DARK_STATIC },
  [WING_DARK_LIVE]: { css: WING_CSS_DARK_LIVE, markup: WING_MARKUP_DARK_LIVE },
};

const WING_ENGINE_JS = readFileSync(
  path.join(QUELLORDNER, "ui", "wing-canvas-engine.js"),
  "utf8",
);
const WING_ENGINE_PLACEHOLDER = "<!--__WING_ENGINE__-->";
const WING_ENGINE_SCRIPT = `<script>\n${WING_ENGINE_JS}\n</script>`;

export function withWingEngine(html: string): string {
  if (!html.includes(WING_ENGINE_PLACEHOLDER)) return html;
  return html.replace(WING_ENGINE_PLACEHOLDER, WING_ENGINE_SCRIPT);
}

const WING_CANVAS_MOUNT_IDLE_JS = readFileSync(
  path.join(QUELLORDNER, "ui", "wing-canvas-mount-idle.js"),
  "utf8",
);
const WING_CANVAS_MOUNT_PLACEHOLDER = "<!--__WING_CANVAS_MOUNT__-->";
const WING_CANVAS_MOUNT_SCRIPT = `<script>\n${WING_CANVAS_MOUNT_IDLE_JS}\n</script>`;

export function withWingCanvasMount(html: string): string {
  if (!html.includes(WING_CANVAS_MOUNT_PLACEHOLDER)) return html;
  return html.replace(WING_CANVAS_MOUNT_PLACEHOLDER, WING_CANVAS_MOUNT_SCRIPT);
}

const I18N_PLACEHOLDER = "<!--__I18N__-->";

export function withI18nScript(html: string): string {
  if (!html.includes(I18N_PLACEHOLDER)) return html;
  return html.replace(I18N_PLACEHOLDER, I18N_SCRIPT);
}

const HUD_CARD_CSS_PLACEHOLDER = "/*__HUD_CARD_CSS__*/";

export function withHudCardCss(html: string): string {
  if (!html.includes(HUD_CARD_CSS_PLACEHOLDER)) return html;
  return html.replace(HUD_CARD_CSS_PLACEHOLDER, HUD_CARD_CSS);
}

const WIDGET_DEFS: Record<WidgetId, WidgetDef> = {
  [WIDGET_AGENT_STATUS]: { file: "agent-status.html", title: "Hermes Agent Status", wing: WING_DARK_STATIC },
  [WIDGET_MY_NUMBER]: { file: "my-number.html", title: "Hermes Agent Number", wing: WING_DARK_STATIC },
  [WIDGET_CALLS]: { file: "calls.html", title: "Hermes Call List", wing: WING_DARK_STATIC },
  [WIDGET_CALL]: { file: "call.html", title: "Hermes Call", wing: WING_DARK_LIVE },
};

const BODY_CLOSE = "</body>";

function withBindScript(html: string): string {
  const idx = html.lastIndexOf(BODY_CLOSE);
  if (idx === -1) return html + BIND_SCRIPT;
  return html.slice(0, idx) + BIND_SCRIPT + html.slice(idx);
}

const AWAIT_SUMMARIES_PLACEHOLDER = "/*__AWAIT_SUMMARIES__*/";
const AWAIT_SUMMARIES_JSON = JSON.stringify([AWAIT_SUMMARY.de, AWAIT_SUMMARY.en, AWAIT_SUMMARY.fr]);

function withAwaitSummaries(html: string): string {
  return html.replace(AWAIT_SUMMARIES_PLACEHOLDER, () => AWAIT_SUMMARIES_JSON);
}

const WING_CSS_PLACEHOLDER = "/*__WING_CSS__*/";
const WING_MARKUP_PLACEHOLDER = "<!--__WING_MARKUP__-->";

function withWingAssets(html: string, def: WidgetDef): string {
  const assets = WING_ASSETS_BY_VARIANT[def.wing];
  return html.replace(WING_CSS_PLACEHOLDER, assets.css).replace(WING_MARKUP_PLACEHOLDER, assets.markup);
}

const widgetDir = path.join(QUELLORDNER, "ui", "widgets") + path.sep;
const WIDGET_BASE_HTML = Object.fromEntries(
  Object.entries(WIDGET_DEFS).map(([id, def]): [string, string] => {
    const raw = readFileSync(widgetDir + def.file, "utf8");
    const withCss = withHudCardCss(raw);
    const withAssets = withWingAssets(withCss, def);
    const withEngine = withWingEngine(withAssets);
    const withMount = withWingCanvasMount(withEngine);
    const withI18n = withI18nScript(withMount);
    return [id, withBindScript(withAwaitSummaries(withI18n))];
  }),
);

const PIN_DATEI_UNGUELTIG =
  "widget-versions.json ist ungueltig: erwartet ein JSON-Objekt, je Widget mindestens eine Version mit Text als Wert, _comment als Text";
const hatEintraege = (objekt: object): boolean => Object.keys(objekt).length > 0;
const WIDGET_PINS = z.record(z.string(), z.string()).refine(hatEintraege);
const PIN_KOMMENTAR = z.string().optional();
const PIN_DATEI = z
  .object({ _comment: PIN_KOMMENTAR })
  .catchall(WIDGET_PINS)
  .refine((datei) => Object.keys(datei).some((schluessel) => schluessel !== "_comment"));

function pinDateiLesen(text: unknown): z.infer<typeof PIN_DATEI> {
  try {
    return PIN_DATEI.parse(JSON.parse(z.string().parse(text)));
  } catch (fehler) {
    throw new Error(PIN_DATEI_UNGUELTIG, { cause: fehler });
  }
}

const WIDGET_VERSIONS_PATH = path.join(QUELLORDNER, "ui", "widget-versions.json");
const WIDGET_VERSIONS = pinDateiLesen(readFileSync(WIDGET_VERSIONS_PATH, "utf8"));

export function widgetVersion(widgetId: string): number | null {
  const versions = WIDGET_VERSIONS[widgetId];
  if (!versions || typeof versions !== "object") return null;
  const numbers = Object.keys(versions)
    .map(Number)
    .filter((version) => Number.isInteger(version) && version > 0);
  return numbers.length ? Math.max(...numbers) : null;
}

export const widgetPins = (): Record<string, unknown> => structuredClone(WIDGET_VERSIONS);

export const hasWidget = (widgetId: string): boolean =>
  Object.prototype.hasOwnProperty.call(WIDGET_BASE_HTML, widgetId) && widgetVersion(widgetId) !== null;
export const widgetHtml = (widgetId: string): string | undefined => WIDGET_BASE_HTML[widgetId];
export const widgetTitle = (widgetId: WidgetId): string => WIDGET_DEFS[widgetId].title;
