import assert from "node:assert/strict";
import { test } from "node:test";

import { JOB_FRIST_MIN, teileVon } from "../../scripts/last/bestand-stufen.mjs";
import { artJobs, ladeLasttest } from "../helpers/lasttest-reihe.js";
import { brichtAb, EREIGNISSE, gruppe, workflow } from "../helpers/workflow-ausdruck.js";
import { spieleAblaufNach } from "./bestand-ablauf-nachspielen.js";

const ABLAUF = workflow("bestand.yml");
const AUFBEWAHRUNG_TAGE = 90;
const ZWISCHENSTAND_HOECHSTENS_TAGE = 7;
const GESCHEITERTER_TEIL = 3;
const STAGING_GRUPPE = gruppe(workflow("staging.yml").jobs.staging.concurrency, { github: EREIGNISSE.push });
const FREMDER_ZUGANG = /\b(?:secrets|vars)\b/;
const EINMAL_JE_WOCHE = /^\d{1,2} \d{1,2} \* \* [0-7]$/;

const vonHand = (inputs) => ({ github: { event_name: "workflow_dispatch", ref: "refs/heads/master", event: { inputs } }, inputs });
const nachbau = (bestand) => vonHand({ bestand });
const WOECHENTLICH = { github: EREIGNISSE.schedule };
const STARTS = { "von Hand mit S1": nachbau("S1"), "aus dem Zeitplan": WOECHENTLICH, "von Hand mit S2": nachbau("S2") };

const nummern = (stufe) => teileVon(stufe).map(({ teil }) => teil);
const mitNamen = (artefakte, name) => artefakte.filter((eintrag) => eintrag.name === name);

const alleGruppen = [ABLAUF, ...Object.values(ABLAUF.jobs)].flatMap(({ concurrency }) => concurrency ?? []);

test("Bestand von Hand: zur Wahl stehen nur S1, S2 und S3, sonst nichts", () => {
  const { inputs } = ABLAUF.on.workflow_dispatch;
  assert.deepEqual(Object.keys(inputs), ["bestand"]);
  assert.deepEqual({ type: inputs.bestand.type, options: inputs.bestand.options }, { type: "choice", options: ["S1", "S2", "S3"] });
});

test("Bestand: kein Job nutzt ein Geheimnis, eine Variable oder eine Umgebung, und der Ablauf darf nur lesen", () => {
  assert.doesNotMatch(JSON.stringify(ABLAUF), FREMDER_ZUGANG);
  for (const [name, job] of Object.entries(ABLAUF.jobs)) {
    assert.equal(job.environment, undefined, `eine Umgebung brächte dem Job ${name} eigene Geheimnisse mit`);
    assert.equal(job.permissions, undefined, `der Job ${name} hat keine eigenen Rechte`);
  }
  assert.deepEqual(ABLAUF.permissions, { contents: "read" });
});

for (const [start, lage] of Object.entries(STARTS)) {
  test(`Bestand ${start}: Staging bleibt frei, und ein zweiter Start bricht keinen laufenden Aufbau ab`, () => {
    for (const eintrag of alleGruppen) {
      assert.notEqual(gruppe(eintrag, lage), STAGING_GRUPPE);
      assert.equal(brichtAb(eintrag, lage), false);
    }
  });
}

test("Bestand: zwei Starts derselben Stufe laufen nacheinander, auch aus dem Zeitplan, verschiedene Stufen warten nicht aufeinander", () => {
  const [s1, zeitplan, s2] = Object.values(STARTS).map((lage) => gruppe(ABLAUF.concurrency, lage));
  assert.equal(s1, zeitplan);
  assert.notEqual(s1, s2);
});

test("Bestand: der Zeitplan startet genau einmal je Woche", () => {
  const termine = (ABLAUF.on.schedule ?? []).map(({ cron }) => cron);
  assert.equal(termine.length, 1, `genau ein Termin, war: ${JSON.stringify(termine)}`);
  assert.match(termine[0], EINMAL_JE_WOCHE);
});

for (const [start, lage] of Object.entries({ "von Hand": nachbau("S1"), "aus dem Zeitplan": WOECHENTLICH })) {
  test(`Bestand ${start}: S1 entsteht in einem einzigen Teil und hängt 90 Tage lang als bestand-S1 am Lauf`, async () => {
    const lauf = await spieleAblaufNach(ABLAUF, lage);
    assert.equal(lauf.gruen, true, lauf.ausgabe);
    assert.deepEqual(lauf.gebaut, [{ stufe: "S1", teil: 0 }]);
    assert.deepEqual(lauf.artefakte, [{ name: "bestand-S1", tage: AUFBEWAHRUNG_TAGE, beschreibung: { stufe: "S1", kunden: 1000, anrufe: 50_000 }, teile: [0] }]);
  });
}

for (const [stufe, summe] of Object.entries({ S2: { kunden: 10_000, anrufe: 500_000 }, S3: { kunden: 100_000, anrufe: 500_000 } })) {
  test(`Bestand von Hand mit ${stufe}: jeder Teil baut auf dem vorigen auf, und nur der ganze Bestand heißt bestand-${stufe}`, async () => {
    const lauf = await spieleAblaufNach(ABLAUF, nachbau(stufe));
    assert.equal(lauf.gruen, true, lauf.ausgabe);
    assert.deepEqual(lauf.gebaut, nummern(stufe).map((teil) => ({ stufe, teil })));
    assert.deepEqual(mitNamen(lauf.artefakte, `bestand-${stufe}`), [{ name: `bestand-${stufe}`, tage: AUFBEWAHRUNG_TAGE, beschreibung: { stufe, ...summe }, teile: nummern(stufe) }]);
    for (const { name, tage } of lauf.artefakte.filter((eintrag) => eintrag.name !== `bestand-${stufe}`)) {
      assert.match(name, new RegExp(`^bestand-${stufe}-teil-\\d+$`), "ein Zwischenstand ist am Namen zu erkennen");
      assert.ok(tage >= 1 && tage <= ZWISCHENSTAND_HOECHSTENS_TAGE, `${name} bleibt nur wenige Tage, nicht ${tage}`);
    }
  });
}

for (const [stufe, scheitert] of [["S1", 0], ["S2", GESCHEITERTER_TEIL], ["S2", nummern("S2").at(-1)]]) {
  test(`Bestand von Hand mit ${stufe}: scheitert Teil ${scheitert}, startet kein weiterer, und es gibt kein bestand-${stufe}`, async () => {
    const lauf = await spieleAblaufNach(ABLAUF, nachbau(stufe), { scheitert });
    assert.equal(lauf.gruen, false, "der Lauf ist rot");
    assert.deepEqual(lauf.gebaut.map(({ teil }) => teil), nummern(stufe).slice(0, scheitert + 1));
    assert.deepEqual(mitNamen(lauf.artefakte, `bestand-${stufe}`), []);
  });
}

test("Bestand: der bauende Job hat die Frist aus der Stufentabelle und dasselbe k6 wie der Lasttest", async () => {
  const { bauende } = await spieleAblaufNach(ABLAUF, nachbau("S1"));
  assert.equal(bauende.length, 1, `genau ein Job baut den Bestand, es sind: ${bauende.join(", ")}`);
  const job = ABLAUF.jobs[bauende[0]];
  const k6 = ({ steps }) => steps.find(({ uses }) => uses?.startsWith("grafana/setup-k6-action@"));
  assert.equal(job["timeout-minutes"], JOB_FRIST_MIN);
  const [lastlauf] = artJobs(ladeLasttest());
  assert.deepEqual(k6(job), k6(lastlauf.job));
});
