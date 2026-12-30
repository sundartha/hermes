import assert from "node:assert/strict";
import { test } from "node:test";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { minuten, STAGING_TAKTE } from "../../tools/deploy-weg/takt.mjs";
import { EREIGNISSE, workflow } from "../helpers/workflow-ausdruck.js";
import { GRENZEN, LAST, NORMAL, pruefeOhneWerte, starteRender } from "./modus-welt.js";
import { fahreJob } from "./reihe-modus-welt.js";
import { COMMIT, ZUGAENGE } from "./staging-zugaenge.js";

const ABLAUF = workflow("staging.yml");
const HTTP_SERVERFEHLER = 500;
const FRIST_OHNE_ZURUECKSTELLEN_MIN = 30;

const NORMALMODUS = "Staging in den Normalmodus stellen";
const BAUEN = "Staging bauen";
const PRUEFEN = "Staging prüfen";
const MONATSPRUEFUNG = "monatliche Prüfung der Prüfung";
const ALARMPROBE = "Probemeldung nach Slack";
const NACHTLAUF_MELDEN = "roten Nachtlauf melden";
const DEPLOY_MELDEN = "roten Staging-Deploy melden";
const LEBENSZEICHEN = "Lebenszeichen des Nachtlaufs";
const PROGRAMME = [
  [NORMALMODUS, /^node scripts\/last\/modus\.mjs normal$/],
  [BAUEN, /^node tools\/deploy-weg\.mjs staging-bauen /],
  [PRUEFEN, /^node tools\/deploy-weg\.mjs staging /],
  [MONATSPRUEFUNG, /^node tools\/deploy-weg\.mjs pruefung$/],
  [ALARMPROBE, /^node tools\/deploy-weg\.mjs alarmprobe$/],
  [NACHTLAUF_MELDEN, /^node tools\/deploy-weg\.mjs hoertest --anlass nachtlauf /],
  [DEPLOY_MELDEN, /^node tools\/deploy-weg\.mjs hoertest --anlass staginglauf /],
  [LEBENSZEICHEN, /^node tools\/deploy-weg\.mjs heartbeat --name nachtlauf$/],
];

const vonHand = (gewaehlt) => {
  const inputs = { alarmprobe: false, absichtlich_rot: false, ...gewaehlt };
  return { github: { ...EREIGNISSE.push, event_name: "workflow_dispatch", event: { inputs } }, inputs };
};
const PUSH = { github: EREIGNISSE.push };
const NACHTS = { github: EREIGNISSE.schedule };
const VON_HAND = vonHand({});
const ABSICHTLICH_ROT = vonHand({ absichtlich_rot: true });
const NUR_ALARMPROBE = vonHand({ alarmprobe: true });

const LAEUFE = [
  { anlass: "nach einem Merge", start: PUSH, arbeit: [BAUEN, PRUEFEN], meldung: [DEPLOY_MELDEN] },
  { anlass: "im Nachtlauf", start: NACHTS, arbeit: [BAUEN, PRUEFEN, MONATSPRUEFUNG, LEBENSZEICHEN], meldung: [NACHTLAUF_MELDEN] },
  { anlass: "von Hand gestartet", start: VON_HAND, arbeit: [BAUEN, PRUEFEN], meldung: [] },
  { anlass: "von Hand gestartet und absichtlich rot", start: ABSICHTLICH_ROT, arbeit: [BAUEN, PRUEFEN], meldung: [] },
];

async function leseGemeldet({ abfrage }) {
  const antwort = await abfrage(`${STAGING_ADRESSE}/intern/status`, { headers: { authorization: `Bearer ${ZUGAENGE.STAGING_STATUS_TOKEN}` } });
  const { commit, grenzen } = await antwort.json();
  return { commit, anrufeJeStunde: grenzen.MAX_CALLS_PER_HOUR };
}

async function fahreStaging(render, start) {
  const beiSchritt = [];
  const vorSchritt = async ({ run }) => {
    const [name] = PROGRAMME.find(([, befehl]) => befehl.test(run)) ?? [`unerwartetes Programm: ${run}`];
    beiSchritt.push({ name, bei: render.stand(), gemeldet: await leseGemeldet(render) });
  };
  const lauf = await fahreJob(render, ABLAUF.jobs.staging, { ablauf: ABLAUF, start, vorSchritt });
  const gelaufen = beiSchritt.map(({ name }) => name);
  return { ...lauf, gelaufen, nachNormalmodus: beiSchritt.slice(gelaufen.indexOf(NORMALMODUS) + 1) };
}

for (const { anlass, start, programme } of [
  ...LAEUFE.map(({ arbeit, ...lauf }) => ({ ...lauf, programme: [NORMALMODUS, ...arbeit] })),
  { anlass: "von Hand nur mit Alarmprobe gestartet", start: NUR_ALARMPROBE, programme: [ALARMPROBE] },
]) {
  test(`Ablauf staging ${anlass}: ruft niemanden an, es startet nur: ${programme.join(", ")}`, async (t) => {
    const { gelaufen, faerbtRot, ausgabe } = await fahreStaging(await starteRender(t), start);
    assert.equal(faerbtRot, false, ausgabe);
    assert.deepEqual(gelaufen, programme);
  });
}

for (const { anlass, start, arbeit } of LAEUFE) {
  for (const [rest, stand] of [["einer Reihe", LAST], ["der Art grenzen", GRENZEN]]) {
    test(`Ablauf staging ${anlass}: ist Staging im Lastmodus ${rest} zurückgeblieben, läuft es vor dem Bauen und vor allem, was danach kommt, wieder im Normalmodus`, async (t) => {
      const render = await starteRender(t, { start: stand });
      assert.equal((await leseGemeldet(render)).commit, COMMIT, "Staging läuft schon mit dem Commit dieses Laufs, nur im falschen Modus");
      const { nachNormalmodus, faerbtRot, ausgabe } = await fahreStaging(render, start);
      assert.equal(faerbtRot, false, ausgabe);
      assert.deepEqual(nachNormalmodus.map(({ name }) => name), arbeit);
      for (const { name, bei, gemeldet } of nachNormalmodus) {
        assert.deepEqual(gemeldet, { commit: COMMIT, anrufeJeStunde: Number(NORMAL.werte.MAX_CALLS_PER_HOUR) }, `das meldet Staging, wenn „${name}“ beginnt`);
        assert.deepEqual(bei, NORMAL, `so steht Staging bei Render, wenn „${name}“ beginnt`);
      }
      pruefeOhneWerte(ausgabe);
    });
  }

  test(`Ablauf staging ${anlass}: steht Staging schon im Normalmodus, wird das nur gelesen und nichts zusätzlich ausgeliefert`, async (t) => {
    const render = await starteRender(t);
    const { faerbtRot, ausgabe } = await fahreStaging(render, start);
    assert.equal(faerbtRot, false, ausgabe);
    assert.ok(render.gelesen().length > 0, "der Ablauf liest den Modus bei Render");
    assert.deepEqual(render.aenderungen(), []);
    assert.deepEqual(render.auftraege(), []);
  });
}

for (const { anlass, start, meldung } of LAEUFE) {
  test(`Ablauf staging ${anlass}: scheitert das Zurückstellen, wird weder gebaut noch geprüft, und der Lauf ist rot${meldung.length > 0 ? " und wird gemeldet" : ""}`, async (t) => {
    const render = await starteRender(t, { start: LAST, stoerung: (anfrage) => (anfrage.startsWith("POST /env-groups/evg-echt3/") ? [HTTP_SERVERFEHLER, {}] : undefined) });
    const { gelaufen, faerbtRot, ausgabe, aufDerSeite } = await fahreStaging(render, start);
    assert.equal(faerbtRot, true, "der Lauf ist rot");
    assert.deepEqual(gelaufen, [NORMALMODUS, ...meldung]);
    assert.match(aufDerSeite, /umstellen_gescheitert: .*staging-echt verknüpfen.*HTTP 500/, "die Seite des Laufs nennt den gescheiterten Schritt");
    pruefeOhneWerte(ausgabe + aufDerSeite);
  });
}

test("Ablauf staging: nur die Probemeldung nach Slack fasst Staging nicht an, jeder andere Handstart stellt den Normalmodus her", async (t) => {
  const stelltZurueck = async (start) => {
    const render = await starteRender(t, { start: LAST });
    const { faerbtRot, ausgabe } = await fahreStaging(render, start);
    assert.equal(faerbtRot, false, ausgabe);
    return { anfragen: render.anfragen.length > 0, stand: render.stand() };
  };
  assert.deepEqual(await stelltZurueck(VON_HAND), { anfragen: true, stand: NORMAL });
  assert.deepEqual(await stelltZurueck(NUR_ALARMPROBE), { anfragen: false, stand: LAST });
});

test("Ablauf staging: die Frist des Jobs reicht für 30 Minuten Bau und Proben, auch wenn das Zurückstellen erst an seiner eigenen Grenze aufgibt", () => {
  const frist = ABLAUF.jobs.staging["timeout-minutes"];
  const noetig = FRIST_OHNE_ZURUECKSTELLEN_MIN + minuten(STAGING_TAKTE.schutzgrenzeMs);
  assert.ok(frist >= noetig, `Frist: ${frist} Minuten, nötig: ${noetig}`);
});
