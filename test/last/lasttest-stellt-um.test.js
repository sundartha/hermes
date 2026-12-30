import assert from "node:assert/strict";
import { test } from "node:test";

import { minuten, STAGING_TAKTE } from "../../tools/deploy-weg/takt.mjs";
import { artJobs, fahreAblauf, ladeLasttest, NACHTS, reiheNachts, VON_HAND, vorfahren, zurueckstellJob } from "../helpers/lasttest-reihe.js";
import { fasseZusammen } from "./lasttest-zusammenfassung-welt.js";
import { GRENZEN, LAST, NORMAL, pruefeOhneWerte, SKALIEREN, starteRender } from "./modus-welt.js";
import { fahreJob } from "./reihe-modus-welt.js";
import { COMMIT } from "./staging-zugaenge.js";

const ARTEN = artJobs(ladeLasttest());
const HTTP_SERVERFEHLER = 500;
const VORBEREITUNG_MIN = 5;
const GRUENE_MESSUNG = { ergebnis: { gueltig: true, fehlerquoteProzent: 0, verloreneAnrufe: 0, routen: [] }, urteil: { gruen: true, gruende: [] } };

const sollFuer = (art) => ({ grenzen: GRENZEN, skalieren: SKALIEREN })[art] ?? LAST;
const jobFuer = (gesucht) => ARTEN.find(({ art }) => art === gesucht).job;
const gestoert = (anfang) => ({ stoerung: (anfrage) => (anfrage.startsWith(anfang) ? [HTTP_SERVERFEHLER, {}] : undefined) });

for (const { art, job } of ARTEN) {
  test(`Lasttest: steht Staging im Normalmodus, stellt der Job für ${art} vor der Last selbst den Lastmodus her`, async (t) => {
    const render = await starteRender(t);
    const { beimLastlauf, faerbtRot, ausgabe } = await fahreJob(render, job);
    assert.equal(faerbtRot, false, ausgabe);
    assert.deepEqual(beimLastlauf, sollFuer(art), "so steht Staging bei Render, wenn die Last beginnt");
    assert.equal(render.auftraege().length, 1, "die neuen Werte sind ausgeliefert");
    pruefeOhneWerte(ausgabe);
  });
}

test("Lasttest: in der Reihe voll laufen zwei Instanzen nur während grenzen, und am Ende steht Staging im Normalmodus", async (t) => {
  const render = await starteRender(t);
  const { jobs } = ladeLasttest();
  const zurueck = zurueckstellJob({ jobs });
  const { jobs: gelaufen } = await fahreAblauf(VON_HAND("voll"));
  const instanzen = {};
  for (const name of gelaufen) {
    const art = ARTEN.find((eintrag) => eintrag.name === name)?.art;
    if (art === undefined && name !== zurueck.name) continue;
    const { beimLastlauf, faerbtRot, ausgabe } = await fahreJob(render, jobs[name]);
    assert.equal(faerbtRot, false, `${name}: ${ausgabe}`);
    if (art !== undefined) instanzen[art] = beimLastlauf.instanzen;
    pruefeOhneWerte(ausgabe);
  }
  assert.deepEqual(instanzen, { kurz: 1, last: 1, spitze: 1, stress: 1, dauer: 1, ausfall: 1, aufraeumen: 1, grenzen: 2 });
  assert.deepEqual(render.stand(), NORMAL);
});

test("Lasttest: scheitert das Umstellen, startet keine Last, der Schritt steht als Grund der Art in der Zusammenfassung, und Staging kommt zurück in den Normalmodus", async (t) => {
  const render = await starteRender(t, gestoert("POST /env-groups/evg-last2/"));
  const { beimLastlauf, faerbtRot, ausgabe, artefakt } = await fahreJob(render, jobFuer("last"));
  assert.ok(beimLastlauf === undefined, "die Last startet nicht");
  assert.equal(faerbtRot, true, "der Job ist rot");
  const [satz] = /Staging-Lastlauf abgebrochen: umstellen_gescheitert: .*staging-last verknüpfen.*HTTP 500.*/.exec(ausgabe) ?? assert.fail(`das Protokoll nennt den gescheiterten Schritt, war: ${ausgabe}`);
  assert.ok(artefakt["ergebnis.json"], "das Ergebnis der Art liegt als Artefakt am Lauf");
  assert.deepEqual(JSON.parse(artefakt["ergebnis.json"]), { art: "last", commit: COMMIT, abbruch: satz });

  const seite = await fasseZusammen("nacht", { ergebnisse: { kurz: GRUENE_MESSUNG, last: { hochgeladen: artefakt } }, ausgaenge: { last: "failure" } });
  assert.match(seite.zeile("last").urteil, /^abgebrochen/);
  assert.ok(seite.text.includes(satz), `die Zusammenfassung nennt den Grund: ${seite.text}`);
  pruefeOhneWerte(ausgabe + artefakt["ergebnis.json"]);

  const danach = await fahreJob(render, zurueckstellJob(ladeLasttest()).job);
  assert.equal(danach.faerbtRot, false, danach.ausgabe);
  assert.deepEqual(render.stand(), NORMAL);
});

test("Lasttest: scheitert das Zurückstellen, ist der Lauf rot, und der gescheiterte Schritt steht auf der Seite des Laufs", async (t) => {
  const { job } = zurueckstellJob(ladeLasttest());
  const render = await starteRender(t, { start: LAST, ...gestoert("POST /env-groups/evg-echt3/") });
  const { faerbtRot, ausgabe, aufDerSeite } = await fahreJob(render, job);
  assert.equal(faerbtRot, true, "der Job ist rot");
  assert.match(aufDerSeite, /Staging-Lastlauf abgebrochen: umstellen_gescheitert: .*staging-echt verknüpfen.*HTTP 500/, `Protokoll: ${ausgabe}`);
  pruefeOhneWerte(ausgabe + aufDerSeite);
});

test("Lasttest: Staging kommt nach jeder Reihe zurück in den Normalmodus, ob grün, rot, an der Frist beendet oder von Hand abgebrochen", async () => {
  const { name } = zurueckstellJob(ladeLasttest());
  const enden = ARTEN.flatMap(({ art }) => [
    [`${art} rot`, { ausgaenge: { [art]: "failure" } }],
    [`${art} an der Frist beendet`, { ausgaenge: { [art]: "cancelled" } }],
    [`von Hand abgebrochen bei ${art}`, { vonHandAbgebrochenBei: art }],
  ]);
  const vonHand = ["nacht", "voll", ...ARTEN.map(({ art }) => art)].map((was) => [was, VON_HAND(was)]);
  for (const [reihe, lage] of [...vonHand, ["nachts von selbst", (await reiheNachts()).lage]]) {
    for (const [ende, optionen] of [["alles grün", {}], ...enden]) {
      const { jobs } = await fahreAblauf(lage, optionen);
      assert.ok(jobs.includes(name), `Reihe ${reihe}, ${ende}: gelaufen sind nur ${jobs.join(", ")}`);
    }
  }
});

test("Lasttest: zurückgestellt wird erst, wenn keine Art mehr läuft", () => {
  const { jobs } = ladeLasttest();
  const davor = vorfahren(jobs, zurueckstellJob({ jobs }).name);
  for (const { art, name } of ARTEN) assert.ok(davor.has(name), `das Zurückstellen wartet nicht auf ${art} und nähme der Art mitten in der Last den Lastmodus`);
});

test("Lasttest: zurückgestellt wird nur nach einer Reihe, nicht nach einem Vergleich und nicht, wenn die Reihe gar nicht begann", async () => {
  const { name } = zurueckstellJob(ladeLasttest());
  const stelltZurueck = async (lage) => (await fahreAblauf(lage)).jobs.includes(name);
  assert.equal(await stelltZurueck(VON_HAND("kurz")), true, "nach einer Reihe");
  assert.equal(await stelltZurueck(VON_HAND("vergleich")), false, "nach dem Vergleich von Hand");
  assert.equal(await stelltZurueck(NACHTS()), false, "nach dem Vergleich nachts");
  assert.equal(await stelltZurueck(VON_HAND("quatsch")), false, "nach einer unbekannten Auswahl");
});

test("Lasttest: die Frist des Zurückstellens reicht, bis das Umstellen selbst aufgibt, samt 5 Minuten Vorbereitung, sonst endet es ohne Grund und mit altem Modus", () => {
  const { job } = zurueckstellJob(ladeLasttest());
  const noetig = minuten(STAGING_TAKTE.schutzgrenzeMs) + VORBEREITUNG_MIN;
  assert.ok(job["timeout-minutes"] >= noetig, `Frist: ${job["timeout-minutes"]} Minuten, nötig: ${noetig}`);
});
