import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

import { EREIGNISSE, GRUEN, laufendeSchritte, ROT, workflow } from "../helpers/workflow-ausdruck.js";

const TESTS = workflow("ci.yml").jobs.tests;
const SCHRITTE = TESTS.steps;
const AUSFUEHRBAR = 0o755;
const REGRESSION = ".pruefung/regression.log";
const POSTGRES = ".pruefung/postgres.log";
const PGBOUNCER = ".pruefung/pgbouncer.log";
const AUSGABE = "LOG:  Zeile auf stdout";
const FEHLERAUSGABE = "ERROR:  deadlock detected auf stderr";
const DOCKER = `#!/bin/sh
case "$*" in
  "logs postgres" | "logs pgbouncer") ;;
  *)
    echo "unerwarteter Aufruf: docker $*"
    exit 64
    ;;
esac
echo "$2 ${AUSGABE}"
echo "$2 ${FEHLERAUSGABE}" >&2
`;

function hochladen() {
  const index = SCHRITTE.findIndex((schritt) =>
    String(schritt.uses).startsWith("actions/upload-artifact@"),
  );
  assert.ok(index >= 0, "Der Job tests lädt kein Artefakt hoch");
  const schritt = SCHRITTE[index];
  const zeilen = String(schritt.with.path).split("\n");
  const pfade = zeilen.map((zeile) => zeile.trim()).filter(Boolean);
  return { schritt, pfade, davor: SCHRITTE.slice(0, index) };
}

function mitRotemJob(pruefe) {
  const stellvertreter = mkdtempSync(join(tmpdir(), "docker-"));
  const arbeit = mkdtempSync(join(tmpdir(), "roter-job-"));
  try {
    writeFileSync(join(stellvertreter, "docker"), DOCKER);
    chmodSync(join(stellvertreter, "docker"), AUSFUEHRBAR);
    pruefe(arbeit, () => {
      const umgebung = { ...process.env, PATH: `${stellvertreter}${delimiter}${process.env.PATH}` };
      for (const schritt of hochladen().davor.filter(
        (kandidat) => kandidat.if === "failure()" && kandidat.run,
      )) {
        const lauf = spawnSync("bash", ["-e", "-c", schritt.run], {
          cwd: arbeit,
          env: umgebung,
          encoding: "utf8",
        });
        assert.equal(lauf.status, 0, `${schritt.name}: ${lauf.stderr}`);
      }
    });
  } finally {
    rmSync(stellvertreter, { recursive: true, force: true });
    rmSync(arbeit, { recursive: true, force: true });
  }
}

function serverProtokoll(arbeit, datei) {
  assert.ok(
    hochladen().pfade.includes(datei),
    `Das Artefakt nennt ${datei} nicht: ${hochladen().pfade.join(", ")}`,
  );
  return readFileSync(join(arbeit, datei), "utf8");
}

test("Roter Testjob: das Artefakt trägt neben regression.log die Server-Logs von Postgres und PgBouncer samt stderr", () => {
  mitRotemJob((arbeit, jobWirdRot) => {
    mkdirSync(join(arbeit, ".pruefung"));
    writeFileSync(join(arbeit, REGRESSION), "roter Test\n");

    jobWirdRot();

    assert.equal(serverProtokoll(arbeit, POSTGRES), `postgres ${AUSGABE}\npostgres ${FEHLERAUSGABE}\n`);
    assert.equal(serverProtokoll(arbeit, PGBOUNCER), `pgbouncer ${AUSGABE}\npgbouncer ${FEHLERAUSGABE}\n`);
    assert.equal(readFileSync(join(arbeit, REGRESSION), "utf8"), "roter Test\n");
    const { pfade } = hochladen();
    assert.ok(pfade.includes(REGRESSION), `Das Artefakt nennt ${REGRESSION} nicht: ${pfade.join(", ")}`);
  });
});

for (const [ausgang, status, erwartet] of [["rotem", ROT, true], ["grünem", GRUEN, false]]) {
  test(`Nach ${ausgang} Testjob wird das Protokoll ${erwartet ? "" : "nicht "}hochgeladen`, () => {
    const laufend = laufendeSchritte(TESTS, { github: EREIGNISSE.pull_request }, status);
    assert.equal(laufend.includes(hochladen().schritt), erwartet);
  });
}

test("Roter Testjob ohne Verzeichnis .pruefung: die Server-Logs von Postgres und PgBouncer entstehen trotzdem", () => {
  mitRotemJob((arbeit, jobWirdRot) => {
    jobWirdRot();

    assert.equal(serverProtokoll(arbeit, POSTGRES), `postgres ${AUSGABE}\npostgres ${FEHLERAUSGABE}\n`);
    assert.equal(serverProtokoll(arbeit, PGBOUNCER), `pgbouncer ${AUSGABE}\npgbouncer ${FEHLERAUSGABE}\n`);
  });
});
