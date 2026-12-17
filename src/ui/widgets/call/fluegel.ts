import { WING_STATUS_CONNECTING, WING_STATUS_IDLE } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";
import type { FluegelGriff, KartenFenster } from "./fenster.ts";

const WING_CANVAS_SIZE_PX = 72;
const WING_FPS_CAP = 60;

export class Fluegel {
  private griff: FluegelGriff | null = null;

  setStatus(status: string): void {
    if (this.griff) this.griff.setStatus(status);
  }

  anstossen(): void {
    this.setStatus(WING_STATUS_IDLE);
    this.setStatus(WING_STATUS_CONNECTING);
  }

  einhaengen(fenster: KartenFenster, anzeige: Anzeige, status: string): void {
    if (typeof fenster.HermesWingCanvas?.mount !== "function") return;
    const wirt = anzeige.element("[data-wing-canvas]");
    const bild = anzeige.element("[data-wing] img");
    if (!wirt || !bild) return;
    try {
      this.griff = fenster.HermesWingCanvas.mount(wirt, { size: WING_CANVAS_SIZE_PX, src: bild.src, image: bild, status, fpsCap: WING_FPS_CAP });
      const wing = anzeige.element("[data-wing]");
      if (wing?.style) wing.style.display = "none";
    } catch {
      this.griff = null;
    }
  }
}
