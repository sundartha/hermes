import { macheSchreibreihe, type Schreibreihe } from "./schreibreihe.ts";
import { macheSchreibvorgaenge, type Schreibvorgaenge } from "./schreibvorgaenge.ts";
import { macheWacheRegister, type WacheRegister } from "./wache-register.ts";

interface Schreibstand {
  schreibvorgaenge: Schreibvorgaenge;
  schreibreihe: Schreibreihe;
  wache: WacheRegister;
}

export function macheSchreibstand(): Schreibstand {
  const schreibvorgaenge = macheSchreibvorgaenge();
  return { schreibvorgaenge, schreibreihe: macheSchreibreihe(schreibvorgaenge), wache: macheWacheRegister() };
}
