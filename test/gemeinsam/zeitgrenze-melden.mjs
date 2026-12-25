import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import process, { argv, env } from "node:process";
import { isMainThread } from "node:worker_threads";

import { brichOffeneStellenAb, merkeTest, wartestand } from "./instanz-ausgabe.js";

export const MELDEDATEI_VARIABLE = "TESTWARTEN_DATEI";

const TESTDATEI = /\.test\.[jt]s$/;
const ZEITGRENZE_GERISSEN = "testTimeoutFailure";
const ABBRUCHSIGNAL = "SIGTERM";
const ziel = env[MELDEDATEI_VARIABLE];
const skript = argv[1] ?? "";

function melden(kopf, signal) {
  appendFileSync(ziel, `${kopf}\n${wartestand(signal)}\n`);
}

const istTestdateiSelbst = isMainThread && Boolean(env.NODE_TEST_CONTEXT) && TESTDATEI.test(skript);

if (ziel && istTestdateiSelbst) {
  const datei = relative(process.cwd(), skript);
  const { afterEach, beforeEach } = await import("node:test");
  beforeEach((t) => merkeTest(t.signal));
  afterEach((t) => {
    if (t.error?.failureType !== ZEITGRENZE_GERISSEN) return;
    melden(`✗ ${t.name} (${datei}) riss seine Zeitgrenze`, t.signal);
    brichOffeneStellenAb(new Error(`Abgebrochen, weil der Test „${t.name}“ seine Zeitgrenze erreicht hat`), t.signal);
  });
  const vorDemEndeMelden = () => {
    try {
      melden(`✗ ${datei} lief beim Abbruch noch`);
    } finally {
      process.off(ABBRUCHSIGNAL, vorDemEndeMelden);
      process.kill(process.pid, ABBRUCHSIGNAL);
    }
  };
  process.on(ABBRUCHSIGNAL, vorDemEndeMelden);
  const testlaeuferIstWeg = vorDemEndeMelden;
  for (const ausgabe of [process.stdout, process.stderr]) ausgabe.once("error", testlaeuferIstWeg);
}
