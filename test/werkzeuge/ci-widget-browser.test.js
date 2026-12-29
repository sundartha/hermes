import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { ABGEBROCHEN, EREIGNISSE, GRUEN, ROT, bashSchritt, gruppe, laeuft, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const HERMES = {};
const WIDGET_JOB = "widget-browser";
const AUSWAHL_JOB = "widget-auswahl";
const CHROMIUM_ACTION = "./.github/actions/chromium";
const FFMPEG_ACTION = "./.github/actions/ffmpeg";

function job(name) {
  const eintrag = WORKFLOW.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ci.yml`);
  return eintrag;
}

function schritte(name) {
  return job(name).steps ?? [];
}

function startendeJobs(ereignis) {
  return Object.keys(WORKFLOW.jobs).filter((name) => laeuft(job(name).if, { github: EREIGNISSE[ereignis], inputs: HERMES }));
}

function aktionsSchritte(aktion) {
  return parse(readFileSync(resolve(WURZEL, aktion, "action.yml"), "utf8")).runs.steps;
}

test("Einmal täglich laufen auf master nur die Widget-Auswahl und die Widget-Browsertests, in einer eigenen Gruppe neben dem Push-Lauf desselben Commits", () => {
  const zeitplaene = WORKFLOW.on.schedule ?? [];
  assert.equal(zeitplaene.length, 1, "ci.yml hat genau einen Zeitplan");
  assert.match(zeitplaene[0].cron, /^\d{1,2} \d{1,2} \* \* \*$/, "Der Zeitplan startet einmal täglich");
  assert.deepEqual(startendeJobs("schedule").sort(), [AUSWAHL_JOB, WIDGET_JOB].sort());
  const [tageslauf, push] = ["schedule", "push"].map((ereignis) => gruppe(WORKFLOW.concurrency, { github: EREIGNISSE[ereignis], inputs: HERMES }));
  assert.notEqual(tageslauf, push, "In derselben Gruppe verdrängt der Tageslauf den Push-Lauf desselben Commits oder umgekehrt");
});

test("Ein Push auf master startet weder den Sammeljob CI noch einen Job, auf den er wartet, denn derselbe Commit lief schon in der Merge-Schlange", () => {
  const pflicht = ["ci", ...job("ci").needs];
  assert.deepEqual(startendeJobs("push").filter((name) => pflicht.includes(name)), []);
});

test("Der Sammeljob CI läuft am Pull Request und in der Merge-Schlange auch nach einem roten oder abgebrochenen Pflicht-Job, denn übersprungen gilt er bei GitHub als bestanden", () => {
  for (const ereignis of ["pull_request", "merge_group"]) {
    for (const [vorher, status] of Object.entries({ gruen: GRUEN, rot: ROT, abgebrochen: ABGEBROCHEN })) {
      assert.equal(laeuft(job("ci").if, { github: EREIGNISSE[ereignis], inputs: HERMES }, status), true, `${ereignis}, Pflicht-Jobs ${vorher}`);
    }
  }
});

test("Die Widget-Browsertests laufen am Pull Request und in der Merge-Schlange", () => {
  for (const ereignis of ["pull_request", "merge_group"]) assert.ok(startendeJobs(ereignis).includes(WIDGET_JOB), ereignis);
});

test("Die Widget-Auswahl und die Widget-Browsertests führen Code aus dem Pull Request aus und haben deshalb keine Schreibrechte", () => {
  for (const name of [AUSWAHL_JOB, WIDGET_JOB]) {
    const rechte = Object.values(job(name).permissions ?? WORKFLOW.permissions);
    assert.ok(rechte.length > 0 && rechte.every((recht) => recht === "read" || recht === "none"), `${name}: ${rechte.join(", ")}`);
  }
});

test("Scheitert die Einrichtung von Chromium oder ffmpeg, wird der Job rot, der sie braucht: kein Schritt überspielt den Fehler", () => {
  for (const aktion of [CHROMIUM_ACTION, FFMPEG_ACTION]) {
    const aufrufe = Object.values(WORKFLOW.jobs).flatMap((eintrag) => (eintrag.steps ?? []).filter((schritt) => schritt.uses === aktion));
    assert.ok(aufrufe.length > 0, `Kein Job nutzt ${aktion}`);
    for (const schritt of [...aufrufe, ...aktionsSchritte(aktion)]) {
      assert.ok(!schritt["continue-on-error"], `${aktion}, Schritt „${schritt.name}“ läuft nach einem Fehler weiter`);
    }
  }
});

function chromiumLaeuft(name, { teststart, geaendertSchritt, geaendert, betroffen }) {
  const start = schritte(name).findIndex((eintrag) => teststart.test(eintrag.run ?? ""));
  const chromium = schritte(name).slice(0, start).filter((eintrag) => eintrag.uses === CHROMIUM_ACTION || /testbaenke-run\.mjs chrome-pruefen/.test(eintrag.run ?? ""));
  assert.equal(chromium.length, 2, `${name} richtet das feste Chromium vor den Tests ein und prüft es`);
  const kontext = {
    github: EREIGNISSE.pull_request,
    inputs: HERMES,
    needs: { [AUSWAHL_JOB]: { result: "success", outputs: { betroffen } } },
    steps: { [geaendertSchritt]: { outputs: geaendert ? { geaendert } : {} } },
  };
  return chromium.map((eintrag) => laeuft(eintrag.if, kontext));
}

for (const { geaendert, betroffen, erwartet } of [
  { geaendert: "ja", betroffen: "true", erwartet: true },
  { geaendert: "ja", betroffen: "false", erwartet: false },
  { geaendert: undefined, betroffen: "true", erwartet: false },
  { geaendert: undefined, betroffen: "false", erwartet: false },
]) {
  test(`mutation richtet das feste Chromium ${erwartet ? "ein" : "nicht ein"}: Code unter src/ geändert=${geaendert ?? "nein"}, Widget betroffen=${betroffen}`, () => {
    assert.ok([job("mutation").needs].flat().includes(AUSWAHL_JOB), `mutation wartet auf ${AUSWAHL_JOB} und nimmt von dort, ob die Änderung betroffen ist`);
    assert.deepEqual(chromiumLaeuft("mutation", { teststart: /pruefen\.mjs mutation/, geaendertSchritt: "src", geaendert, betroffen }), [erwartet, erwartet]);
  });
}

for (const { geaendert, betroffen, erwartet } of [
  { geaendert: "ja", betroffen: "true", erwartet: true },
  { geaendert: "ja", betroffen: "false", erwartet: true },
  { geaendert: undefined, betroffen: "true", erwartet: false },
  { geaendert: undefined, betroffen: "false", erwartet: false },
]) {
  test(`Geänderte Tests wiederholt die CI immer im festen Chromium, auch reine Website-Tests: Testdatei geändert=${geaendert ?? "nein"}, Widget betroffen=${betroffen}`, () => {
    assert.deepEqual(
      chromiumLaeuft("wiederholung", { teststart: /pruefen\.mjs wiederholung/, geaendertSchritt: "tests", geaendert, betroffen }),
      [erwartet, erwartet],
      "Festes Chromium einrichten und prüfen. Ohne beides laufen die Browsertests im Chrome des Rechners, dessen Version sich jederzeit ändert",
    );
  });
}

async function encoderPruefungAusfuehren(encoderZeilen, fuellzeilen = 0) {
  const schritt = aktionsSchritte(FFMPEG_ACTION).find((eintrag) => /libvpx-vp9/.test(eintrag.run ?? ""));
  assert.ok(schritt, "Ein Schritt der Action prüft, dass ffmpeg den Encoder libvpx-vp9 hat");
  const ordner = mkdtempSync(join(tmpdir(), "ffmpeg-attrappe-"));
  try {
    const bin = join(ordner, "bin");
    mkdirSync(bin);
    const zeilen = encoderZeilen.map((zeile) => `echo ${JSON.stringify(zeile)}`).join("\n");
    writeFileSync(
      join(bin, "ffmpeg"),
      `#!/usr/bin/env bash\nset -e\nif [[ " $* " == *" -encoders "* ]]; then\n${zeilen}\nfor ((i=0;i<${fuellzeilen};i++)); do echo " V..... fuell$i            Füllzeile"; done\nelse\necho "ffmpeg version 6.0.1-static https://johnvansickle.com/ffmpeg/"\necho "built with gcc"\nfi\n`,
    );
    chmodSync(join(bin, "ffmpeg"), 0o755);
    const umgebung = runnerUmgebung({ PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: ordner });
    return (await bashSchritt(schritt, { cwd: ordner, umgebung })).status;
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Die ffmpeg-Action wird rot, wenn ffmpeg den Encoder libvpx-vp9 nicht hat, und bleibt grün, wenn er da ist", async () => {
  const kopf = ["Encoders:", " V..... = Video", " ------"];
  assert.notEqual(await encoderPruefungAusfuehren([...kopf, " V....D libx264              libx264 H.264", " V....D libvpx               libvpx VP8"]), 0, "Ohne libvpx-vp9 ist die Einrichtung rot");
  assert.equal(await encoderPruefungAusfuehren([...kopf, " V....D libvpx-vp9           libvpx VP9 (codec vp9)"]), 0, "Mit libvpx-vp9 ist die Einrichtung grün");
  assert.equal(await encoderPruefungAusfuehren([...kopf, " V....D libvpx-vp9           libvpx VP9 (codec vp9)"], 200000), 0, "Auch bei langer Encoder-Liste bleibt die Einrichtung grün, ein früh beendetes grep darf ffmpeg nicht abbrechen");
});
