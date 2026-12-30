import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE } from "../last/grafana-welt.js";
import { reihe } from "../last/prometheus-nachbau.js";
import { meldetNachWartezeit } from "./alarm-auswertung.js";

const MINUTE_S = 60;
const SEIT_MINUTEN = 90;

const gezaehlt = (quelle, standVorMinuten) => reihe("hermes_cost_collect_failed_total", { instance: `${DIENSTE.produktion}-68f8bd56b6-a`, job: "hermes", quelle }, (vorS) => standVorMinuten(vorS / MINUTE_S));
const einmalVorEinerStunde = (vorMinuten) => (vorMinuten <= 60 ? 1 : 0);
const jedeMinuteSeitEinerStunde = (vorMinuten) => Math.max(0, 60 - Math.floor(vorMinuten));
const nie = () => 0;

const LAGEN = [
  { lage: "bei genau einem Anruf fehlt der Betrag von ElevenLabs", erwartet: "meldet", reihen: [gezaehlt("elevenlabs", einmalVorEinerStunde)] },
  { lage: "bei genau einem Anruf fehlt der Betrag von Telnyx", erwartet: "meldet", reihen: [gezaehlt("telnyx", einmalVorEinerStunde)] },
  { lage: "ein Löschen bei ElevenLabs scheitert einmal und gelingt eine Minute später", erwartet: "meldet nicht", reihen: [gezaehlt("loeschen", einmalVorEinerStunde)] },
  { lage: "das Löschen bei ElevenLabs scheitert seit einer Stunde jede Minute", erwartet: "meldet", reihen: [gezaehlt("loeschen", jedeMinuteSeitEinerStunde)] },
  { lage: "es fehlt nichts", erwartet: "meldet nicht", reihen: [gezaehlt("elevenlabs", nie), gezaehlt("telnyx", nie), gezaehlt("loeschen", nie)] },
];

for (const { lage, erwartet, reihen } of LAGEN)
  test(`Der Alarm für fehlende Anrufkosten ${erwartet}: ${lage}`, async () => {
    const { ergebnis, gemessen } = await meldetNachWartezeit("anrufkosten-fehlen", reihen, { seitMinuten: SEIT_MINUTEN });
    assert.equal(ergebnis, erwartet, gemessen);
  });
