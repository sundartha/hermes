import { feld } from "./ist-objekt.ts";
import { loescheWecker, stelleWecker } from "./zeitquelle.ts";

const RESULT_RETRY_MS = 3000;
const MAX_CONSECUTIVE_RPC_ERRORS = 3;

export function isAwaitPlaceholder(daten: unknown): boolean {
  return feld(daten, "result_pending") === true;
}

export class Nachfrage {
  private readonly frage: () => void;
  private wecker: ReturnType<typeof stelleWecker> | null = null;
  private fehlerInFolge = 0;

  constructor(frage: () => void) {
    this.frage = frage;
  }

  plane(): void {
    if (this.wecker !== null) return;
    this.wecker = stelleWecker(() => {
      this.wecker = null;
      this.frage();
    }, RESULT_RETRY_MS);
  }

  beende(): void {
    if (this.wecker === null) return;
    loescheWecker(this.wecker);
    this.wecker = null;
  }

  gelungen(): void {
    this.fehlerInFolge = 0;
  }

  endgueltigGescheitert(): boolean {
    this.fehlerInFolge += 1;
    if (this.fehlerInFolge < MAX_CONSECUTIVE_RPC_ERRORS) return false;
    this.beende();
    return true;
  }
}
