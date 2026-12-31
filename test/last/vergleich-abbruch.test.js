import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { dockerMitschrift, echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { commitMitStartbefehl, npmAufBeidenSeiten, npmMitPaketenDesLaufs, npmOhneInstallation, pruefeAufgeraeumt, pruefeGrundBeiSeite, standDesLaufs, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_INSTALLATION_MS = 120_000;
const ZEITGRENZE_MS = 480_000;
const EXIT_SIGTERM = 143;
const EXIT_DER_LAST = 7;
const CONTAINER_BEIDER_SEITEN = 4;
const ORDNER_IM_CONTAINER = "/gemeinsam";
const MARKE = "alte-seite-hat-geantwortet";
const HERMES_MELDET_ERSTE_ANTWORT = `node -e "require('node:http').createServer((anfrage, antwort) => antwort.end('ok', () => require('node:fs').writeFileSync('${ORDNER_IM_CONTAINER}/${MARKE}', ''))).listen(process.env.PORT, '127.0.0.1')"`;
const HERMES_SCHEITERT_NACH_DIESER_ANTWORT = `until [ -e ${ORDNER_IM_CONTAINER}/${MARKE} ]; do sleep 0.1; done; echo 'Probe: Hermes startet nicht' >&2; exit 1`;

const { repo } = standDesLaufs();
const ALT = weitererCommit(repo, "alter Stand");
const NEU = weitererCommit(repo, "neuer Stand");
const STAENDE = [`--alt=${ALT}`, `--neu=${NEU}`];

test("Lasttest: SIGTERM während der Installation endet mit 143, erst wenn npm auf beiden Seiten beendet ist, und lässt keinen Ordner zurück", { timeout: ZEITGRENZE_INSTALLATION_MS }, async (t) => {
  const docker = dockerMitschrift();
  const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit: ALT, tut: 'kill -TERM "$PPID"' });
  const lauf = await vergleiche(t, { repo, staende: STAENDE, pfad: npm.pfad });
  assert.deepEqual(npm.installiert(), [ALT, NEU].sort(), `beide Seiten installieren gleichzeitig:\n${lauf.ausgabe}`);
  assert.equal(lauf.status, EXIT_SIGTERM, lauf.ausgabe);
  pruefeAufgeraeumt(lauf);
});

test("Lasttest: startet Hermes nur auf der neuen Seite nicht, nennt der Lauf sie und räumt auch die alte weg, die schon läuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const alt = commitMitStartbefehl(repo, "sofort bereit", HERMES_MELDET_ERSTE_ANTWORT);
  const neu = commitMitStartbefehl(repo, "startet nicht", HERMES_SCHEITERT_NACH_DIESER_ANTWORT);
  const gemeinsam = neuerTempOrdner();
  const docker = echtesDockerMitEingriff(t, (echtes) => `"run "*" node:"*) shift; exec '${echtes}' run --volume '${gemeinsam}:${ORDNER_IM_CONTAINER}' "$@" ;;`);
  const lauf = await vergleiche(t, { repo, staende: [`--alt=${alt}`, `--neu=${neu}`], pfad: npmOhneInstallation(docker.pfad) });
  assert.equal(docker.gestartet().length, CONTAINER_BEIDER_SEITEN, `beide Seiten wurden gestartet:\n${lauf.ausgabe}`);
  assert.ok(existsSync(join(gemeinsam, MARKE)), `Hermes auf der alten Seite lief und antwortete, bevor die neue scheiterte:\n${lauf.ausgabe}`);
  pruefeGrundBeiSeite(lauf, { seite: "neu", andere: "alt", grund: /Hermes/ });
  assert.ok(lauf.ausgabe.includes("Probe: Hermes startet nicht"), `das Protokoll zeigt die letzten Zeilen von Hermes:\n${lauf.ausgabe}`);
  assert.ok(!lauf.zusammenfassung.includes("Probe: Hermes startet nicht"), "die öffentliche Zusammenfassung zeigt keine Protokollzeilen von Hermes");
  assert.deepEqual(lauf.protokoll, [], "ohne beide Seiten beginnt keine Last");
  pruefeAufgeraeumt(lauf, docker);
});

test("Lasttest: scheitert die Last der neuen Seite in Runde 2, wird die alte gleich beendet, und die Ergebnisse von Runde 1 bleiben liegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t);
  const last = { [ALT]: { ms: 1000, verhalten: { 2: "haengt" } }, [NEU]: { ms: 500, verhalten: { 2: { exit: EXIT_DER_LAST } } } };
  const lauf = await vergleiche(t, { repo, staende: STAENDE, pfad: npmMitPaketenDesLaufs(docker.pfad), last });
  pruefeGrundBeiSeite(lauf, { seite: "neu", andere: "alt", grund: new RegExp(`\\b${EXIT_DER_LAST}\\b`) });
  assert.deepEqual(lauf.dateien, ["bericht.md", "runde-1-alt.json", "runde-1-neu.json"], "die fertige Runde und der Bericht liegen da, die gescheiterte Runde nicht");
  assert.deepEqual(["alt", "neu"].map((seite) => JSON.parse(lauf.lies(`runde-1-${seite}.json`)).commit), [ALT, NEU]);
  assert.equal(lauf.lies("bericht.md").trim(), lauf.zusammenfassung.trim(), "bericht.md nennt denselben Grund wie die Zusammenfassung");
  pruefeAufgeraeumt(lauf, docker);
});

test("Lasttest: SIGTERM während der Last beendet beide Seiten, entfernt alles und endet mit 143", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t);
  const last = { [ALT]: { ms: 1000, verhalten: { 1: "beendet den Vergleich" } }, [NEU]: { ms: 500, verhalten: { 1: "haengt" } } };
  const lauf = await vergleiche(t, { repo, staende: STAENDE, pfad: npmMitPaketenDesLaufs(docker.pfad), last });
  assert.equal(lauf.protokoll.length, 2, `beide Lasten liefen beim Abbruch:\n${lauf.ausgabe}`);
  assert.equal(lauf.status, EXIT_SIGTERM, lauf.ausgabe);
  pruefeAufgeraeumt(lauf, docker);
});
