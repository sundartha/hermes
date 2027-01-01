import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { alteVersion, echtAusgerollt, IN_ORDNUNG, mitLink, nachschauMitTestuhr, neueVersion, NEUE_FEHLER, NICHT_GANZ, NICHT_GEPRUEFT, ohneLink, serverfehler, SOFORT, um } from "../helpers/nachschau-welt.js";
import { DIENSTE, UNERREICHBAR } from "../last/grafana-welt.js";
import { ZUGAENGE } from "../last/staging-zugaenge.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const ABO = "GET /api/self-service/billing/subscription";
const ABO_EINMAL = "- /api/self-service/billing/subscription: 1";
const NOCH_AELTERE_VERSION = "c".repeat(40);

let alt;
let neu;
let ausgaben;
before(async () => {
  ({ alt, neu, ausgaben } = await echtAusgerollt({ after }));
});

const gesund = () => [...alteVersion(alt), ...neueVersion(neu)];

const nachEinerStunde = (t, angaben = {}) => nachschauMitTestuhr(t, { reihen: gesund(), ausgaben, ...angaben });
const nurAbschluss = (aussage) => [ohneLink(neu, aussage)];
const sofortUndAbschluss = (sofort, aussage, abschluss) => [mitLink(neu, SOFORT, sofort), mitLink(neu, aussage, abschluss)];

test("Eine Stunde nach dem Ausrollen ohne Serverfehler steht genau eine Nachricht in Slack: in Ordnung", ZEITGRENZE, async (t) => {
  const { nachrichten, zugestellt } = await nachEinerStunde(t);
  assert.deepEqual(nachrichten, nurAbschluss(IN_ORDNUNG));
  assert.equal(zugestellt, true);
});

for (const [fall, reihen] of [
  ["während der Nachschau", () => neueVersion(neu, serverfehler(ABO, um("04:40:10")))],
  ["schon vor Beginn der Nachschau, während die Website noch ausgerollt wurde", () => neueVersion(neu, serverfehler(ABO, um("04:04:10")))],
  ["gleich beim Start der neuen Version", () => neueVersion(neu, serverfehler(ABO, um("04:02:20")))],
  ["und die Version davor hatte ihn zuletzt vor 30 Stunden", () => [...alteVersion(alt, serverfehler(ABO, um("22:01:00", "2027-01-13"))), ...neueVersion(neu, serverfehler(ABO, um("04:40:10")))]],
  ["und nur eine noch ältere Version hatte ihn in den 24 Stunden davor", () => [...alteVersion(NOCH_AELTERE_VERSION, serverfehler(ABO, um("23:00:00", "2027-01-14"))), ...neueVersion(neu, serverfehler(ABO, um("04:40:10")))]],
  ["und nur Staging hatte ihn vorher", () => [...alteVersion(alt, { ...serverfehler(ABO, um("23:00:00", "2027-01-14")), dienst: DIENSTE.test }), ...neueVersion(neu, serverfehler(ABO, um("04:40:10")))]],
]) {
  test(`Ein einzelner 502 steht mit Adresse, Commit, Lauf und Link zur Vorlage „Vorfall“ einmal sofort und einmal in der Abschlussmeldung in Slack: ${fall}`, ZEITGRENZE, async (t) => {
    const { nachrichten } = await nachEinerStunde(t, { reihen: [...gesund(), ...reihen()] });
    assert.deepEqual(nachrichten, sofortUndAbschluss(ABO_EINMAL, NEUE_FEHLER, ABO_EINMAL));
  });
}

test("Die Anzahl zählt alle Serverfehler einer Adresse zusammen, über GET und POST und beide Server", ZEITGRENZE, async (t) => {
  const reihen = [
    ...gesund(),
    ...neueVersion(neu, serverfehler("GET /api/calls", um("04:20:10"))),
    ...neueVersion(neu, serverfehler("POST /api/calls", um("04:30:10"), 2)),
    ...neueVersion(neu, { ...serverfehler("GET /api/calls", um("04:50:10"), 4), instanz: "neu-zwei" }),
  ];
  const { nachrichten } = await nachEinerStunde(t, { reihen });
  assert.deepEqual(nachrichten, sofortUndAbschluss("- /api/calls: 1", NEUE_FEHLER, "- /api/calls: 7"));
});

for (const [fall, reihen] of [
  ["die Version davor denselben Serverfehler vor 23 Stunden schon hatte", () => [...alteVersion(alt, serverfehler(ABO, um("05:01:00", "2027-01-14"))), ...neueVersion(neu, serverfehler(ABO, um("04:40:10"), 9))]],
  ["nur die Version davor beim Umschalten noch Serverfehler lieferte", () => alteVersion(alt, serverfehler(ABO, um("04:01:40")))],
  ["nur Staging Serverfehler liefert", () => neueVersion(neu, { ...serverfehler(ABO, um("04:40:10")), dienst: DIENSTE.test })],
  ["nur der Minutenverbrauch gewollt mit 503 antwortet", () => neueVersion(neu, serverfehler("GET /api/minutenverbrauch", um("04:40:10"), 3))],
  ["die neue Version nur Anfragen mit 4xx abweist", () => neueVersion(neu, { ...serverfehler(ABO, um("04:40:10"), 3), statusklasse: "4xx" })],
]) {
  test(`In Slack steht „in Ordnung“, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { nachrichten } = await nachEinerStunde(t, { reihen: [...gesund(), ...reihen()] });
    assert.deepEqual(nachrichten, nurAbschluss(IN_ORDNUNG));
  });
}

test("Wird derselbe Commit noch einmal ausgerollt, gelten nur Serverfehler als neu, die es vor diesem Ausrollen nicht gab", ZEITGRENZE, async (t) => {
  const reihen = [
    ...alteVersion(neu),
    ...neueVersion(neu),
    ...alteVersion(neu, serverfehler("GET /api/plans", um("02:00:00"), 5)),
    ...neueVersion(neu, serverfehler("GET /api/plans", um("04:30:10"))),
    ...neueVersion(neu, serverfehler(ABO, um("04:40:10"))),
  ];
  const { nachrichten } = await nachEinerStunde(t, { reihen, ausgaben: { ...ausgaben, vorher: neu } });
  assert.deepEqual(nachrichten, sofortUndAbschluss(ABO_EINMAL, NEUE_FEHLER, ABO_EINMAL));
});

const antwortet = (status, text) => () => ({ status, text });

for (const [fall, welt] of [
  ["Grafana den Zugang mit 401 ablehnt", () => ({ token: "falscher-token-nur-im-test" })],
  ["Grafana mit 500 antwortet", () => ({ stoerung: antwortet(500, "{}") })],
  ["Grafana etwas Unlesbares antwortet", () => ({ stoerung: antwortet(200, "<html>Wartung</html>") })],
  ["Grafana gar nicht antwortet", () => ({ stoerung: () => UNERREICHBAR })],
  ["die Adresse der Messwerte fehlt", () => ({ metrik: "" })],
  ["der Token der Messwerte fehlt", () => ({ token: "" })],
  ["die Adresse der Messwerte ungültig ist", () => ({ metrik: "keine Adresse" })],
  ["es von der Version davor keine Messwerte gibt", () => ({ reihen: neueVersion(neu) })],
  ["es von der neuen Version keine Messwerte gibt", () => ({ reihen: alteVersion(alt) })],
  ["nur die Frage, ob die neue Version noch sendet, mit 500 scheitert", () => ({ stoerung: ({ frage }) => (frage.includes("status_class") ? undefined : { status: 500, text: "{}" }) })],
]) {
  test(`In Slack steht „Nicht geprüft“ und nie „in Ordnung“, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { nachrichten, zugestellt } = await nachEinerStunde(t, welt());
    assert.deepEqual(nachrichten, nurAbschluss(NICHT_GEPRUEFT));
    assert.equal(zugestellt, true, "die zugestellte Meldung „Nicht geprüft“ lässt den Job grün");
  });
}

const gestoertBis = (endeMs) => ({ jetztMs }) => (jetztMs < endeMs ? { status: 500, text: "{}" } : undefined);

for (const [dauer, ende, aussage] of [
  ["9 Minuten", "05:22:00", IN_ORDNUNG],
  ["11 Minuten", "05:24:00", NICHT_GEPRUEFT],
]) {
  test(`Sind die Messwerte am Ende der Stunde ${dauer} lang nicht lesbar, steht in Slack: ${aussage}`, ZEITGRENZE, async (t) => {
    const { nachrichten } = await nachEinerStunde(t, { stoerung: gestoertBis(um(ende)) });
    assert.deepEqual(nachrichten, nurAbschluss(aussage));
  });
}

test("Geht eine weitere Version live, während die Messwerte nach der Stunde kurz nicht lesbar sind, gilt die Stunde trotzdem als ganz geprüft", ZEITGRENZE, async (t) => {
  const reihen = [...alteVersion(alt), ...neueVersion(neu, { lebtBisMs: um("05:12:00") })];
  const { nachrichten } = await nachEinerStunde(t, { reihen, stoerung: gestoertBis(um("05:20:00")) });
  assert.deepEqual(nachrichten, nurAbschluss(IN_ORDNUNG));
});

test("Sendet die neue Version am Ende der Stunde seit 2 Minuten nichts, gilt die Stunde als ganz geprüft", ZEITGRENZE, async (t) => {
  const { nachrichten } = await nachEinerStunde(t, { reihen: [...alteVersion(alt), ...neueVersion(neu, { lebtBisMs: um("05:09:00") })] });
  assert.deepEqual(nachrichten, nurAbschluss(IN_ORDNUNG));
});

for (const [fall, bis] of [
  ["gut 3 Minuten", "05:08:00"],
  ["40 Minuten", "04:31:00"],
]) {
  test(`Sendet die neue Version am Ende der Stunde seit ${fall} nichts mehr, steht in Slack, dass nicht die ganze Stunde geprüft ist`, ZEITGRENZE, async (t) => {
    const { nachrichten } = await nachEinerStunde(t, { reihen: [...alteVersion(alt), ...neueVersion(neu, { lebtBisMs: um(bis) })] });
    assert.deepEqual(nachrichten, nurAbschluss(NICHT_GANZ));
  });
}

test("Sendet die neue Version nichts mehr, nennt die Abschlussmeldung in Slack die Serverfehler bis dahin und den Link zur Vorlage „Vorfall“", ZEITGRENZE, async (t) => {
  const lebtBisMs = um("04:31:00");
  const reihen = [...alteVersion(alt), ...neueVersion(neu, { lebtBisMs }), ...neueVersion(neu, { ...serverfehler(ABO, um("04:20:10")), lebtBisMs })];
  const { nachrichten } = await nachEinerStunde(t, { reihen });
  assert.deepEqual(nachrichten, sofortUndAbschluss(ABO_EINMAL, NICHT_GANZ, ABO_EINMAL));
});

for (const [fall, stoerung] of [
  ["Serverfehler gefunden sind", undefined],
  ["Grafana nicht antwortet", () => UNERREICHBAR],
]) {
  test(`Im öffentlichen Protokoll stehen weder Adressen noch Anzahlen noch der Zugang zu den Messwerten, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const reihen = [...gesund(), ...neueVersion(neu, serverfehler(ABO, um("04:40:10"), 4711))];
    const { protokoll, geheim } = await nachEinerStunde(t, { reihen, stoerung });
    const verraten = ["billing", "4711", ...geheim].filter((wert) => protokoll.lesbar().includes(wert));
    assert.deepEqual(verraten, [], protokoll.lesbar());
  });
}

test("GitHub macht Adresse und Token der Messwerte im Protokoll unkenntlich", ZEITGRENZE, async (t) => {
  const { protokoll, geheim } = await nachEinerStunde(t);
  const unkenntlich = protokoll.unkenntlichGemacht();
  assert.ok(unkenntlich.includes(ZUGAENGE.STAGING_METRIK_TOKEN), "Token der Messwerte");
  assert.ok(unkenntlich.some((wert) => wert.includes(geheim[0])), "Adresse der Messwerte");
});
