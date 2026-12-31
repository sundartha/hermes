import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { pruefePanels } from "../../scripts/betrieb-pruefen.mjs";
import { ROOT } from "../helpers.js";

const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");
const DASHBOARD = path.join("docs", "betrieb", "grafana", "dashboard.json");
const REGELN = path.join("docs", "betrieb", "grafana", "alarmregeln.json");
const TELEMETRIE = path.join("src", "utils", "telemetrie.ts");

function dashboardMit(ausdruecke, kennzahlen) {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "panel-token-"));
  fs.mkdirSync(path.join(wurzel, "docs", "betrieb", "grafana"), { recursive: true });
  fs.mkdirSync(path.join(wurzel, "src", "utils"), { recursive: true });
  const panels = ausdruecke.map((expr) => ({ targets: [{ expr }] }));
  fs.writeFileSync(path.join(wurzel, DASHBOARD), JSON.stringify({ panels }));
  fs.writeFileSync(path.join(wurzel, REGELN), "[]");
  fs.writeFileSync(
    path.join(wurzel, TELEMETRIE),
    kennzahlen.map((name, i) => `export const k${i} = "${name}";\n`).join(""),
  );
  fs.writeFileSync(path.join(wurzel, "src", "utils", "betriebsmessung.ts"), "");
  return wurzel;
}

const OHNE_PANEL = "hermes.x: kein Panel in docs/betrieb/grafana/dashboard.json";
const unbekannt = (kennzahl) => `dashboard.json: Kennzahl ${kennzahl} gibt es nicht`;

describe("Panel deckt eine Kennzahl nur als ganzes Metrik-Token", () => {
  it("Präfix-Kennzahl wird nicht von der längeren gedeckt: betrieb-pruefen.mjs --panels endet rot und nennt nur sie", () => {
    const wurzel = dashboardMit(["max(hermes_db_pool_open)"], ["hermes.db.pool", "hermes.db.pool.open"]);
    const { status, stderr } = spawnSync(process.execPath, [SKRIPT, "--panels", "--wurzel", wurzel], { encoding: "utf8" });
    assert.deepEqual({ status, stderr }, { status: 1, stderr: "hermes.db.pool: kein Panel in docs/betrieb/grafana/dashboard.json\n" });
  });

  for (const [expr, befunde] of [
    ["hermes_x", []],
    ['hermes_x{a="b"}', []],
    ["rate(hermes_x[5m])", []],
    ["sum(hermes_x)", []],
    ["a / hermes_x", []],
    ["hermes_x_bucket", []],
    ["hermes_x_sum", []],
    ["hermes_x_count", []],
    ["hermes_x_total", []],
    ["hermes_xy + hermes_x", [unbekannt("hermes_xy")]],
    ["hermes_x_sumx + hermes_x_sum", [unbekannt("hermes_x_sumx")]],
    ["hermes_x_open", [OHNE_PANEL, unbekannt("hermes_x_open")]],
    ["hermes_xy", [OHNE_PANEL, unbekannt("hermes_xy")]],
    ["hermes_x_totals", [OHNE_PANEL, unbekannt("hermes_x_totals")]],
    ["xhermes_x", [OHNE_PANEL]],
    ["hermes_xy + hermes_x_sumx", [OHNE_PANEL, unbekannt("hermes_xy"), unbekannt("hermes_x_sumx")]],
  ]) {
    it(`Kennzahl hermes.x mit dem Panel ${expr}: ${befunde.length === 0 ? "nichts zu melden" : "gemeldet"}`, () => {
      assert.deepEqual(pruefePanels(dashboardMit([expr], ["hermes.x"])), befunde);
    });
  }
});
