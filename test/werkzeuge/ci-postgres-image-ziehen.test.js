import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const AKTION = parse(
  readFileSync(new URL("../../.github/actions/postgres/action.yml", import.meta.url), "utf8"),
);
const SCHRITT = AKTION.runs.steps.find((schritt) => schritt.name === "Postgres starten");
const IMAGE = SCHRITT.env.POSTGRES_IMAGE;
const AUSFUEHRBAR = 0o755;
const ABRUFE_HOECHSTENS = 4;
const DOCKER = `#!/bin/sh
echo "docker $*" >> "$AUFRUFE"
case "$1" in
  pull)
    abrufe=$(grep -c "^docker pull " "$AUFRUFE")
    if [ "$abrufe" -le "$FEHLSCHLAEGE" ]; then
      echo "failed to copy: cloudfront.docker.com: connection reset by peer" >&2
      exit 1
    fi
    ;;
  run | exec) ;;
  *) exit 64 ;;
esac
`;
const SLEEP = `#!/bin/sh
echo "sleep $*" >> "$AUFRUFE"
`;

function starten(fehlschlaege) {
  const ordner = mkdtempSync(join(tmpdir(), "image-ziehen-"));
  try {
    for (const [name, inhalt] of Object.entries({ docker: DOCKER, sleep: SLEEP })) {
      writeFileSync(join(ordner, name), inhalt);
      chmodSync(join(ordner, name), AUSFUEHRBAR);
    }
    const protokoll = join(ordner, "aufrufe.txt");
    writeFileSync(protokoll, "");
    const lauf = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", SCHRITT.run], {
      cwd: ordner,
      encoding: "utf8",
      env: {
        ...process.env,
        ...SCHRITT.env,
        PATH: `${ordner}${delimiter}${process.env.PATH}`,
        AUFRUFE: protokoll,
        FEHLSCHLAEGE: String(fehlschlaege),
      },
    });
    const aufrufe = readFileSync(protokoll, "utf8").split("\n").filter(Boolean);
    const befehle = aufrufe.map((aufruf) => aufruf.split(" ").slice(0, 2).join(" "));
    return { status: lauf.status, ausgabe: lauf.stdout + lauf.stderr, aufrufe, befehle };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const mit = (aufrufe, anfang) => aufrufe.filter((aufruf) => aufruf.startsWith(anfang));

test("Postgres starten: scheitert der Abruf des Images zweimal, startet der dritte Versuch den Container mit demselben Digest", () => {
  const { status, ausgabe, aufrufe, befehle } = starten(2);

  assert.equal(status, 0, ausgabe);
  assert.match(IMAGE, /^postgres:[\d.]+@sha256:[0-9a-f]{64}$/);
  const abrufe = mit(aufrufe, "docker pull ");
  assert.deepEqual(
    abrufe.map((aufruf) => aufruf.split(" ").at(-1)),
    [IMAGE, IMAGE, IMAGE],
  );
  assert.deepEqual(mit(aufrufe, "docker run "), [
    `docker run --detach --name postgres --publish 5432:5432 --env POSTGRES_HOST_AUTH_METHOD=trust ${IMAGE} -c shared_preload_libraries=pg_stat_statements -c pg_stat_statements.track=none -c fsync=off`,
  ]);
  assert.deepEqual(
    befehle.map((befehl) => befehl.replace(/^sleep \d+$/, "sleep")),
    ["docker pull", "sleep", "docker pull", "sleep", "docker pull", "docker run", "docker exec"],
  );
});

test("Postgres starten: gelingt der erste Abruf, folgt ohne Pause der Start", () => {
  const { status, ausgabe, befehle } = starten(0);

  assert.equal(status, 0, ausgabe);
  assert.deepEqual(befehle, ["docker pull", "docker run", "docker exec"]);
});

test("Postgres starten: gelingt erst der vierte Abruf, startet der Container noch", () => {
  const { status, ausgabe, aufrufe } = starten(ABRUFE_HOECHSTENS - 1);

  assert.equal(status, 0, ausgabe);
  assert.equal(mit(aufrufe, "docker pull ").length, ABRUFE_HOECHSTENS);
  assert.equal(mit(aufrufe, "docker run ").length, 1);
});

test("Postgres starten: scheitert jeder Abruf, endet der Schritt nach vier Abrufen rot und startet keinen Container", () => {
  const { status, ausgabe, befehle } = starten(Number.MAX_SAFE_INTEGER);

  assert.notEqual(status, 0, ausgabe);
  assert.deepEqual(
    befehle.map((befehl) => befehl.replace(/^sleep \d+$/, "sleep")),
    ["docker pull", "sleep", "docker pull", "sleep", "docker pull", "sleep", "docker pull"],
  );
});
