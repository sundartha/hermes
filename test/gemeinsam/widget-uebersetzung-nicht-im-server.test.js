import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { kindUmgebung } from "./kind-umgebung.mjs";

const UEBERSETZUNG = "/src/ui/widgets/gemeinsam/uebersetzung.ts";
const ALLE_VIER_SEITEN = 4;

function ausgefuehrteDateien(kind) {
  const ordner = mkdtempSync(join(tmpdir(), "widget-uebersetzung-abdeckung-"));
  try {
    const lauf = spawnSync(process.execPath, [fileURLToPath(new URL(kind, import.meta.url))], {
      env: kindUmgebung({ NODE_ENV: "test", NODE_V8_COVERAGE: ordner }),
      encoding: "utf8",
    });
    const dateien = readdirSync(ordner).flatMap((name) => JSON.parse(readFileSync(join(ordner, name), "utf8")).result.map(({ url }) => url));
    return { status: lauf.status, ausgabe: lauf.stdout, dateien };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const fuehrtUebersetzungAus = (dateien) => dateien.some((url) => url.endsWith(UEBERSETZUNG));

test("Kriterium 5: ein Prozess, der die MCP-Werkzeuge registriert und alle vier Seiten liest, fuehrt uebersetzung.ts nicht selbst aus", () => {
  const lauf = ausgefuehrteDateien("./widget-seiten-lesen-kind.mjs");
  assert.equal(lauf.status, 0, "der Prozess liest die Seiten ohne Fehler");
  assert.deepEqual(JSON.parse(lauf.ausgabe), { seiten: ALLE_VIER_SEITEN, mitUebersetzung: ALLE_VIER_SEITEN }, "alle vier Seiten werden gelesen und tragen das Uebersetzungsskript");
  assert.equal(fuehrtUebersetzungAus(lauf.dateien), false, "der Server buendelt uebersetzung.ts nur, er fuehrt sie nicht aus: sie fehlt in seiner Abdeckung");
});

test("Kriterium 5: ein Prozess, der uebersetzung.ts direkt importiert, fuehrt sie aus und hat sie in seiner Abdeckung", () => {
  const lauf = ausgefuehrteDateien("./widget-uebersetzung-laden-kind.mjs");
  assert.equal(lauf.status, 0, "src/ui/widgets/gemeinsam/uebersetzung.ts laesst sich direkt importieren");
  assert.deepEqual(JSON.parse(lauf.ausgabe), { uebersetzungStarten: "function" });
  assert.equal(fuehrtUebersetzungAus(lauf.dateien), true, "die Abdeckung des Prozesses nennt src/ui/widgets/gemeinsam/uebersetzung.ts");
});
