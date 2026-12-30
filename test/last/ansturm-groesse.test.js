import assert from "node:assert/strict";
import test from "node:test";

import { groesseAusPlan } from "../../scripts/last/produktionsgroesse.mjs";
import { fahreAblauf, ladeLasttest, nachbauNachts, VON_HAND, zusammenfassungDesAnsturms } from "../helpers/lasttest-reihe.js";
import { PRODUKTION_IN_RENDER_GROESSE, produktionsDatenbank, produktionsDienst } from "./produktion-soll.js";

for (const [plan, erwartet] of [
  ["0.1c-256mb", { cpu: 0.1, speicherMb: 256 }],
  ["0.5c-512mb", { cpu: 0.5, speicherMb: 512 }],
  ["0.5c-1g", { cpu: 0.5, speicherMb: 1024 }],
  ["2c-4g", { cpu: 2, speicherMb: 4096 }],
  ["16c-32gb", { cpu: 16, speicherMb: 32_768 }],
  ["basic_256mb", { cpu: 0.1, speicherMb: 256 }],
  ["basic_1gb", { cpu: 0.5, speicherMb: 1024 }],
  ["pro_4gb", { cpu: 1, speicherMb: 4096 }],
  ["basic_4gb", { cpu: 2, speicherMb: 4096 }],
]) {
  test(`Größe aus dem Plan von Render: ${plan} sind ${erwartet.cpu} CPU und ${erwartet.speicherMb} MB`, () => {
    assert.deepEqual(groesseAusPlan(plan), erwartet);
  });
}

for (const [plan, genannt] of [
  ["pro_999gb", "pro_999gb"],
  ["starter", "starter"],
  ["x0.5c-512mb", "x0.5c-512mb"],
  ["0.5c-512mb-neu", "0.5c-512mb-neu"],
  ["0c-256mb", "0c-256mb"],
  ["", "„“"],
  [{ nichtGemessen: "Render gibt HTTP 500" }, "Render gibt HTTP 500"],
]) {
  test(`Größe aus dem Plan von Render: ${JSON.stringify(plan)} ist keine Größe, und die Meldung nennt den Wert`, () => {
    assert.throws(() => groesseAusPlan(plan), (fehler) => fehler.message.includes(genannt));
  });
}

const GELESEN = PRODUKTION_IN_RENDER_GROESSE.produktion;
const mitServer = (details) => ({ ...GELESEN, dienst: { status: 200, koerper: produktionsDienst({ plan: "0.5c-512mb", numInstances: 2, ...details }) } });
const GESTOERT = Object.freeze({ status: 500, koerper: { message: "failed" } });

for (const [fall, beiRender, grund] of [
  ["kennt der Lasttest den Plan des Servers nicht", { produktion: mitServer({ plan: "starter" }) }, /starter/],
  ["kennt der Lasttest den Plan der Datenbank nicht", { produktion: { ...GELESEN, datenbanken: [produktionsDatenbank({ plan: "pro_999gb" })] } }, /pro_999gb/],
  ["gibt Render den Server nicht heraus", { produktion: { ...GELESEN, dienst: GESTOERT } }, /HTTP 500/],
  ["gibt Render die Datenbank nicht heraus", { produktion: { ...GELESEN, datenbank: GESTOERT } }, /HTTP 500/],
  ["nennt Render keine Zahl der Server", { produktion: mitServer({ numInstances: undefined }) }, /Render nennt keinen Wert/],
  ["fehlt der Schlüssel für Render", { ...PRODUKTION_IN_RENDER_GROESSE, renderSchluessel: "" }, /RENDER_API_KEY fehlt/],
]) {
  test(`Ansturm von Hand: ${fall}, ist der Lauf rot, nennt den Grund und misst nichts`, async () => {
    const { jobs, ergebnisse } = await fahreAblauf(VON_HAND("ansturm"), beiRender);
    assert.deepEqual({ jobs, groesse: ergebnisse.groesse?.result }, { jobs: ["groesse"], groesse: "failure" });
    assert.match(ergebnisse.groesse.ausgabe, grund);
  });
}

test("Ansturm in der Nacht: gibt Render den Server nicht heraus, startet kein Durchgang und keine Zusammenfassung, der Vergleich läuft trotzdem", async () => {
  const { jobs, ergebnisse } = await nachbauNachts({ produktion: { ...GELESEN, dienst: GESTOERT } });
  assert.deepEqual({ jobs, groesse: ergebnisse.groesse.result }, { jobs: ["vergleich", "groesse"], groesse: "failure" });
});

test("Ansturm von Hand: antwortet die Produktion gerade nicht auf /healthz, misst er trotzdem, denn für die Größe genügt Render", async () => {
  const { jobs } = await fahreAblauf(VON_HAND("ansturm"), { produktion: { ...GELESEN, healthz: "keine Antwort" } });
  assert.deepEqual(jobs, ["groesse", "ansturm", zusammenfassungDesAnsturms(ladeLasttest()).name]);
});
