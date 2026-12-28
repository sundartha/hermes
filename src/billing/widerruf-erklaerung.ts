import type { z } from "zod";
import type { ERKLAERUNG } from "./widerruf-eingaben.ts";

export type Erklaerung = z.output<typeof ERKLAERUNG>;

export interface Widerruf extends Erklaerung {
  id: string;
  eingegangenAt: Date;
  rueckgaengigSchluessel: string;
}
