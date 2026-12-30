import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE } from "../last/grafana-welt.js";
import { auswahlOben, PANELS, zeige } from "./dashboard-ansicht.js";
import { alleMessgroessen, sendetVon } from "./hermes-reihen.js";

const PRODUKTION = alleMessgroessen(DIENSTE.produktion, { menge: 1, dauerS: 0.4 });
const STAGING = alleMessgroessen(DIENSTE.test, { menge: 3, dauerS: 7 });
const FREMDER_DIENST = alleMessgroessen(DIENSTE.fremd, { menge: 7, dauerS: 30 });
const ALLE_DIENSTE = [...PRODUKTION, ...STAGING, ...FREMDER_DIENST];

test("Oben im Dashboard wählt der Betreiber die Umgebung: Produktion oder Staging, voreingestellt ist die Produktion", () => {
  assert.deepEqual(auswahlOben(), [{ titel: "Umgebung", moeglich: ["Produktion", "Staging"], voreingestellt: "Produktion", mehrereZugleich: false }]);
});

for (const { umgebung, anrufe } of [
  { umgebung: "Produktion", anrufe: 5 },
  { umgebung: "Staging", anrufe: 40 },
]) {
  test(`Meldet die Produktion heute 5 Anrufe und Staging 40, zeigt „Anrufe heute“ bei Auswahl ${umgebung} ${anrufe}`, async () => {
    const labels = { direction: "outbound", ergebnis: "angenommen" };
    const reihen = [...sendetVon(DIENSTE.produktion).stand("hermes_today_calls", labels, 5), ...sendetVon(DIENSTE.test).stand("hermes_today_calls", labels, 40)];
    assert.deepEqual(await zeige("Anrufe heute", { umgebung, reihen }), { "outbound angenommen": anrufe });
  });
}

for (const titel of PANELS) {
  test(`„${titel}“ zeigt je Umgebung einen eigenen Wert, in den kein anderer Dienst einfließt`, async () => {
    const nurProduktion = await zeige(titel, { umgebung: "Produktion", reihen: PRODUKTION });
    const nurStaging = await zeige(titel, { umgebung: "Staging", reihen: STAGING });
    assert.notEqual(Object.keys(nurProduktion).length, 0, "Die Produktion sendet, das Panel ist trotzdem leer");
    assert.notEqual(Object.keys(nurStaging).length, 0, "Staging sendet, das Panel ist trotzdem leer");
    assert.notDeepEqual(nurProduktion, nurStaging, "Beide Umgebungen zeigen dasselbe, obwohl sie Verschiedenes senden");
    assert.deepEqual(await zeige(titel, { umgebung: "Produktion", reihen: ALLE_DIENSTE }), nurProduktion, "Bei Auswahl Produktion fließen Werte anderer Dienste ein");
    assert.deepEqual(await zeige(titel, { umgebung: "Staging", reihen: ALLE_DIENSTE }), nurStaging, "Bei Auswahl Staging fließen Werte anderer Dienste ein");
  });
}

test("Fehlt in der Produktion jede Minute einmal der Preis bei ElevenLabs und bei Telnyx und scheitert einmal das Löschen, zeigt das Panel je 30 in 30 und 15 in 15 Minuten, ohne Staging", async () => {
  const fehlend = (dienst, quelle, jeMinute) => sendetVon(dienst).zaehler("hermes_cost_collect_failed_total", { quelle }, jeMinute);
  const reihen = [
    ...fehlend(DIENSTE.produktion, "elevenlabs", 1),
    ...fehlend(DIENSTE.produktion, "telnyx", 1),
    ...fehlend(DIENSTE.produktion, "loeschen", 1),
    ...fehlend(DIENSTE.test, "elevenlabs", 4),
    ...fehlend(DIENSTE.test, "telnyx", 4),
    ...fehlend(DIENSTE.test, "loeschen", 4),
  ];
  const werte = await zeige("Fehlende Anrufkosten je Quelle (je 15 min, ElevenLabs und Telnyx je 30 min)", { umgebung: "Produktion", reihen });
  assert.deepEqual(werte, { elevenlabs: 30, telnyx: 30, loeschen: 15 });
});

test("Beantworten zwei Server der Produktion je 60 Anfragen in der Minute, zeigt „HTTP-Anfragen je Route“ 2 je Sekunde", async () => {
  const labels = { route: "/api/calls", method: "GET", status_class: "2xx" };
  const server = (instanz) => sendetVon(DIENSTE.produktion, instanz).zaehler("hermes_http_server_duration_milliseconds_count", labels, 60);
  assert.deepEqual(await zeige("HTTP-Anfragen je Route", { umgebung: "Produktion", reihen: [...server("a"), ...server("b")] }), { "/api/calls": 2 });
});
