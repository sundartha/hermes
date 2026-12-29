import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { arbeitsplatz, jobAusfuehren } from "../helpers/workflow-aufruf.js";
import { EREIGNISSE, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const BAU_AKTION = "./.github/actions/website-bauen";
const WEB_TESTDATEI = "apps/web/test/bezahlen-kauf.test.js";

const TESTSTART = `if [ -z "\${WEBSITE_DIST:-}" ]; then echo "Tests starten ohne vorab gebaute Website" >> "$PROTOKOLL"
elif [ ! -f "$WEBSITE_DIST/index.html" ]; then echo "Tests starten, aber in WEBSITE_DIST liegt keine Website" >> "$PROTOKOLL"
else echo "Tests lesen die Website für $(cat "$WEBSITE_DIST/index.html")" >> "$PROTOKOLL"
fi`;

const NPM = `case "$*" in
*"run build"*)
  if [ "$BAU_SCHEITERT" = ja ]; then echo "Bau scheitert" >> "$PROTOKOLL"; exit 1; fi
  echo "Website gebaut für $PUBLIC_GATEWAY_URL" >> "$PROTOKOLL"
  mkdir -p "$GITHUB_WORKSPACE/apps/web/dist"
  echo "$PUBLIC_GATEWAY_URL" > "$GITHUB_WORKSPACE/apps/web/dist/index.html" ;;
*)
  ${TESTSTART} ;;
esac`;

const NODE = `case "$*" in
*"testbaenke-run.mjs chrome-pruefen"*) ;;
*)
  ${TESTSTART} ;;
esac`;

const GIT = `case "$1" in
diff) echo "$GEAENDERTE_DATEI" ;;
esac`;

function mitSchrittenDerBauAktion(job) {
  const steps = job.steps.flatMap((schritt) => {
    if (schritt.uses !== BAU_AKTION) return [schritt];
    const aktion = parse(readFileSync(join(WURZEL, BAU_AKTION, "action.yml"), "utf8"));
    return aktion.runs.steps.map((innen) => ({ ...innen, if: schritt.if }));
  });
  return { ...WORKFLOW, jobs: { teil: { ...job, steps } } };
}

async function jobLaufen(t, name, { bauScheitert = "nein", geaenderteDatei = WEB_TESTDATEI } = {}) {
  const platz = arbeitsplatz("website-vorab");
  t.after(platz.aufraeumen);
  for (const [befehl, skript] of Object.entries({ npm: NPM, node: NODE, git: GIT })) {
    writeFileSync(join(platz.bin, befehl), `#!/usr/bin/env bash\n${skript}\n`);
    chmodSync(join(platz.bin, befehl), 0o755);
  }
  const protokoll = join(platz.ordner, "protokoll");
  const { rot } = await jobAusfuehren(mitSchrittenDerBauAktion(WORKFLOW.jobs[name]), "teil", {
    kontext: {
      github: { ...EREIGNISSE.pull_request, workspace: platz.arbeit },
      needs: {
        verteilung: { outputs: { web_verteilung: JSON.stringify([[WEB_TESTDATEI]]) } },
        "website-auswahl": { outputs: { betroffen: "true", dateien: "[]" } },
        "widget-auswahl": { outputs: { betroffen: "false" } },
      },
      matrix: { teil: 1, lauf: 1 },
      strategy: { "job-index": 0, "job-total": 1 },
    },
    platz,
    zusatzUmgebung: { PROTOKOLL: protokoll, BAU_SCHEITERT: bauScheitert, GEAENDERTE_DATEI: geaenderteDatei },
  });
  const ablauf = existsSync(protokoll) ? readFileSync(protokoll, "utf8").trim().split("\n") : [];
  return { rot, ablauf };
}

for (const { name, job } of [
  { name: "Ein Teil der Web-Tests", job: "webtests" },
  { name: "Die Wiederholung geänderter Tests", job: "wiederholung" },
]) {
  test(`${name} baut die Website einmal für die Live-Adresse, und danach lesen die Tests diesen Bau`, async (t) => {
    const lauf = await jobLaufen(t, job);
    assert.deepEqual(lauf, {
      rot: false,
      ablauf: ["Website gebaut für https://app.sundartha.com", "Tests lesen die Website für https://app.sundartha.com"],
    });
  });

  test(`${name} wird rot und startet keinen Test, wenn der Bau der Website scheitert`, async (t) => {
    const lauf = await jobLaufen(t, job, { bauScheitert: "ja" });
    assert.deepEqual(lauf, { rot: true, ablauf: ["Bau scheitert"] });
  });
}

test("Ändert ein Pull Request keine Testdatei, baut die Wiederholung die Website nicht", async (t) => {
  const lauf = await jobLaufen(t, "wiederholung", { geaenderteDatei: "apps/web/test/bezahlseite.js" });
  assert.deepEqual(lauf, { rot: false, ablauf: [] });
});
