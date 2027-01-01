import assert from "node:assert/strict";
import { resolve } from "node:path";
import { after, before, test } from "node:test";

import { alteVersion, BEGINN_DER_NACHSCHAU, echtAusgerollt, nachschauImAblauf, neueVersion, serverfehler, um, umgebungDerNachschau } from "../helpers/nachschau-welt.js";
import { slackKanal } from "../helpers/slack-kanal.js";
import { ABGEBROCHEN, bashSchritt, GRUEN, laeuft, ROT, workflow } from "../helpers/workflow-ausdruck.js";
import { starteGrafana } from "../last/grafana-welt.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const WURZEL = resolve(import.meta.dirname, "../..");
const ZEITRAFFER = new URL("./zeitraffer-vorspann.mjs", import.meta.url).href;

let ausgerollt;
before(async () => {
  ausgerollt = await echtAusgerollt({ after });
});

function startetNach(server, { result, status }) {
  return laeuft(nachschauImAblauf().job.if, { needs: { ausrollen: { result, outputs: { ...ausgerollt.ausgaben, server } } } }, status);
}

test("Der Ablauf gibt nach dem Ausrollen weiter, dass der Server live ist und welcher Commit vorher und jetzt läuft", () => {
  const { alt, neu, ausgaben } = ausgerollt;
  const { server, commit, vorher } = ausgaben;
  assert.deepEqual({ server, commit, vorher }, { server: "live", commit: neu, vorher: alt });
});

for (const [fall, server, ende, startet] of [
  ["läuft, wenn das Ausrollen grün ist", "live", { result: "success", status: GRUEN }, true],
  ["läuft, wenn der Server live ist und nur Website oder Prüfung rot sind", "live", { result: "failure", status: ROT }, true],
  ["läuft nicht, wenn das Ausrollen abgelehnt wurde", "", { result: "failure", status: ROT }, false],
  ["läuft nicht, wenn der Server gescheitert ist", "gescheitert", { result: "failure", status: ROT }, false],
  ["läuft nicht, wenn unklar ist, ob der Server live ist", "beauftragt", { result: "failure", status: ROT }, false],
  ["läuft nicht, wenn jemand den Lauf abbricht", "live", { result: "cancelled", status: ABGEBROCHEN }, false],
]) {
  test(`Die Nachschau ${fall}`, () => {
    assert.equal(startetNach(server, ende), startet);
  });
}

test("Die Nachschau wartet auf das Ausrollen, braucht keine eigene Freigabe und darf auf GitHub nur den Code lesen", () => {
  const { needs, environment, permissions } = nachschauImAblauf().job;
  assert.deepEqual({ needs: [needs].flat(), environment, permissions }, { needs: ["ausrollen"], environment: undefined, permissions: { contents: "read" } });
});

test("Ein zweites Ausrollen kann starten, während die Nachschau des ersten noch läuft", () => {
  const { concurrency } = nachschauImAblauf().job;
  assert.deepEqual({ nachschau: concurrency, ganzerAblauf: workflow("ausrollen.yml").concurrency }, { nachschau: undefined, ganzerAblauf: undefined });
});

test("GitHub beendet die Nachschau nicht, bevor die Stunde und die zehn Minuten für neue Versuche vorbei sind", () => {
  assert.equal(nachschauImAblauf().job["timeout-minutes"], 80);
});

async function echterSchritt(t, slack) {
  const { alt, neu, ausgaben } = ausgerollt;
  const grafana = await starteGrafana(t, [...alteVersion(alt), ...neueVersion(neu), ...neueVersion(neu, serverfehler("GET /api/calls", um("04:40:10")))]);
  const umgebung = { ...umgebungDerNachschau({ ausgaben, slack, metrik: grafana.adresse }), NODE_OPTIONS: `--import=${ZEITRAFFER}`, ZEITRAFFER_AB: String(BEGINN_DER_NACHSCHAU) };
  const { job, schritt } = nachschauImAblauf();
  const { status, ausgabe } = await bashSchritt(schritt, { cwd: WURZEL, umgebung });
  const verziehen = job["continue-on-error"] === true || schritt["continue-on-error"] === true;
  return { rot: status !== 0 && !verziehen, ausgabe };
}

test("Der Schritt im Ablauf schreibt neue Serverfehler sofort und nach einer Stunde in Slack und ist danach grün", ZEITGRENZE, async (t) => {
  const { adresse, nachrichten } = await slackKanal(t);
  const { rot, ausgabe } = await echterSchritt(t, adresse);
  const anfaenge = nachrichten.map((text) => text.split("\n").slice(0, 2));
  assert.deepEqual(
    anfaenge,
    [
      ["Neue Serverfehler nach dem Ausrollen.", "- /api/calls: 1"],
      ["Eine Stunde nach dem Ausrollen: neue Serverfehler.", "- /api/calls: 1"],
    ],
    ausgabe,
  );
  assert.equal(rot, false, ausgabe);
});

test("Nimmt Slack weder die Sofortmeldung noch die Abschlussmeldung an, kommt jede nur einmal und die Nachschau ist rot", ZEITGRENZE, async (t) => {
  const { adresse, nachrichten } = await slackKanal(t, 500);
  const { rot, ausgabe } = await echterSchritt(t, adresse);
  assert.match(ausgabe, /Slack: nicht zugestellt \(HTTP 500\)/);
  assert.deepEqual({ rot, nachrichten: nachrichten.length }, { rot: true, nachrichten: 2 }, ausgabe);
});

test("Fehlt die Adresse von Slack, ist die Nachschau rot und das Protokoll nennt den Grund", ZEITGRENZE, async (t) => {
  const { rot, ausgabe } = await echterSchritt(t, "");
  assert.match(ausgabe, /Slack: übersprungen \(SLACK_ALERT_URL fehlt\)/);
  assert.equal(rot, true, ausgabe);
});
