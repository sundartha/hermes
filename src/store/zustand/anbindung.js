import * as nummern from "./nummern.ts";

export function zustandsFunktionen(speicher) {
  const schreibend = (funktion) => (...argumente) => {
    const { ergebnis, geaendert } = funktion(speicher.load(), ...argumente);
    if (geaendert) speicher.save();
    return ergebnis;
  };
  return {
    registrierungAnhaengen: schreibend(nummern.registrierungAnhaengen),
    ersatzNummerAnfordern: schreibend(nummern.ersatzNummerAnfordern),
  };
}
