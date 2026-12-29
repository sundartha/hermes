import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "../helpers.js";

const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");
const DASHBOARD = path.join("docs", "betrieb", "grafana", "dashboard.json");
const REGELN = path.join("docs", "betrieb", "grafana", "alarmregeln.json");
const ANRUFREGELN = path.join("docs", "betrieb", "grafana", "anrufregeln.json");
const BETRIEBSREGELN = path.join("docs", "betrieb", "grafana", "betriebsregeln.json");
const SEITEN = path.join("docs", "betrieb", "alarme");
const TELEMETRIE = path.join("src", "utils", "telemetrie.ts");
const MESSUNG = path.join("src", "utils", "betriebsmessung.ts");

function kopiere() {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-panels-"));
  fs.mkdirSync(path.join(wurzel, "docs", "betrieb", "grafana"), { recursive: true });
  fs.mkdirSync(path.join(wurzel, "src", "utils"), { recursive: true });
  for (const datei of [DASHBOARD, REGELN, ANRUFREGELN, BETRIEBSREGELN, TELEMETRIE, MESSUNG]) {
    if (!fs.existsSync(path.join(ROOT, datei))) continue;
    fs.copyFileSync(path.join(ROOT, datei), path.join(wurzel, datei));
  }
  fs.cpSync(path.join(ROOT, SEITEN), path.join(wurzel, SEITEN), { recursive: true });
  return wurzel;
}

function pruefe(wurzel) {
  return spawnSync(process.execPath, [SKRIPT, "--panels", "--wurzel", wurzel], {
    encoding: "utf8",
  });
}

describe("Dashboard und gelieferte Kennzahlen", () => {
  it("vollständiger Stand ist grün", () => {
    const lauf = pruefe(kopiere());
    assert.equal(lauf.status, 0, lauf.stdout + lauf.stderr);
  });

  it("entferntes Panel wird mit dem Kennzahl-Namen gemeldet", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, DASHBOARD);
    const dashboard = JSON.parse(fs.readFileSync(datei, "utf8"));
    dashboard.panels = dashboard.panels.filter(
      (panel) => !JSON.stringify(panel).includes("hermes_db_pool_waiting"),
    );
    fs.writeFileSync(datei, JSON.stringify(dashboard));
    const lauf = pruefe(wurzel);
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.stdout + lauf.stderr, /hermes\.db\.pool\.waiting: kein Panel/);
  });

  it("neue Kennzahl ohne Panel wird mit ihrem Namen gemeldet", () => {
    const wurzel = kopiere();
    const datei = path.join(wurzel, MESSUNG);
    const quelle = fs.readFileSync(datei, "utf8");
    fs.writeFileSync(datei, quelle.replace("});", '  neu: "hermes.neu.kennzahl",\n});'));
    const lauf = pruefe(wurzel);
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.stdout + lauf.stderr, /hermes\.neu\.kennzahl: kein Panel/);
  });

  it("fehlendes Dashboard ist rot", () => {
    const wurzel = kopiere();
    fs.rmSync(path.join(wurzel, DASHBOARD), { force: true });
    const lauf = pruefe(wurzel);
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.stdout + lauf.stderr, /dashboard\.json/);
  });

  it("Quellen ohne Kennzahlen sind rot", () => {
    const wurzel = kopiere();
    fs.writeFileSync(path.join(wurzel, TELEMETRIE), "");
    fs.writeFileSync(path.join(wurzel, MESSUNG), "");
    const lauf = pruefe(wurzel);
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.stdout + lauf.stderr, /keine Kennzahlen/);
  });
});

const NAMEN_MIT_EINHEIT = {
  hermes_http_server_duration: "hermes_http_server_duration_milliseconds",
  hermes_anbieter_dauer: "hermes_anbieter_dauer_milliseconds",
  hermes_eventloop_delay_p99: "hermes_eventloop_delay_p99_milliseconds",
  hermes_eventloop_delay_max: "hermes_eventloop_delay_max_milliseconds",
  hermes_deadline_round_max: "hermes_deadline_round_max_milliseconds",
  hermes_store_save_duration: "hermes_store_save_duration_seconds",
  hermes_queue_oldest_age: "hermes_queue_oldest_age_seconds",
  hermes_db_transaction_oldest_age: "hermes_db_transaction_oldest_age_seconds",
  hermes_call_duration: "hermes_call_duration_seconds",
  hermes_call_answer_time: "hermes_call_answer_time_seconds",
};

function ohneEndung(datei, mitEndung, ohne) {
  const wurzel = kopiere();
  const ziel = path.join(wurzel, datei);
  const text = fs.readFileSync(ziel, "utf8");
  fs.writeFileSync(ziel, text.replaceAll(mitEndung, ohne));
  return pruefe(wurzel);
}

function mitQuelle(wurzel, aendere) {
  const ziel = path.join(wurzel, MESSUNG);
  const vorher = fs.readFileSync(ziel, "utf8");
  const nachher = aendere(vorher);
  assert.notEqual(nachher, vorher, "die Kopie der Quelle wurde geändert");
  fs.writeFileSync(ziel, nachher);
}

function mitPanel(wurzel, expr) {
  const datei = path.join(wurzel, DASHBOARD);
  const dashboard = JSON.parse(fs.readFileSync(datei, "utf8"));
  dashboard.panels.push({ title: "Neue Dauer", targets: [{ expr }] });
  fs.writeFileSync(datei, JSON.stringify(dashboard));
}

function mitNeuerDauer(wurzel, einheit) {
  mitQuelle(wurzel, (text) =>
    text.replace(
      '  nummernkaufAufgegeben: "hermes.number_order.given_up",\n',
      '  nummernkaufAufgegeben: "hermes.number_order.given_up",\n  neueDauer: "hermes.neu.dauer",\n',
    ) + `\nconst neu = meter.createHistogram(NAMEN.neueDauer, { unit: "${einheit}" });\n`,
  );
}

function mitAlterEinheit(wurzel, einheit) {
  mitQuelle(wurzel, (text) =>
    text.replace(/(NAMEN\.warteschlangeAlter, \{ unit: )"s"/, `$1"${einheit}"`),
  );
}

describe("Kennzahl-Namen mit Einheiten-Endung wie in Grafana", () => {
  it("der Stand des Repos ist mit Panel-Prüfung still grün", () => {
    const lauf = spawnSync(process.execPath, [SKRIPT, "--panels"], { encoding: "utf8" });
    assert.deepEqual([lauf.status, lauf.stdout, lauf.stderr], [0, "", ""]);
  });

  for (const [basis, mitEndung] of Object.entries(NAMEN_MIT_EINHEIT)) {
    it(`das Dashboard nennt ${mitEndung}, ohne Endung meldet die Prüfung ${basis}`, () => {
      const lauf = ohneEndung(DASHBOARD, mitEndung, basis);
      assert.equal(lauf.status, 1, `${DASHBOARD} nennt ${mitEndung} mit der Einheiten-Endung aus Grafana: ${lauf.stderr}`);
      assert.match(lauf.stderr, new RegExp(`^dashboard\\.json: Kennzahl ${basis}(_bucket|_sum|_count)? gibt es nicht$`, "m"));
    });
  }

  it("Kennzahl ohne Endung in betriebsregeln.json macht ihre Regel rot", () => {
    const lauf = ohneEndung(BETRIEBSREGELN, "hermes_queue_oldest_age_seconds", "hermes_queue_oldest_age");
    assert.equal(lauf.status, 1, `Prüfung meldet die Kennzahl ohne Einheiten-Endung: ${lauf.stderr}`);
    assert.match(lauf.stderr, /^warteschlange-alter: Kennzahl hermes_queue_oldest_age gibt es nicht$/m);
  });

  it("Kennzahl ohne Endung in alarmregeln.json macht ihre Regel rot", () => {
    const lauf = ohneEndung(
      REGELN,
      "hermes_http_server_duration_milliseconds_bucket",
      "hermes_http_server_duration_bucket",
    );
    assert.equal(lauf.status, 1, `Prüfung meldet die Kennzahl ohne Einheiten-Endung: ${lauf.stderr}`);
    assert.match(lauf.stderr, /^http-dauer-p95: Kennzahl hermes_http_server_duration_bucket gibt es nicht$/m);
  });

  it("Kennzahl ohne Endung in anrufregeln.json macht ihre Regel rot", () => {
    const lauf = ohneEndung(
      ANRUFREGELN,
      "hermes_call_answer_time_seconds_count",
      "hermes_call_answer_time_count",
    );
    assert.equal(lauf.status, 1, `Prüfung meldet die Kennzahl ohne Einheiten-Endung: ${lauf.stderr}`);
    assert.match(lauf.stderr, /^anruf-annahmezeit: Kennzahl hermes_call_answer_time_count gibt es nicht$/m);
  });

  it("andere Einheit in der Quelle macht Regel und Panel rot", () => {
    const wurzel = kopiere();
    mitAlterEinheit(wurzel, "ms");
    const lauf = pruefe(wurzel);
    assert.equal(lauf.status, 1, `Prüfung leitet die Endung aus der Einheit in der Quelle ab: ${lauf.stderr}`);
    assert.match(lauf.stderr, /^warteschlange-alter: Kennzahl hermes_queue_oldest_age_seconds gibt es nicht$/m);
    assert.match(lauf.stderr, /hermes\.queue\.oldest_age: kein Panel/);
  });

  it("unbekannte Einheit in der Quelle wird gemeldet", () => {
    const wurzel = kopiere();
    mitAlterEinheit(wurzel, "min");
    const lauf = pruefe(wurzel);
    assert.equal(lauf.status, 1, `Prüfung meldet eine Einheit außer s und ms: ${lauf.stderr}`);
    assert.match(lauf.stderr, /hermes\.queue\.oldest_age: Einheit min unbekannt/);
  });

  it("Einheit als Konstante statt Literal ist nicht ablesbar und macht die Prüfung rot", () => {
    const wurzel = kopiere();
    mitQuelle(wurzel, (text) =>
      `const EINHEIT_S = "s";\n${text.replace(/(NAMEN\.warteschlangeAlter, \{ unit: )"s"/, "$1EINHEIT_S")}`,
    );
    const lauf = pruefe(wurzel);
    assert.equal(lauf.status, 1, `Prüfung meldet eine Einheit, die sie nicht ablesen kann: ${lauf.stderr}`);
    assert.match(lauf.stderr, /betriebsmessung\.ts: Einheit in .*warteschlangeAlter.* nicht ablesbar/);
  });

  it("neue Dauer in Sekunden mit Panel ohne Endung ist rot", () => {
    const wurzel = kopiere();
    mitNeuerDauer(wurzel, "s");
    mitPanel(wurzel, "histogram_quantile(0.95, sum by (le) (rate(hermes_neu_dauer_bucket[5m])))");
    const lauf = pruefe(wurzel);
    assert.equal(lauf.status, 1, `Prüfung verlangt für eine neue Dauer in s die Endung _seconds: ${lauf.stderr}`);
    assert.match(lauf.stderr, /hermes\.neu\.dauer: kein Panel/);
    assert.match(lauf.stderr, /^dashboard\.json: Kennzahl hermes_neu_dauer_bucket gibt es nicht$/m);
  });

  it("neue Dauer in Sekunden mit Panel auf hermes_neu_dauer_seconds_bucket ist grün", () => {
    const wurzel = kopiere();
    mitNeuerDauer(wurzel, "s");
    mitPanel(wurzel, "histogram_quantile(0.95, sum by (le) (rate(hermes_neu_dauer_seconds_bucket[5m])))");
    const lauf = pruefe(wurzel);
    assert.equal(lauf.status, 0, `Panel mit Endung _seconds deckt die neue Dauer: ${lauf.stderr}`);
  });

  it("neue Dauer in Millisekunden verlangt die Endung _milliseconds", () => {
    const wurzel = kopiere();
    mitNeuerDauer(wurzel, "ms");
    mitPanel(wurzel, "histogram_quantile(0.95, sum by (le) (rate(hermes_neu_dauer_milliseconds_bucket[5m])))");
    const lauf = pruefe(wurzel);
    assert.equal(lauf.status, 0, `Panel mit Endung _milliseconds deckt die neue Dauer: ${lauf.stderr}`);
  });
});
