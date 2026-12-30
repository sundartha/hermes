import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { echtesDockerMitEingriff, mitBeobachter, nachbauBisZumEnde, ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 480_000;
const EXIT_SIGINT = 130;
const EXIT_SIGTERM = 143;
const TEILE_MIT_CONTAINER = 2;

const SIGNAL_KURZ_BEVOR_DOCKER_HERMES_ANLEGT = '"run "*" node:"*) kill -INT "$PPID"; sleep 2 ;;';

function pruefeAufgeraeumt(lauf, docker) {
  assert.equal(docker.gestartet().length, TEILE_MIT_CONTAINER, `Postgres und Hermes wurden gestartet:\n${lauf.ausgabe}`);
  assert.deepEqual(lauf.uebrigeProzesse, [], "Ersatz-Server, Lasttreiber und Docker-Aufrufe sind mit dem Programm beendet");
  assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr, auch keinen gestoppten");
}

test("Nachbau: SIGTERM während der Last beendet Lasttreiber und Ersatz-Server, entfernt die Container und endet mit 143", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t);
  const { argumente, ergebnisDatei, beobachtung } = mitBeobachter("abgebrochen");
  const lauf = await nachbauBisZumEnde(t, argumente, docker);
  beobachtung(lauf);
  pruefeAufgeraeumt(lauf, docker);
  assert.equal(lauf.status, EXIT_SIGTERM, lauf.ausgabe);
  assert.ok(!existsSync(ergebnisDatei), "eine abgebrochene Last hinterlässt keine Ergebnisdatei");
});

test("Nachbau: SIGINT, während der Container von Hermes gerade entsteht, lässt auch diesen nicht zurück und endet mit 130", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t, () => SIGNAL_KURZ_BEVOR_DOCKER_HERMES_ANLEGT);
  const lauf = await nachbauBisZumEnde(t, mitBeobachter("scheitert").argumente, docker);
  pruefeAufgeraeumt(lauf, docker);
  assert.equal(lauf.status, EXIT_SIGINT, lauf.ausgabe);
});

test("Nachbau: endet Hermes während der Last, entsteht keine Ergebnisdatei, und die Meldung nennt Hermes mit seinen letzten Protokollzeilen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t);
  const { argumente, ergebnisDatei, beobachtung } = mitBeobachter("hermes-endet");
  const lauf = await nachbauBisZumEnde(t, argumente, docker);
  const { protokoll: hermesProtokoll } = beobachtung(lauf);
  assert.ok(!existsSync(ergebnisDatei), "ohne Hermes ist die Messung wertlos und wird nicht geschrieben");
  assert.notEqual(lauf.status, 0, lauf.ausgabe);
  const zeilen = lauf.ausgabe.split("\n").map((zeile) => zeile.trim());
  assert.match(zeilen.filter((zeile) => !hermesProtokoll.includes(zeile)).join("\n"), /\bHermes\b/, "die Meldung nennt den Teil, der ausgefallen ist");
  assert.ok(zeilen.includes(hermesProtokoll.at(-1)), `die Meldung zeigt die letzte Protokollzeile von Hermes (${hermesProtokoll.at(-1)}):\n${lauf.ausgabe}`);
  pruefeAufgeraeumt(lauf, docker);
});
