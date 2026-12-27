import { createHash } from "node:crypto";
import { gemeinsamesSkript, widgetSeite, widgetSkript } from "./widget-bauen.ts";
import { WING_DARK_LIVE, WING_DARK_STATIC, type WingVariant } from "./karte-zusammensetzen.ts";

export const WIDGET_AGENT_STATUS = "agent-status";
export const WIDGET_MY_NUMBER = "my-number";
export const WIDGET_CALLS = "calls";
export const WIDGET_CALL = "call";

export type WidgetId =
  | typeof WIDGET_AGENT_STATUS
  | typeof WIDGET_MY_NUMBER
  | typeof WIDGET_CALLS
  | typeof WIDGET_CALL;

interface WidgetDef {
  title: string;
  wing: WingVariant;
}

const WING_ENGINE_PLACEHOLDER = "<!--__WING_ENGINE__-->";
const WING_ENGINE_SCRIPT = `<script>\n${gemeinsamesSkript("fluegel-animation", "HermesWingCanvas")}\n</script>`;

function withWingEngine(html: string): string {
  if (!html.includes(WING_ENGINE_PLACEHOLDER)) return html;
  return html.replace(WING_ENGINE_PLACEHOLDER, () => WING_ENGINE_SCRIPT);
}

const WING_CANVAS_MOUNT_PLACEHOLDER = "<!--__WING_CANVAS_MOUNT__-->";
const WING_CANVAS_MOUNT_CODE = gemeinsamesSkript("fluegel-ruhend", "HermesFluegelRuhend");
const WING_CANVAS_MOUNT_SCRIPT = `<script>\n${WING_CANVAS_MOUNT_CODE}\nHermesFluegelRuhend.setzeRuhendenFluegel(window, document);\n</script>`;

function withWingCanvasMount(html: string): string {
  if (!html.includes(WING_CANVAS_MOUNT_PLACEHOLDER)) return html;
  return html.replace(WING_CANVAS_MOUNT_PLACEHOLDER, () => WING_CANVAS_MOUNT_SCRIPT);
}

const I18N_PLACEHOLDER = "<!--__I18N__-->";
const I18N_SCRIPT = widgetSkript("uebersetzung");

function withI18nScript(html: string): string {
  if (!html.includes(I18N_PLACEHOLDER)) return html;
  return html.replace(I18N_PLACEHOLDER, () => I18N_SCRIPT);
}

const WIDGET_DEFS: Record<WidgetId, WidgetDef> = {
  [WIDGET_AGENT_STATUS]: { title: "Hermes Agent Status", wing: WING_DARK_STATIC },
  [WIDGET_MY_NUMBER]: { title: "Hermes Agent Number", wing: WING_DARK_STATIC },
  [WIDGET_CALLS]: { title: "Hermes Call List", wing: WING_DARK_STATIC },
  [WIDGET_CALL]: { title: "Hermes Call", wing: WING_DARK_LIVE },
};

const BODY_CLOSE = "</body>";
const BRUECKEN_SKRIPT = widgetSkript("bruecke");

function withBindScript(html: string): string {
  const idx = html.lastIndexOf(BODY_CLOSE);
  if (idx === -1) return html + BRUECKEN_SKRIPT;
  return html.slice(0, idx) + BRUECKEN_SKRIPT + html.slice(idx);
}

const WIDGET_BASE_HTML = Object.fromEntries(
  Object.entries(WIDGET_DEFS).map(([id, def]): [string, string] => {
    const withEngine = withWingEngine(widgetSeite(id, def.wing));
    const withMount = withWingCanvasMount(withEngine);
    const withI18n = withI18nScript(withMount);
    return [id, withBindScript(withI18n)];
  }),
);

const WIDGET_KENNUNG = new Map<string, string>(
  Object.entries(WIDGET_BASE_HTML).map(([id, html]) => [id, createHash("sha256").update(html, "utf8").digest("hex")]),
);

export const widgetKennung = (widgetId: string): string | null => WIDGET_KENNUNG.get(widgetId) ?? null;

export const hasWidget = (widgetId: string): boolean => Object.prototype.hasOwnProperty.call(WIDGET_BASE_HTML, widgetId);
export const widgetHtml = (widgetId: string): string | undefined => WIDGET_BASE_HTML[widgetId];
export const widgetTitle = (widgetId: WidgetId): string => WIDGET_DEFS[widgetId].title;
