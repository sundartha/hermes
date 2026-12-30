import assert from "node:assert/strict";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ROOT } from "../helpers.js";
import { legeBestandAb } from "./bestand-ablegen.js";
import { fuelleBestand } from "./bestand-fuellen.mjs";
import { artefakt } from "./github-artefakte.js";
import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { commitMitStartbefehl, meldet, npmMitPaketenDesLaufs, npmOhneInstallation, pruefeAufgeraeumt, pruefeGrundBeiSeite, standDesLaufs, vergleiche } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 900_000;
const RUNDEN = [1, 2, 3];
const ANRUFE_JE_KUNDE = 5;
const EXIT_NEUE_FEHLER = 1;
const EXIT_DER_LAST = 7;
const LINK = "https://github.com/sundartha/hermes/commit/";
const S1 = { stufe: "S1", kunden: 200, commit: "1".repeat(40), alterTage: 3 };
const S3 = { stufe: "S3", kunden: 600, commit: "3".repeat(40), alterTage: 9 };
const HERMES_SOFORT_BEREIT = `node -e "require('node:http').createServer((anfrage, antwort) => antwort.end('ok')).listen(process.env.PORT, '127.0.0.1')"`;
const NENNT_ZWEI_STAENDE = /\b(alte|neue)[rn]? (Seite|Stand)\b|\b(alt|neu) \((Vorher|Nachher)\)/;

async function legeBestaendeAn(t) {
  const aufbau = await starteAufbau({ verzeichnis: ROOT, ohneCpuGrenze: true });
  t.after(() => baueAb(aufbau));
  const abgelegt = [];
  let kundenAb = 0;
  for (const { kunden, ...angaben } of [S1, S3]) {
    const neue = { kundenAb, kunden: kunden - kundenAb, anrufe: ANRUFE_JE_KUNDE };
    await mitVerbindung(aufbau.datenbank, (verbindung) => fuelleBestand(verbindung, neue));
    abgelegt.push({ name: `bestand-${angaben.stufe}`, ...(await legeBestandAb(aufbau, angaben)) });
    kundenAb = kunden;
  }
  return {
    inhalte: abgelegt.map(({ inhalt }) => inhalt),
    github: {
      artefakte: abgelegt.map(({ name, erstellt }, nummer) => artefakt({ lauf: nummer + 1, name, erstellt })),
      ordnerJeName: Object.fromEntries(abgelegt.map(({ name, ordner }) => [name, ordner])),
    },
  };
}

const jeStufe = (links, rechts) => ({ [S1.kunden]: links, [S3.kunden]: rechts });
const ergebnisse = (runden) => ["bericht.md", ...runden.flatMap((runde) => [`runde-${runde}-S1.json`, `runde-${runde}-S3.json`])];

function pruefeKopf(zusammenfassung, stand) {
  const zeilen = zusammenfassung.split("\n");
  const kopf = zeilen.slice(1, zeilen.findIndex((zeile) => zeile.startsWith("|")));
  const text = kopf.join("\n");
  assert.equal(text.split(`${LINK}${stand}`).length - 1, 1, `der Kopf verlinkt den einen gemessenen Stand genau einmal:\n${text}`);
  for (const [{ stufe, alterTage, commit }, spalte] of [
    [S1, /Vorher/],
    [S3, /Nachher/],
  ]) {
    const nennt = [new RegExp(`\\b${stufe}\\b`), spalte, new RegExp(`\\b${alterTage} Tage\\b`), new RegExp(`${LINK}${commit}`)];
    assert.ok(kopf.some((zeile) => nennt.every((muster) => muster.test(zeile))), `eine Zeile im Kopf nennt zu ${stufe} die Spalte, das Alter und den verlinkten Commit des Abbilds:\n${text}`);
  }
}

test("Lasttest mit Bestand S1:S3", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { repo, commit: stand } = standDesLaufs();
  const antwortetNur = commitMitStartbefehl(repo, "antwortet nur", HERMES_SOFORT_BEREIT);
  const { inhalte, github } = await legeBestaendeAn(t);

  await t.test("misst denselben Stand links auf S1 und rechts auf S3, jede Seite mit den Kunden ihres Abbilds, und der Bericht nennt beide", async (t2) => {
    const docker = echtesDockerMitEingriff(t2);
    const lauf = await vergleiche(t2, { repo, staende: ["--bestand=S1:S3"], produktion: meldet(antwortetNur), pfad: npmMitPaketenDesLaufs(docker.pfad), last: jeStufe({ ms: 500 }, { ms: 1000 }), github });
    assert.equal(lauf.status, 0, `der Vergleich endet mit 0:\n${lauf.ausgabe}`);
    assert.deepEqual(lauf.dateien, ergebnisse(RUNDEN), "je Runde und Stufe liegt eine Datei da, dazu der Bericht");
    for (const [nummer, { stufe, kunden }] of [S1, S3].entries()) {
      const beginne = RUNDEN.map((runde) => lauf.protokoll.find((eintrag) => eintrag.was === "beginn" && eintrag.runde === runde && eintrag.seite === String(kunden)));
      assert.deepEqual(beginne[0].inhalt, inhalte[nummer], `die erste Last auf ${stufe} beginnt mit genau den Kunden und Anrufen dieses Abbilds`);
      for (const { bestandskunden, commit } of beginne) {
        assert.equal(commit, stand, `auf ${stufe} läuft der Stand des Laufs`);
        assert.deepEqual(bestandskunden.bereiche, [{ ab: 0, kunden }], `auf ${stufe} kennt der Lasttreiber alle Kunden dieses Abbilds und keine anderen`);
        assert.ok(Number.isInteger(bestandskunden.start) && bestandskunden.start < kunden, `auf ${stufe} liegt der Startpunkt im Abbild: ${bestandskunden.start}`);
      }
    }
    assert.match(lauf.zusammenfassung, /^\| route_place_call \| 500 ms \| 1000 ms \| \+100 % \| schlechter \|/m, "S1 steht links, S3 rechts");
    const mittelMs = (stufe) => {
      const { routen } = JSON.parse(lauf.lies(`runde-1-${stufe}.json`));
      return routen.find(({ name }) => name === "route_place_call").mittelMs;
    };
    assert.deepEqual(["S1", "S3"].map(mittelMs), [500, 1000], "jede Ergebnisdatei gehört zu der Stufe, die ihr Name nennt");
    pruefeKopf(lauf.zusammenfassung, stand);
    assert.doesNotMatch(lauf.zusammenfassung, NENNT_ZWEI_STAENDE);
    pruefeAufgeraeumt(lauf, docker);
  });

  await t.test("nennt S3, wenn dort die Last scheitert, und behält die Ergebnisse der fertigen Runde", async (t2) => {
    const docker = echtesDockerMitEingriff(t2);
    const last = jeStufe({ ms: 500, verhalten: { 2: "haengt" } }, { ms: 500, verhalten: { 2: { exit: EXIT_DER_LAST } } });
    const lauf = await vergleiche(t2, { repo, staende: [`--neu=${antwortetNur}`, "--bestand=S1:S3"], pfad: npmOhneInstallation(docker.pfad), last, github });
    pruefeGrundBeiSeite(lauf, { seite: "S3", andere: "S1", grund: new RegExp(`\\b${EXIT_DER_LAST}\\b`) });
    assert.doesNotMatch(lauf.zusammenfassung, NENNT_ZWEI_STAENDE);
    assert.deepEqual(lauf.dateien, ergebnisse([1]));
    pruefeAufgeraeumt(lauf, docker);
  });

  await t.test("endet rot und nennt S3, wenn nur dort ein Anruf verloren geht", async (t2) => {
    const docker = echtesDockerMitEingriff(t2);
    const last = jeStufe({ ms: 500 }, { ms: 500, fehler: { 2: { anrufe_beendet: 59 } } });
    const lauf = await vergleiche(t2, { repo, staende: [`--neu=${antwortetNur}`, "--bestand=S1:S3"], pfad: npmOhneInstallation(docker.pfad), last, github });
    assert.equal(lauf.status, EXIT_NEUE_FEHLER, lauf.ausgabe);
    assert.match(lauf.zusammenfassung, /^\| verlorene Anrufe \| 0 \| 0\.333 \| – \| schlechter \|$/m);
    assert.match(lauf.ausgabe, /^(?=.*\bS3\b).*Fehler/m, "die Meldung nennt die Stufe mit den Fehlern");
    assert.doesNotMatch(lauf.ausgabe, NENNT_ZWEI_STAENDE);
    pruefeAufgeraeumt(lauf, docker);
  });
});
