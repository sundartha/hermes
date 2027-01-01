import assert from "node:assert/strict";
import { test } from "node:test";

import { ergebnisText } from "../../tools/deploy-weg/ausrollen.mjs";

const COMMIT = "a".repeat(40);
const LAUF = "https://github.com/o/r/actions/runs/78";
const OFFEN = "GET /api/state erwartet 403, ist 200, OFFEN";
const MCP = "POST /mcp tools/list ohne Anmeldung: HTTP 200, erwartet 401";
const NUR_SERVER = "Nur der Server ist ausgerollt, die Website ist nicht als live bestätigt.";

for (const [fall, stand, zeilen] of [
  ["kein Dienst beauftragt", { server: "", website: "", pruefung: "" }, ["Nicht ausgerollt, in der Produktion hat sich nichts geändert."]],
  ["Server beauftragt, Ausgang offen", { server: "beauftragt", website: "", pruefung: "" }, ["Unklar, ob ausgerollt: Der Server kann noch live gehen oder schon live sein, bitte bei Render nachsehen. Die Website blieb unberührt."]],
  ["Server sicher gescheitert", { server: "gescheitert", website: "", pruefung: "" }, ["Nicht ausgerollt: Der Server ist nicht als live bestätigt, die Website blieb unberührt."]],
  ["Server live, Website nicht beauftragt, Prüfung in Ordnung", { server: "live", website: "", pruefung: "in_ordnung" }, [`${NUR_SERVER} Prüfung in Ordnung.`]],
  ["Server live, Website nicht live, Prüfung in Ordnung", { server: "live", website: "beauftragt", pruefung: "in_ordnung" }, [`${NUR_SERVER} Prüfung in Ordnung.`]],
  ["Server live, Website nicht live, Abweichung", { server: "live", website: "beauftragt", pruefung: "abweichungen", abweichungen: [OFFEN] }, [`${NUR_SERVER} Die Prüfung fand Abweichungen:`, `- ${OFFEN}`]],
  ["Server live, Website nicht live, Prüfung ohne Ergebnis", { server: "live", website: "beauftragt", pruefung: "" }, [`${NUR_SERVER} Prüfung nicht abgeschlossen.`]],
  ["beide live, Prüfung in Ordnung", { server: "live", website: "live", pruefung: "in_ordnung" }, ["Ausgerollt. Prüfung in Ordnung."]],
  ["beide live, zwei Abweichungen", { server: "live", website: "live", pruefung: "abweichungen", abweichungen: [OFFEN, MCP] }, ["Ausgerollt. Die Prüfung fand Abweichungen:", `- ${OFFEN}`, `- ${MCP}`]],
  ["beide live, Prüfung abgebrochen, eine Abweichung schon gefunden", { server: "live", website: "live", pruefung: "", abweichungen: [MCP] }, ["Ausgerollt. Prüfung nicht abgeschlossen, bisher mit Abweichungen:", `- ${MCP}`]],
  ["beide live, Prüfung ohne Ergebnis", { server: "live", website: "live", pruefung: "" }, ["Ausgerollt. Prüfung nicht abgeschlossen."]],
]) {
  test(`Die Meldung zum Ausrollen sagt, was in der Produktion läuft: ${fall}`, () => {
    assert.equal(ergebnisText({ commit: COMMIT, abweichungen: [], laufUrl: LAUF, ...stand }), [...zeilen, `Commit: ${COMMIT}`, `Lauf: ${LAUF}`].join("\n"));
  });
}

test("Steht noch kein Commit fest, sagt die Meldung zum Ausrollen das", () => {
  assert.equal(
    ergebnisText({ commit: "", server: "", website: "", pruefung: "", abweichungen: [], laufUrl: LAUF }),
    ["Nicht ausgerollt, in der Produktion hat sich nichts geändert.", "Commit: keiner gewählt", `Lauf: ${LAUF}`].join("\n"),
  );
});
