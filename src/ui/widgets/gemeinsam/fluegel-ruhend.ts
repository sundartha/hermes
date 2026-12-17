import type { FluegelOptionen, Wirt } from "./fluegel-animation.ts";

const RUHE_GROESSE_PX = 86;
const RUHE_BILDRATE = 24;

interface Element extends Wirt {
  readonly dataset?: { readonly wingSize?: string };
  readonly src: string;
  readonly style: { display: string };
}

interface Fenster<Wirt> {
  readonly HermesWingCanvas?: { mount?: (host: Wirt, opts: FluegelOptionen) => unknown };
}

interface Dokument<Wirt> {
  querySelector(auswahl: string): (Element & Wirt) | null;
}

export function setzeRuhendenFluegel<Wirt>(fenster: Fenster<Wirt>, dokument: Dokument<Wirt>): void {
  const engine = fenster.HermesWingCanvas;
  if (typeof engine?.mount !== "function") return;
  const host = dokument.querySelector("[data-wing-canvas]");
  const bild = dokument.querySelector(".wing img");
  if (!host || !bild) return;
  const size = Number(host.dataset?.wingSize) || RUHE_GROESSE_PX;
  try {
    engine.mount(host, { size, fpsCap: RUHE_BILDRATE, status: "idle", src: bild.src });
    const fluegel = dokument.querySelector(".wing");
    if (fluegel) fluegel.style.display = "none";
  } catch {}
}
