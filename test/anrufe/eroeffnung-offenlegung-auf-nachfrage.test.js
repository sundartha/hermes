import assert from "node:assert/strict";
import { test } from "node:test";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const EIGENE_NUMMER = "YOU ARE CALLING YOUR OWN PRINCIPAL. Disclosure sentence block.";

function teileVon(datei) {
  const prompt = agentKonfig(datei).agent.prompt.prompt;
  const [, nachSprechen] = prompt.split("HOW YOU SPEAK:\n");
  const [, nachBegruessung] = prompt.split("YOUR GREETING: ");
  const [abschnitt] = nachSprechen.split("\n");
  const [begruessung] = nachBegruessung.split("\n\n");
  return { prompt, abschnitt, begruessung };
}

function abschnittMitWert(prompt, wert) {
  const gerendert = prompt.replaceAll("{{callee_relation}}", wert);
  const nachUeberschrift = gerendert.split("HOW YOU SPEAK:\n")[1];
  return nachUeberschrift.split("\n")[0];
}

function ganzerAbschnittMitWert(prompt, wert) {
  const gerendert = prompt.replaceAll("{{callee_relation}}", wert);
  const nachUeberschrift = gerendert.split("HOW YOU SPEAK:\n")[1];
  return nachUeberschrift.split("\n\n")[0];
}

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: Eroeffnungs-Regel verbietet nur die unaufgeforderte Wiederholung`, () => {
    const { abschnitt, begruessung } = teileVon(datei);
    assert.match(begruessung, /Do not repeat or rephrase it\./, "das Wiederholungsverbot gilt nur fuer die gesprochene Begruessung im Abschnitt YOUR GREETING");
    assert.doesNotMatch(abschnitt, /repeat|rephrase/i, "HOW YOU SPEAK verbietet keine Wiederholung, damit die KI-Angabe auf Nachfrage moeglich bleibt");
    assert.doesNotMatch(abschnitt, /never repeat or rephrase any of it\./);
  });

  test(`${datei}: Eroeffnungs-Regel laesst auf Nachfrage die KI-Angabe zu`, () => {
    assert.match(teileVon(datei).abschnitt, /asked[^.]*AI|AI[^.]*asked/i);
  });

  test(`${datei}: Eroeffnungs-Regel gibt dem Rueckfall aus callee_relation Vorrang`, () => {
    const { abschnitt } = teileVon(datei);
    assert.doesNotMatch(abschnitt, /callee_relation/);
    assert.match(abschnitt, /any instruction above about dialling your own principal's number takes precedence over this rule/);
  });

  test(`${datei}: Eroeffnungs-Regel ist bei Drittnummer und eigener Nummer byte-gleich`, () => {
    const { prompt } = teileVon(datei);
    assert.equal(abschnittMitWert(prompt, ""), abschnittMitWert(prompt, EIGENE_NUMMER));
    assert.doesNotMatch(abschnittMitWert(prompt, ""), /in {2}takes/);
    assert.doesNotMatch(abschnittMitWert(prompt, EIGENE_NUMMER), /YOU ARE CALLING YOUR OWN PRINCIPAL/);
  });

  test(`${datei}: Platzhalter callee_relation bleibt in der Persona`, () => {
    assert.match(teileVon(datei).prompt.split("HOW YOU SPEAK:\n")[0], /\{\{callee_relation\}\}/);
  });

  test(`${datei}: Ganzer Abschnitt HOW YOU SPEAK ist bei leerer und gefuellter Beziehung gleich`, () => {
    const { prompt } = teileVon(datei);
    assert.ok(ganzerAbschnittMitWert(prompt, "").split("\n").length >= 2);
    assert.equal(ganzerAbschnittMitWert(prompt, ""), ganzerAbschnittMitWert(prompt, EIGENE_NUMMER));
  });
}
