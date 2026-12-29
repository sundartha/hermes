import assert from "node:assert/strict";
import test from "node:test";

import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { git, npmMitPaketenDesLaufs, standDesLaufs, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 900_000;
const FEHLERKENNZAHL = /^\| (Fehler|verlorene Anrufe|abgelehnte Anrufe) \|/;

test("Lasttest: verpasst eine Seite in einer Runde Starts, gibt es kein Urteil zur Leistung, der erste Satz sagt warum, und der Lauf bleibt grün", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { repo } = standDesLaufs();
  const alt = weitererCommit(repo, "alter Stand");
  const neu = weitererCommit(repo, "neuer Stand");
  git(repo, "update-ref", "refs/remotes/origin/probe/zweig", alt);
  git(repo, "tag", "probe-tag", neu);
  const docker = echtesDockerMitEingriff(t);
  const last = { [alt]: { ms: 1000 }, [neu]: { ms: 500, verpassteStarts: { 2: 7 } } };
  const lauf = await vergleiche(t, { repo, staende: ["--alt=probe/zweig", "--neu=probe-tag"], pfad: npmMitPaketenDesLaufs(docker.pfad), last });

  assert.equal(lauf.status, 0, `der Vergleich lief und sagt, was fehlt:\n${lauf.ausgabe}`);
  const [satz] = lauf.zusammenfassung.split("\n");
  assert.match(satz, /kein Urteil.*verpasste Starts: 7/i);
  const leistung = lauf.zusammenfassung.split("\n").filter((zeile) => zeile.startsWith("|") && !FEHLERKENNZAHL.test(zeile));
  assert.match(leistung.join("\n"), /^\| route_place_call \| 1000 ms \| 500 ms \| -50 % \| kein Urteil \|/m);
  assert.doesNotMatch(leistung.join("\n"), /\| (besser|schlechter|kein Unterschied) \|/, "keine Leistungskennzahl bekommt ein Urteil");
});
