import assert from "node:assert/strict";

import * as anrufe from "../../src/anrufe/eingang.ts";

const wieImStart = { texte: null };

export function texteWieImStart() {
  assert.equal(
    typeof anrufe.erzeugeTexte,
    "function",
    "src/anrufe/eingang.ts reicht erzeugeTexte weiter, damit die MCP-Werkzeuge die Texterzeugung wie im Start übergeben bekommen",
  );
  wieImStart.texte ??= anrufe.erzeugeTexte(anrufe.makeSpeicherTexteErzeugt());
  return wieImStart.texte;
}

export const mitTexterzeugung = (optionen) => ({ ...optionen, texte: texteWieImStart() });
