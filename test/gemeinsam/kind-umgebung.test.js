import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kindUmgebung } from "./kind-umgebung.mjs";

const MUTANT = "__STRYKER_ACTIVE_MUTANT__";
const VORLADEN = `--import=data:text/javascript,${encodeURIComponent("globalThis.vorgeladen = true;")}`;
const AUSGEBEN = "console.log(JSON.stringify({ vorgeladen: globalThis.vorgeladen === true, umgebung: process.env }));";
const STRYKER_KOPF = `globalThis.__stryker__ = { activeMutant: process.env.${MUTANT} };\n`;

function kindMitTestprozessUmgebung(werte) {
  return mitUmgebung(werte, () =>
    JSON.parse(execFileSync(process.execPath, ["-e", AUSGEBEN], { env: kindUmgebung(), encoding: "utf8" })),
  );
}

async function mitUmgebung(werte, arbeit) {
  const vorher = { ...process.env };
  Object.assign(process.env, werte);
  try {
    return await arbeit();
  } finally {
    for (const name of Object.keys(werte)) {
      if (vorher[name] === undefined) delete process.env[name];
      else process.env[name] = vorher[name];
    }
  }
}

test("Mutant und das NODE_OPTIONS-Vorladen des Testprozesses kommen im gestarteten Kind an", async () => {
  const optionen = `${process.env.NODE_OPTIONS ?? ""} ${VORLADEN}`.trim();
  const { vorgeladen, umgebung } = await kindMitTestprozessUmgebung({ [MUTANT]: "probe-kein-mutant", NODE_OPTIONS: optionen });
  assert.equal(umgebung[MUTANT], "probe-kein-mutant");
  assert.equal(vorgeladen, true);
});

test("Soll der Testprozess Datenbankvorlagen frisch bauen, gilt das auch für das gestartete Kind", async () => {
  const { umgebung } = await kindMitTestprozessUmgebung({ TESTVORLAGEN_FRISCH: "1" });
  assert.equal(umgebung.TESTVORLAGEN_FRISCH, "1");
});

test("ein Kind mit Stryker-Kopf, das den Mutanten selbst liest, bekommt ihn trotzdem", async () => {
  const ordner = mkdtempSync(join(tmpdir(), "kind-umgebung-kopf-"));
  const datei = join(ordner, "mutierte-konfiguration.mjs");
  writeFileSync(datei, `${STRYKER_KOPF}console.log(globalThis.__stryker__.activeMutant);\n`);
  try {
    const ausgabe = await mitUmgebung({ [MUTANT]: "7" }, () =>
      execFileSync(process.execPath, [datei], { env: kindUmgebung(), encoding: "utf8" }),
    );
    assert.equal(ausgabe.trim(), "7");
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
});

test("Konfigurationsname, Geheimnisse und Testrunner-Kontext des Testprozesses kommen im Kind nicht an", async () => {
  const fremd = {
    SMTP_HOST: "smtp.aus-der-shell.test",
    NODE_TEST_CONTEXT: "child-v8",
    GITHUB_TOKEN: "ghs_nur_im_testprozess",
    SESSION_SECRET: "nur-im-testprozess",
  };
  const { umgebung } = await kindMitTestprozessUmgebung(fremd);
  for (const name of Object.keys(fremd)) assert.equal(name in umgebung, false, name);
  assert.equal(umgebung[MUTANT], process.env[MUTANT]);
});

test("Werkzeug- und Laufzeitnamen gehen durch, alles andere nicht", async () => {
  const werkzeug = ["NODE_V8_COVERAGE", "STRYKER_ZUSTAND", "TESTKOSTEN_DATEI", "NETZ_BEOBACHTER_LOG", "LC_ALL", "PATH", "HOME"];
  const fremd = ["SMTP_HOST", "GATEWAY_URL", "ANTHROPIC_API_KEY", "SESSION_SECRET", "PATHEXT_FREMD", "NODE_ENV"];
  const werte = Object.fromEntries([...werkzeug, ...fremd].map((name) => [name, "wert"]));
  const umgebung = await mitUmgebung(werte, () => kindUmgebung());
  for (const name of werkzeug) assert.equal(umgebung[name], "wert", name);
  for (const name of fremd) assert.equal(name in umgebung, false, name);
});

test("zusatz gewinnt gegen die Basis, undefined entfernt, NODE_OPTIONS wird verkettet", async () => {
  const umgebung = await mitUmgebung({ NODE_OPTIONS: "--no-warnings" }, () =>
    kindUmgebung({ SMTP_HOST: "aus-dem-test", PATH: undefined, NODE_OPTIONS: "--import x.mjs" }),
  );
  assert.equal(umgebung.SMTP_HOST, "aus-dem-test");
  assert.equal("PATH" in umgebung, false);
  assert.equal(umgebung.NODE_OPTIONS, "--no-warnings --import x.mjs");
});
