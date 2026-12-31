import assert from "node:assert/strict";
import { test } from "node:test";

import * as arten from "../../scripts/last/arten.mjs";
import { artJobs, fahreAblauf, ladeLasttest, nachbauNachts, reiheNachts, VON_HAND, zurueckstellJob, zusammenfassungDesAnsturms, zusammenfassungJob } from "../helpers/lasttest-reihe.js";
import { brichtAb, gruppe, workflow } from "../helpers/workflow-ausdruck.js";
import { PRODUKTION_IN_RENDER_GROESSE } from "../last/produktion-soll.js";

const VOLL = ["kurz", "last", "spitze", "stress", "dauer", "ausfall", "aufraeumen", "grenzen"];
const ALLE_ARTEN = [...VOLL, "skalieren"];
const MIN_JE_STUNDE = 60;
const MIN_JE_TAG = 1440;
const VERSPAETETER_START_MIN = 10;
const NUTZT_GEHEIMNIS_ODER_VARIABLE = /\b(secrets|vars)\b/;
const ZUGANG_DER_ZUSAMMENFASSUNG = { programm: "scripts/last/reihe-zusammenfassung.mjs", zugaenge: ["secrets.RENDER_API_KEY", "secrets.STAGING_METRIK_TOKEN", "secrets.STAGING_METRIK_URL"] };

const ZUGANG_DER_GROESSE = { programm: "scripts/last/produktionsgroesse.mjs", zugaenge: ["secrets.RENDER_API_KEY"] };

const zugaengeImSchritt = (schritt) => ({ programm: schritt.run?.split(" ")[1], zugaenge: JSON.stringify(schritt).match(/\b(secrets|vars)\b[\w.]*/g).toSorted() });

function minuteDesTages(cron) {
  const [minute, stunde] = cron.split(" ").map(Number);
  return stunde * MIN_JE_STUNDE + minute;
}

const REIHEN = [
  ["nacht", ["kurz", "last"]],
  ["voll", VOLL],
  ["kurz", ["kurz"]],
  ...ALLE_ARTEN.slice(1).map((art) => [art, ["kurz", art]]),
];

for (const [was, erwartet] of REIHEN) {
  test(`Lasttest: ein Start mit ${was} fährt nacheinander ${erwartet.join(", ")}`, async () => {
    const { arten: gefahren, gleichzeitigMoeglich } = await fahreAblauf(VON_HAND(was));
    assert.deepEqual(gefahren, erwartet);
    assert.deepEqual(gleichzeitigMoeglich, [], "zwei Arten zugleich auf Staging verfälschen sich gegenseitig");
  });
}

for (const ausgang of ["failure", "cancelled"]) {
  test(`Lasttest: endet die kurze Probe mit ${ausgang}, startet keine weitere Art`, async () => {
    const { arten: gefahren } = await fahreAblauf(VON_HAND("voll"), { ausgaenge: { kurz: ausgang } });
    assert.deepEqual(gefahren, ["kurz"]);
  });

  test(`Lasttest: endet eine andere Art mit ${ausgang}, laufen die folgenden trotzdem`, async () => {
    for (const art of VOLL.slice(1)) {
      const { arten: gefahren } = await fahreAblauf(VON_HAND("voll"), { ausgaenge: { [art]: ausgang } });
      assert.deepEqual(gefahren, VOLL, `nach ${art}`);
    }
  });
}

test("Lasttest: bricht jemand die Reihe von Hand ab, startet keine weitere Art", async () => {
  const { arten: gefahren } = await fahreAblauf(VON_HAND("voll"), { vonHandAbgebrochenBei: "spitze" });
  assert.deepEqual(gefahren, ["kurz", "last", "spitze"]);
});

test("Lasttest: beim Vergleich von Hand läuft nur der Vergleich und keine Art gegen Staging", async () => {
  assert.ok(artJobs(ladeLasttest()).length > 0, "der Ablauf kennt die Arten gegen Staging");
  assert.deepEqual((await fahreAblauf(VON_HAND("vergleich"))).jobs, ["vergleich"]);
});

test("Lasttest: jede Nacht laufen neben dem Vergleich von selbst die Durchgänge des Ansturms und ihre Zusammenfassung, aber keine Art gegen Staging", async () => {
  assert.ok(artJobs(ladeLasttest()).length > 0, "der Ablauf kennt die Arten gegen Staging");
  const { jobs, arten: gefahren } = await nachbauNachts();
  const { name: zusammenfassung } = zusammenfassungDesAnsturms(ladeLasttest());
  assert.deepEqual(jobs.toSorted(), ["vergleich", "groesse", "ansturm", zusammenfassung].toSorted());
  assert.deepEqual(gefahren, []);
});

test("Lasttest: beim Ansturm liest ein Job erst die Größe der Produktion, dann läuft der Ansturm und danach seine Zusammenfassung, kein Vergleich und keine Art gegen Staging", async () => {
  const { produktion } = PRODUKTION_IN_RENDER_GROESSE;
  const { name: zusammenfassung } = zusammenfassungDesAnsturms(ladeLasttest());
  assert.deepEqual((await fahreAblauf(VON_HAND("ansturm"), { produktion })).jobs, ["groesse", "ansturm", zusammenfassung]);
});

for (const [ausgang, fall] of [["failure", "scheitert ein Durchgang"], ["cancelled", "überschreitet ein Durchgang seine Frist"]]) {
  test(`Lasttest: ${fall}, werden die Durchgänge des Ansturms trotzdem zusammengefasst`, async () => {
    const { name: zusammenfassung } = zusammenfassungDesAnsturms(ladeLasttest());
    const { jobs } = await fahreAblauf(VON_HAND("ansturm"), { ...PRODUKTION_IN_RENDER_GROESSE, ausgaenge: { ansturm: ausgang } });
    assert.deepEqual(jobs, ["groesse", "ansturm", zusammenfassung]);
  });
}

test("Lasttest: bricht jemand den Ansturm von Hand ab, wird nichts zusammengefasst", async () => {
  const { name: zusammenfassung } = zusammenfassungDesAnsturms(ladeLasttest());
  const { jobs } = await fahreAblauf(VON_HAND("ansturm"), { ...PRODUKTION_IN_RENDER_GROESSE, vonHandAbgebrochenBei: "ansturm" });
  assert.ok(!jobs.includes(zusammenfassung), jobs.join(", "));
});

test("Lasttest: der Ansturm läuft in fünf Durchgängen, und scheitert einer, laufen die übrigen zu Ende", () => {
  const { strategy: reihe } = ladeLasttest().jobs.ansturm;
  assert.deepEqual(reihe?.matrix, { durchgang: [1, 2, 3, 4, 5] });
  assert.equal(reihe["fail-fast"], false, "sonst bricht GitHub nach dem ersten roten Durchgang die anderen ab");
});

test("Lasttest: nur die Auswahl ansturm startet den Ansturm", async () => {
  const { was: auswahl } = ladeLasttest().on.workflow_dispatch.inputs;
  const mitAnsturm = [];
  for (const was of auswahl.options) {
    const { jobs } = await fahreAblauf(VON_HAND(was), PRODUKTION_IN_RENDER_GROESSE);
    if (jobs.includes("ansturm")) mitAnsturm.push(was);
  }
  assert.deepEqual(mitAnsturm, ["ansturm"]);
});

test("Lasttest: bei einer Reihe läuft der Vergleich nicht mit", async () => {
  const { jobs, arten: gefahren } = await fahreAblauf(VON_HAND("nacht"));
  assert.ok(gefahren.length > 0, "die Reihe läuft");
  assert.ok(!jobs.includes("vergleich"), jobs.join(", "));
});

test("Lasttest: jede Nacht läuft von selbst die Reihe nacht, stellt Staging danach zurück und fasst zusammen, ohne den Vergleich", async () => {
  const ablauf = ladeLasttest();
  const { arten: gefahren, gleichzeitigMoeglich, jobs } = await reiheNachts();
  assert.deepEqual(gefahren, ["kurz", "last"]);
  assert.deepEqual(gleichzeitigMoeglich, [], "zwei Arten zugleich auf Staging verfälschen sich gegenseitig");
  assert.deepEqual(jobs, (await fahreAblauf(VON_HAND("nacht"))).jobs, "nachts laufen dieselben Jobs wie beim Start von nacht von Hand");
  for (const { name } of [zurueckstellJob(ablauf), zusammenfassungJob(ablauf)]) assert.ok(jobs.includes(name), `${name} fehlt: ${jobs.join(", ")}`);
  assert.ok(!jobs.includes("vergleich"), jobs.join(", "));
});

test("Lasttest: die nächtliche Reihe ist auch bei verspätetem Start und ausgeschöpften Fristen fertig, bevor der Nachtlauf von „staging“ beginnt", async () => {
  const { termin, jobs } = await reiheNachts();
  const [{ cron: nachtlauf }] = workflow("staging.yml").on.schedule;
  const fristen = jobs.map((name) => [name, ladeLasttest().jobs[name]["timeout-minutes"]]);
  for (const [name, frist] of fristen) assert.ok(frist > 0, `der Job ${name} hat eine Frist`);
  const hoechstensMin = VERSPAETETER_START_MIN + fristen.reduce((summe, [, frist]) => summe + frist, 0);
  const platzMin = (minuteDesTages(nachtlauf) - minuteDesTages(termin) + MIN_JE_TAG) % MIN_JE_TAG;
  assert.ok(hoechstensMin <= platzMin, `die Reihe startet „${termin}“ und braucht bis zu ${hoechstensMin} Minuten (${fristen.map((eintrag) => eintrag.join(" ")).join(", ")}, dazu ${VERSPAETETER_START_MIN} Verspätung), bis zum Nachtlauf „${nachtlauf}“ sind es ${platzMin}`);
});

test("Lasttest: zur Wahl stehen genau der Vergleich, der Ansturm, die Reihen nacht und voll und jede Art, die gegen Staging läuft", () => {
  const { was, alt, neu } = ladeLasttest().on.workflow_dispatch.inputs;
  assert.equal(was.type, "choice");
  assert.deepEqual(arten.STAGING_ARTEN, ALLE_ARTEN);
  assert.deepEqual([...was.options].sort(), ["vergleich", "ansturm", "nacht", "voll", ...ALLE_ARTEN].sort());
  assert.equal(was.default, "vergleich");
  assert.deepEqual([alt, neu].map(({ required }) => Boolean(required)), [false, false], "alt und neu dürfen leer bleiben");
});

for (const was of ["quatsch", "", "constructor"]) {
  test(`Lasttest: eine unbekannte Auswahl ${JSON.stringify(was)} endet rot, und keine Art startet`, async () => {
    const { arten: gefahren, ergebnisse } = await fahreAblauf(VON_HAND(was));
    assert.ok(Object.values(ergebnisse).some(({ result }) => result === "failure"), JSON.stringify(ergebnisse));
    assert.deepEqual(gefahren, []);
  });
}

test("Lasttest: eine Reihe hält Staging als Ganzes belegt, kein Deploy läuft dazwischen, und niemand bricht den anderen ab", () => {
  const ablauf = ladeLasttest();
  const belegungen = Object.values(workflow("staging.yml").jobs).map(({ concurrency }) => concurrency).filter(Boolean);
  assert.ok(belegungen.length > 0, "der Deploy belegt Staging");
  for (const [was] of REIHEN) {
    const lage = VON_HAND(was);
    assert.ok(ablauf.concurrency, "ohne Gruppe am ganzen Ablauf ist Staging zwischen zwei Arten frei");
    for (const belegung of belegungen) assert.equal(gruppe(ablauf.concurrency, lage), gruppe(belegung, lage), was);
    assert.equal(brichtAb(ablauf.concurrency, lage), false, was);
  }
  assert.equal(ablauf.concurrency.queue, "max", "ohne queue: max verdrängt der nächste Wartende den vorigen");
});

test("Lasttest: eine Reihe wartet nicht auf sich selbst", () => {
  const ablauf = ladeLasttest();
  assert.ok(artJobs(ablauf).length > 0, "der Ablauf kennt die Arten gegen Staging");
  const lage = VON_HAND("voll");
  for (const [name, { concurrency }] of Object.entries(ablauf.jobs)) {
    if (concurrency) assert.notEqual(gruppe(concurrency, lage), gruppe(ablauf.concurrency, lage), `der Job ${name} wartet auf seinen eigenen Lauf`);
  }
});

test("Lasttest: jede Art misst den Commit des Laufs, der Checkout nennt keinen anderen Stand", () => {
  const jobs = artJobs(ladeLasttest());
  assert.deepEqual(jobs.map(({ art }) => art), ALLE_ARTEN);
  for (const { art, job } of jobs) {
    const checkouts = job.steps.filter(({ uses }) => uses?.startsWith("actions/checkout@"));
    assert.equal(checkouts.length, 1, art);
    assert.deepEqual([checkouts[0].with?.ref, checkouts[0].with?.repository], [undefined, undefined], art);
  }
});

test("Lasttest: Zugänge sehen nur Schritte, die ein eigenes Programm aus scripts/last starten: in den Arten, beim Zurückstellen nur Render-Schlüssel, Status-Token und die Adresse der normalen Datenbank, beim Zusammenfassen nur den Render-Schlüssel und den Lesezugang zu Grafana, beim Lesen der Größe für den Ansturm nur den Render-Schlüssel", () => {
  const { jobs, ...ablauf } = ladeLasttest();
  const namen = artJobs({ jobs, ...ablauf }).map(({ name }) => name);
  const { name: zusammenfassung } = zusammenfassungJob({ jobs });
  assert.ok(namen.length > 0, "der Ablauf kennt die Arten gegen Staging");
  assert.ok(jobs.groesse, "der Ablauf hat einen Job groesse, der die Größe der Produktion liest");
  const zurueck = zurueckstellJob({ jobs });
  const gelesen = [...JSON.stringify(zurueck.job).matchAll(/\b(?:secrets|vars)\b(?:\.\w+)?/g)].map(([zugang]) => zugang);
  assert.deepEqual([...new Set(gelesen)].sort(), ["secrets.RENDER_API_KEY", "secrets.STAGING_DATENBANK_URL", "secrets.STAGING_STATUS_TOKEN"], "das Zurückstellen braucht keinen weiteren Zugang");
  assert.doesNotMatch(JSON.stringify(ablauf), NUTZT_GEHEIMNIS_ODER_VARIABLE);
  for (const [name, { steps, ...job }] of Object.entries(jobs)) {
    assert.doesNotMatch(JSON.stringify(job), NUTZT_GEHEIMNIS_ODER_VARIABLE, name);
    const mitZugang = steps.filter((schritt) => NUTZT_GEHEIMNIS_ODER_VARIABLE.test(JSON.stringify(schritt)));
    if (name === zusammenfassung) assert.deepEqual(mitZugang.map(zugaengeImSchritt), [ZUGANG_DER_ZUSAMMENFASSUNG], "die Zusammenfassung liest bei Render und in Grafana und braucht sonst nichts");
    else if (name === "groesse") assert.deepEqual(mitZugang.map(zugaengeImSchritt), [ZUGANG_DER_GROESSE], "die Größe liest nur bei Render");
    else if (![...namen, zurueck.name].includes(name)) assert.deepEqual(mitZugang, [], `${name} braucht keinen Zugang`);
    for (const schritt of mitZugang) assert.match(schritt.run ?? "", /^node scripts\/last\//, `${name}: ${schritt.name}`);
  }
});
