import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";
import { staging } from "../../tools/deploy-weg/staging.mjs";

const text = readFileSync(".github/workflows/staging.yml", "utf8");
const jobs = text.slice(text.indexOf("\njobs:\n"));
const entscheidenJob = jobs.slice(jobs.indexOf("  entscheiden:\n"), jobs.indexOf("  staging:\n"));
const stagingJob = jobs.slice(jobs.indexOf("  staging:\n"), jobs.indexOf("  lastlauf:\n"));
const bauSchritt = stagingJob.slice(
  stagingJob.indexOf("- name: Staging bauen"),
  stagingJob.indexOf("- name: Staging abwarten und prüfen"),
);

const COMMIT = "e2132525" + "a".repeat(32);
const ALT = "41e3ddbe" + "b".repeat(32);
const SCHLUESSEL = "rnd_" + "k".repeat(30);
const DIENSTE = { "hermes-staging": "srv-staging1", "hermes-web-staging": "srv-webstaging2" };
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

test("ein eigener Job entscheidet vor dem Staging-Job, ob gebaut wird", () => {
  assert.ok(entscheidenJob.length > 0);
  assert.match(entscheidenJob, /node tools\/deploy-weg\.mjs staging-entscheiden --commit "\$GITHUB_SHA"/);
  assert.match(entscheidenJob, /actions: read/);
  assert.match(entscheidenJob, /bauen: \$\{\{ steps\.urteil\.outputs\.bauen \}\}/);
  assert.match(stagingJob, /needs: entscheiden/);
  assert.match(stagingJob, /if: needs\.entscheiden\.outputs\.bauen == 'ja'/);
});

test("der Staging-Job löst den Bau vor dem Abwarten aus, mit dem Render-Schlüssel und für genau den Commit", () => {
  assert.ok(bauSchritt.length > 0);
  assert.match(bauSchritt, /RENDER_API_KEY: \$\{\{ secrets\.RENDER_API_KEY \}\}/);
  assert.match(bauSchritt, /run: node tools\/deploy-weg\.mjs staging-bauen --commit "\$GITHUB_SHA"/);
});

test("der Staging-Job bekommt den privaten Telnyx-Schlüssel nicht", () => {
  assert.match(stagingJob, /STAGING_STATUS_TOKEN: \$\{\{ secrets\.STAGING_STATUS_TOKEN \}\}/);
  assert.doesNotMatch(stagingJob, /STAGING_TELNYX_PRIVATE_KEY/, "der Job staging nennt STAGING_TELNYX_PRIVATE_KEY nicht");
});

test("die Probemeldung nach Slack baut nicht", () => {
  assert.match(bauSchritt, /if: github\.event_name != 'workflow_dispatch' \|\| !inputs\.alarmprobe/);
});

test("der Befehl staging liest den Render-Schlüssel für die Diagnose", () => {
  const zeilen = [];
  const umgebung = {
    STAGING_URL: "https://staging.example",
    STAGING_STATUS_TOKEN: "s".repeat(40),
    GITHUB_TOKEN: "t".repeat(40),
    GITHUB_REPOSITORY: "o/r",
    RENDER_API_KEY: SCHLUESSEL,
  };
  let einstellungen;
  assert.doesNotThrow(() => {
    einstellungen = einstellungenLesen("staging", umgebung, ausgabeAnlegen((zeile) => zeilen.push(zeile)));
  }, "der Befehl staging liest seine Einstellungen ohne Telnyx-Schlüssel");
  assert.equal(einstellungen.renderSchluessel, SCHLUESSEL);
});

async function gegenstelle({ deploys }) {
  const render = createServer((anfrage, rueckgabe) => {
    const url = new URL(anfrage.url, "http://x");
    let daten = [];
    const dienst = url.searchParams.get("name");
    const einzeln = url.pathname.match(/^\/services\/(srv-[a-z0-9]+)\/deploys$/);
    if (url.pathname === "/services" && dienst in DIENSTE) daten = [{ service: { id: DIENSTE[dienst], name: dienst } }];
    else if (einzeln !== null) daten = deploys[einzeln[1]].map((deploy) => ({ deploy }));
    rueckgabe.writeHead(200, { "content-type": "application/json" });
    rueckgabe.end(JSON.stringify(daten));
  });
  const hermes = createServer((anfrage, rueckgabe) => {
    rueckgabe.writeHead(anfrage.url === "/healthz" ? 200 : 404, { "content-type": "application/json" });
    rueckgabe.end(JSON.stringify({ ok: true, commit: ALT }));
  });
  for (const eintrag of [render, hermes]) {
    await new Promise((fertig) => eintrag.listen(0, "127.0.0.1", fertig));
    server.push(eintrag);
  }
  return {
    renderUrl: `http://127.0.0.1:${render.address().port}`,
    stagingUrl: `http://127.0.0.1:${hermes.address().port}`,
  };
}

async function schutzgrenze({ deploys, mitSchluessel = true }) {
  const adressen = await gegenstelle({ deploys });
  let jetzt = 1_700_000_000_000;
  const zeilen = [];
  const ergebnis = await staging({
    einstellungen: {
      ...adressen,
      renderSchluessel: mitSchluessel ? SCHLUESSEL : undefined,
      githubUrl: "http://127.0.0.1:1",
      githubToken: "t".repeat(40),
      repository: "o/r",
      statusToken: "s".repeat(40),
      absichtlichRot: false,
    },
    commit: COMMIT,
    ausgabe: ausgabeAnlegen((zeile) => zeilen.push(zeile)),
    uhr: {
      jetzt: () => jetzt,
      warten: async (ms) => {
        jetzt += ms;
      },
    },
  });
  return { ergebnis, zeilen };
}

const GEBAUT = { status: "live", commit: { id: ALT }, createdAt: "2026-11-28T19:02:11.123456Z" };
const GESCHEITERT = { status: "build_failed", commit: { id: COMMIT }, createdAt: "2026-11-29T20:01:00Z" };

test("Schutzgrenze: je Staging-Dienst die letzten Render-Deploys mit Status, Commit und Zeitpunkt", async () => {
  const { ergebnis, zeilen } = await schutzgrenze({
    deploys: { "srv-staging1": [GESCHEITERT, GEBAUT], "srv-webstaging2": [GEBAUT] },
  });
  assert.equal(ergebnis, false);
  assert.ok(zeilen.includes("Schutzgrenze im Schritt staging erreicht nach 20 Minuten"));
  assert.ok(zeilen.includes(`Render-Deploy hermes-staging: build_failed, Commit ${COMMIT}, 2026-11-29T20:01:00Z`));
  assert.ok(zeilen.includes(`Render-Deploy hermes-staging: live, Commit ${ALT}, 2026-11-28T19:02:11.123456Z`));
  assert.ok(zeilen.includes(`Render-Deploy hermes-web-staging: live, Commit ${ALT}, 2026-11-28T19:02:11.123456Z`));
  assert.ok(zeilen.indexOf("Schutzgrenze im Schritt staging erreicht nach 20 Minuten") < zeilen.findIndex((zeile) => zeile.startsWith("Render-Deploy")));
});

test("Schutzgrenze: ein Dienst ohne Deploy sagt, dass keiner existiert", async () => {
  const { zeilen } = await schutzgrenze({ deploys: { "srv-staging1": [], "srv-webstaging2": [GEBAUT] } });
  assert.ok(zeilen.includes("Render-Deploy hermes-staging: keiner vorhanden"));
  assert.equal(zeilen.includes("Render-Deploy hermes-web-staging: keiner vorhanden"), false);
});

test("Schutzgrenze: nur die drei jüngsten Deploys je Dienst", async () => {
  const { zeilen } = await schutzgrenze({
    deploys: { "srv-staging1": [GESCHEITERT, GEBAUT, GEBAUT, { ...GEBAUT, status: "canceled" }], "srv-webstaging2": [] },
  });
  assert.equal(zeilen.filter((zeile) => zeile.startsWith("Render-Deploy hermes-staging: ")).length, 3);
  assert.equal(zeilen.some((zeile) => zeile.includes("canceled")), false);
});

test("Schutzgrenze ohne Render-Schlüssel: keine Deploy-Zeilen, Ergebnis bleibt rot", async () => {
  const { ergebnis, zeilen } = await schutzgrenze({ deploys: {}, mitSchluessel: false });
  assert.equal(ergebnis, false);
  assert.equal(zeilen.some((zeile) => zeile.startsWith("Render-Deploy")), false);
});

test("Schutzgrenze: Deploy ohne Commit, mit fremdem Status und ohne lesbaren Zeitpunkt wird trotzdem genannt", async () => {
  const { zeilen } = await schutzgrenze({
    deploys: {
      "srv-staging1": [{ status: "irgendwas", createdAt: "gestern" }, { status: "live", commit: { id: "kurz" } }],
      "srv-webstaging2": [],
    },
  });
  assert.ok(zeilen.includes("Render-Deploy hermes-staging: unbekannt, ohne Commit, unbekannt"));
  assert.ok(zeilen.includes("Render-Deploy hermes-staging: live, ohne Commit, unbekannt"));
});
