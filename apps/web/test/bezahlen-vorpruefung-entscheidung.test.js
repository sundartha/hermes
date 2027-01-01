import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { naechsterSchritt } from "../src/scripts/bezahlen/vorpruefung.js";

const NOW = "die jetzigen Angaben";
const EARLIER = "frühere Angaben";
const complete = { vollstaendig: true, schluessel: NOW, stand: null, anlass: "eingabe", nurNachKlick: false };
const answered = (ergebnis, schluessel = NOW) => ({ schluessel, ergebnis });

describe("Apple Pay auf der Bezahlseite: Was als Nächstes geschieht, wenn der Kunde etwas eingibt oder auf Apple Pay klickt", () => {
  for (const { what, given, step } of [
    { what: "Es fehlt eine Angabe, und der Kunde tippt: Apple Pay bleibt zu", given: { vollstaendig: false }, step: "gesperrt" },
    { what: "Es fehlt eine Angabe, und der Kunde klickt: Apple Pay bleibt zu", given: { vollstaendig: false, anlass: "klick" }, step: "gesperrt" },
    { what: "Es fehlt eine Angabe, obwohl der Server vorher Ja gesagt hat: Apple Pay bleibt zu", given: { vollstaendig: false, stand: answered("frei") }, step: "gesperrt" },
    { what: "Der Server hat zu diesen Angaben Ja gesagt: Apple Pay ist frei", given: { stand: answered("frei") }, step: "frei" },
    { what: "Der Server hat Ja gesagt, auch in einer Kasse, die erst nach einem Klick fragt: Apple Pay ist frei", given: { stand: answered("frei"), nurNachKlick: true }, step: "frei" },
    { what: "Die Prüfung läuft noch, und der Kunde tippt: Die Seite wartet", given: { stand: answered("laeuft") }, step: "wartet" },
    { what: "Die Prüfung läuft noch, und der Kunde klickt: Die Seite wartet und fragt nicht doppelt", given: { stand: answered("laeuft"), anlass: "klick" }, step: "wartet" },
    { what: "Der Server hat abgelehnt, und der Kunde ändert etwas anderes: Apple Pay bleibt zu, ohne neue Anfrage", given: { stand: answered("abgelehnt") }, step: "gesperrt" },
    { what: "Der Server hat abgelehnt, und der Kunde klickt: Die Seite fragt neu", given: { stand: answered("abgelehnt"), anlass: "klick" }, step: "fragen" },
    { what: "Alles ist da, und niemand hat gefragt: Die Seite fragt von selbst", given: {}, step: "fragen" },
    { what: "Alles ist da, niemand hat gefragt, und der Kunde klickt: Die Seite fragt", given: { anlass: "klick" }, step: "fragen" },
    { what: "Das Ja galt für andere Angaben: Die Seite fragt neu", given: { stand: answered("frei", EARLIER) }, step: "fragen" },
    { what: "Die Ablehnung galt für andere Angaben: Die Seite fragt neu", given: { stand: answered("abgelehnt", EARLIER) }, step: "fragen" },
    { what: "Es läuft noch eine Prüfung zu anderen Angaben: Die Seite fragt neu", given: { stand: answered("laeuft", EARLIER) }, step: "fragen" },
    { what: "Die Kasse wurde nach einer abgelaufenen neu geladen: Ohne Klick fragt die Seite nicht", given: { nurNachKlick: true }, step: "gesperrt" },
    { what: "Die Kasse wurde neu geladen, und das Ja galt für andere Angaben: Ohne Klick fragt die Seite nicht", given: { nurNachKlick: true, stand: answered("frei", EARLIER) }, step: "gesperrt" },
    { what: "Die Kasse wurde nach einer abgelaufenen neu geladen, und der Kunde klickt: Die Seite fragt", given: { nurNachKlick: true, anlass: "klick" }, step: "fragen" },
  ]) {
    test(what, () => {
      assert.equal(naechsterSchritt({ ...complete, ...given }), step);
    });
  }
});
