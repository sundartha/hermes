import assert from "node:assert/strict";
import { test } from "node:test";

import { artJobs, ladeLasttest, spieltEin, VON_HAND, zurueckstellJob } from "../helpers/lasttest-reihe.js";
import { fasseZusammen } from "./lasttest-zusammenfassung-welt.js";
import { NORMAL, pruefeOhneWerte, starteRender } from "./modus-welt.js";
import { fahreJob } from "./reihe-modus-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

const EINSPIELEN = "scripts/last/bestand-einspielen.mjs";
const LAST_BEGINNT = /scripts\/last\/(?:modus\.mjs last|staging\.mjs k6)/;

const jobFuer = (gesucht) => artJobs(ladeLasttest()).find(({ art }) => art === gesucht).job;

async function gestarteteSchritte(render, job, lauf) {
  const gestartet = [];
  const ergebnis = await fahreJob(render, job, { ...lauf, vorSchritt: (schritt) => gestartet.push(schritt) });
  return { ...ergebnis, gestartet };
}

for (const was of ["nacht", "voll", "kurz"]) {
  test(`Lasttest: in der Reihe ${was} spielt kurz den Bestand genau einmal ein, bevor Staging in den Lastmodus geht und Last bekommt`, async (t) => {
    const { gestartet, ausgabe, faerbtRot } = await gestarteteSchritte(await starteRender(t), jobFuer("kurz"), { start: VON_HAND(was) });
    assert.equal(faerbtRot, false, ausgabe);
    const einspielen = gestartet.filter(spieltEin);
    assert.equal(einspielen.length, 1, `gestartet wurden: ${gestartet.map(({ run }) => run).join("; ")}`);
    const last = gestartet.findIndex(({ run }) => LAST_BEGINNT.test(run));
    assert.ok(last !== -1 && gestartet.indexOf(einspielen[0]) < last, "erst steht der Bestand, dann beginnt die Last");
  });
}

test("Lasttest: kein anderer Job spielt einen Bestand ein, weder die übrigen Arten noch der Vergleich", async (t) => {
  const { jobs } = ladeLasttest();
  const spielenEin = [];
  for (const [name, job] of Object.entries(jobs)) {
    const { gestartet } = await gestarteteSchritte(await starteRender(t), job, { start: VON_HAND(name === "vergleich" ? name : "voll") });
    if (gestartet.some(spieltEin)) spielenEin.push(name);
  }
  assert.deepEqual(spielenEin, ["kurz"]);
});

test("Lasttest: scheitert das Einspielen, bleibt Staging im Normalmodus, keine Last startet, und die Zusammenfassung nennt bei kurz den Grund", async (t) => {
  const render = await starteRender(t);
  const { beimLastlauf, faerbtRot, ausgabe, artefakt } = await fahreJob(render, jobFuer("kurz"), { start: VON_HAND("nacht", undefined, "S1:S3"), wirklich: [EINSPIELEN] });
  assert.equal(faerbtRot, true, `der Job ist rot, Protokoll: ${ausgabe}`);
  assert.ok(beimLastlauf === undefined, "die Last startet nicht");
  assert.deepEqual(render.stand(), NORMAL);
  assert.equal(render.auftraege().length, 0, "Staging wird nicht ausgeliefert");

  assert.ok(artefakt["ergebnis.json"], "das Ergebnis der Art liegt als Artefakt am Lauf");
  const { art, commit, abbruch } = JSON.parse(artefakt["ergebnis.json"]);
  assert.deepEqual({ art, commit }, { art: "kurz", commit: COMMIT });
  assert.ok(abbruch && ausgabe.includes(abbruch), `das Protokoll nennt den Grund „${abbruch}“: ${ausgabe}`);
  const seite = await fasseZusammen("nacht", { ergebnisse: { kurz: { hochgeladen: artefakt } }, ausgaenge: { kurz: "failure" } });
  assert.match(seite.zeile("kurz").urteil, /^abgebrochen/);
  assert.ok(seite.text.includes(abbruch), `die Zusammenfassung nennt den Grund: ${seite.text}`);
  pruefeOhneWerte(ausgabe + artefakt["ergebnis.json"]);

  const danach = await fahreJob(render, zurueckstellJob(ladeLasttest()).job);
  assert.equal(danach.faerbtRot, false, danach.ausgabe);
  assert.deepEqual(render.stand(), NORMAL);
});
