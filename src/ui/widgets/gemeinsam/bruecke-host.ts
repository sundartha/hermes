import { bind, type Dokument, type Knoten } from "./bruecke-felder.ts";
import { alsObjekt, feld, istObjekt } from "./ist-objekt.ts";
import { METHOD_TOOL_RESULT } from "./nachrichten.ts";

export { METHOD_TOOL_RESULT };

const UI_PROTOCOL_VERSION = "2026-01-26";
const METHOD_INITIALIZE = "ui/initialize";
const METHOD_INITIALIZED = "ui/notifications/initialized";
const HOST_THEMES = ["light", "dark"];
const METHOD_SIZE_CHANGED = "ui/notifications/size-changed";
export const METHOD_HOST_CONTEXT_CHANGED = "ui/notifications/host-context-changed";
export const INIT_ID = 1;

export const UI_READY_FLAG = "__hermesUiReady";
export const UI_READY_EVENT = "hermes:ui-ready";

interface Masse extends Knoten {
  scrollHeight?: number;
  scrollWidth?: number;
}

interface HostDokument extends Dokument {
  body?: Masse | null;
  documentElement: { style: object };
}

interface HostFenster {
  parent?: { postMessage?(nachricht: unknown, ziel: string): void } | null;
  document?: HostDokument | null;
  CustomEvent?: new (typ: string) => object;
  dispatchEvent?(ereignis: object): boolean;
  addEventListener?(typ: string, rueckruf: (ereignis: object) => void): void;
  ResizeObserver?: new (rueckruf: () => void) => { observe(ziel: Knoten): void };
}

type Wurzel = HostFenster | null | undefined;

function masse(koerper: Masse | null | undefined, name: "scrollHeight" | "scrollWidth"): number {
  const wert = koerper?.[name] ?? 0;
  return Number.isNaN(wert) ? 0 : wert;
}

export function postToHost(root: Wurzel, message: unknown): void {
  const parent = root?.parent;
  if (parent && typeof parent.postMessage === "function") parent.postMessage(message, "*");
}

export function reportSize(root: Wurzel): void {
  const koerper = root?.document?.body;
  const height = masse(koerper, "scrollHeight");
  const width = masse(koerper, "scrollWidth");
  postToHost(root, { jsonrpc: "2.0", method: METHOD_SIZE_CHANGED, params: { width, height } });
}

export function signalUiReady(root: Wurzel): void {
  if (!root || Reflect.get(root, UI_READY_FLAG)) return;
  Reflect.set(root, UI_READY_FLAG, true);
  if (typeof root.CustomEvent !== "function" || typeof root.dispatchEvent !== "function") return;
  root.dispatchEvent(new root.CustomEvent(UI_READY_EVENT));
}

export function applyHostTheme(doc: HostDokument, hostContext: unknown): void {
  try {
    const theme = feld(hostContext, "theme");
    if (typeof theme !== "string" || !HOST_THEMES.includes(theme)) return;
    Reflect.set(doc.documentElement.style, "colorScheme", theme);
    const style = doc.documentElement.style;
    const setzen: unknown = Reflect.get(style, "setProperty");
    if (typeof setzen === "function") Reflect.apply(setzen, style, ["--farbschema", theme]);
  } catch {
  }
}

export function handleHostMessage(root: Wurzel, doc: HostDokument, message: unknown): boolean {
  if (!istObjekt(message)) return false;
  const result = feld(message, "result");
  if (feld(message, "id") === INIT_ID && istObjekt(result)) {
    applyHostTheme(doc, feld(result, "hostContext"));
    postToHost(root, { jsonrpc: "2.0", method: METHOD_INITIALIZED, params: {} });
    reportSize(root);
    signalUiReady(root);
    return false;
  }
  const method = feld(message, "method");
  const params = feld(message, "params");
  if (method === METHOD_HOST_CONTEXT_CHANGED) {
    applyHostTheme(doc, params);
    return false;
  }
  if (method === METHOD_TOOL_RESULT && istObjekt(params)) {
    const data = alsObjekt(feld(params, "structuredContent"));
    if (data) bind(doc, data);
    reportSize(root);
    return true;
  }
  return false;
}

function beobachten(root: HostFenster, koerper: Knoten | null | undefined): void {
  if (typeof root.ResizeObserver !== "function" || !koerper) return;
  new root.ResizeObserver(() => {
    reportSize(root);
  }).observe(koerper);
}

export function run(root: Wurzel): void {
  try {
    const doc = root?.document;
    if (!root || !doc) return;
    postToHost(root, {
      jsonrpc: "2.0",
      id: INIT_ID,
      method: METHOD_INITIALIZE,
      params: {
        appCapabilities: { availableDisplayModes: ["inline"] },
        appInfo: { name: "hermes-widget", version: "1.0.0" },
        protocolVersion: UI_PROTOCOL_VERSION,
      },
    });
    reportSize(root);
    if (typeof root.addEventListener === "function") {
      root.addEventListener("message", (ereignis) => {
        if (feld(ereignis, "source") !== root.parent) return;
        handleHostMessage(root, doc, feld(ereignis, "data"));
      });
      root.addEventListener("load", () => {
        reportSize(root);
      });
    }
    beobachten(root, doc.body);
  } catch {
  }
}
