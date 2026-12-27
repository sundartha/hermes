import { WING_STATUS_CONNECTING, WING_STATUS_IDLE } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";
import { type FluegelGriff, mount } from "../gemeinsam/fluegel-animation.ts";

const WING_CANVAS_SIZE_PX = 72;
const WING_FPS_CAP = 60;

export class Fluegel {
  private griff: FluegelGriff | null = null;
  private still = false;

  setStatus(status: string): void {
    if (this.griff) this.griff.setStatus(status);
  }

  haltStill(still: boolean): void {
    this.still = still;
    this.griff?.haltStill(still);
  }

  anstossen(): void {
    this.setStatus(WING_STATUS_IDLE);
    this.setStatus(WING_STATUS_CONNECTING);
  }

  einhaengen(anzeige: Anzeige, status: string): void {
    const wirt = anzeige.element("[data-wing-canvas]");
    const bild = anzeige.element("[data-wing] img");
    if (!wirt || !bild) return;
    try {
      this.griff = mount(wirt, { size: WING_CANVAS_SIZE_PX, src: bild.src, image: bild, status, still: this.still, fpsCap: WING_FPS_CAP });
      const wing = anzeige.element("[data-wing]");
      if (wing?.style) wing.style.display = "none";
    } catch {
      this.griff = null;
    }
  }
}
