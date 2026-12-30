import assert from "node:assert/strict";
import { test } from "node:test";

import { startServer, startServerExpectExit } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./postgres-datenbank.js";
import { mitKurzerFrist } from "./kurze-antwortfrist.mjs";
import { pgStartUmgebung } from "./pg-start-umgebung.js";
import { startAnhalten } from "./start-anhalten.js";
import { vorgaengerStarten } from "./vorgaenger.js";
import { prozessAnAdresse } from "./zwei-prozesse-an-adresse.js";

const ZEITGRENZE = { timeout: 180_000 };
const HTTP_OK = 200;
const EXIT_BEIM_ABSTURZ = 3;
const EINE_STUNDE_MS = 3_600_000;
const RUNDEN_FUER_EINEN_ABBRUCH = 20;
const OHNE_DATENBANK = "postgres://hermes@127.0.0.1:1/hermes";

const AUF_POSTGRES = {
  startServer: (_t, adresse, env) => startServer({ env: pgStartUmgebung(adresse, env) }),
  prozessAnAdresse,
  vorgaengerStarten: (t, adresse, env) => vorgaengerStarten(t, { adresse, env, festgelegt: "HEAD" }),
};
const STARTWEGE = { ...AUF_POSTGRES, starteHermesAufTestdatenbank: (_t, _adresse, env) => starteHermesAufTestdatenbank({ env }) };

const ABSTURZ = `
import { spawn } from "node:child_process";
import { isMainThread } from "node:worker_threads";
if (isMainThread) {
  const nachzuegler = 'setTimeout(() => process.stderr.write("SPAETE-MARKE\\\\n"), 300)';
  spawn(process.execPath, ["-e", nachzuegler], { stdio: ["ignore", "inherit", "inherit"], env: {}, detached: true }).unref();
  process.stderr.write("FRUEHE-MARKE\\n");
  process.exit(${EXIT_BEIM_ABSTURZ});
}
`;
const LAUSCHEN_SCHEITERT = `
import http from "node:http";
http.Server.prototype.listen = () => { throw new Error("Lauschen gescheitert"); };
`;
const vorgeladen = (quelltext) => ({ NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(quelltext)}` });
const STUERZT_AB = vorgeladen(ABSTURZ);
const WIRFT_BEIM_LAUSCHEN = vorgeladen(LAUSCHEN_SCHEITERT);

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

async function nachAllenEigenenFristen(t, starte) {
  const halt = await startAnhalten();
  t.after(() => halt.schliessen());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ergebnis;
  await mitKurzerFrist(async () => {
    ergebnis = starte(halt.umgebung).then((gestartet) => ({ gestartet }), (fehler) => ({ fehler }));
    const zuerst = await Promise.race([halt.angehalten, ergebnis]);
    assert.equal(zuerst.fehler, undefined, "Hermes läuft bis zum angehaltenen Start");
    t.mock.timers.tick(EINE_STUNDE_MS);
    for (let runde = 0; runde < RUNDEN_FUER_EINEN_ABBRUCH; runde += 1) await naechsteRunde();
  });
  t.mock.timers.reset();
  await halt.freigeben();
  const { gestartet, fehler } = await ergebnis;
  assert.equal(fehler?.message, undefined, "Ein langsamer Start ist kein Fehler");
  return gestartet;
}

for (const [name, starte] of Object.entries(STARTWEGE)) {
  test(`${name}: stürzt Hermes beim Start ab, nennt der Fehler den Exit-Code und die ganze Ausgabe, auch späte Zeilen`, ZEITGRENZE, async (t) => {
    await assert.rejects(starte(t, OHNE_DATENBANK, STUERZT_AB), ({ message }) => {
      assert.match(message, new RegExp(`beendet \\(code ${EXIT_BEIM_ABSTURZ}\\)`));
      assert.match(message, /FRUEHE-MARKE/);
      assert.match(message, /SPAETE-MARKE/);
      return true;
    });
  });

  test(`${name}: ist Hermes erst bereit, nachdem jede eigene Frist abgelaufen wäre, startet der Test normal`, ZEITGRENZE, async (t) => {
    const db = name in AUF_POSTGRES ? await echteDatenbank(t) : { adresse: "" };
    if (!db) return;
    const hermes = await nachAllenEigenenFristen(t, (env) => starte(t, db.adresse, env));
    t.after(() => hermes.stop());
    assert.equal((await abrufMitFrist(`${hermes.localUrl}/healthz`)).status, HTTP_OK);
  });
}

test("starteHermesAufTestdatenbank: wirft Hermes beim Hochfahren einen Fehler, nennt der Test Exit-Code und Grund", ZEITGRENZE, async () => {
  await assert.rejects(starteHermesAufTestdatenbank({ env: WIRFT_BEIM_LAUSCHEN }), ({ message }) => {
    assert.match(message, /beendet \(code 1\)/);
    assert.match(message, /Lauschen gescheitert/);
    return true;
  });
});

test("startServerExpectExit: endet Hermes erst, nachdem jede eigene Frist abgelaufen wäre, bekommt der Test Exit-Code und Ausgabe", ZEITGRENZE, async (t) => {
  const { code, output } = await nachAllenEigenenFristen(t, (env) => startServerExpectExit({ env: { ...env, DATABASE_URL: "" } }));
  assert.equal(code, 1, output);
  assert.match(output, /DATABASE_URL/);
});

test("startServerExpectExit: startet Hermes doch, ist der Test ohne Frist sofort rot, zeigt die Ausgabe, und der Prozess ist beendet", ZEITGRENZE, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const halt = await startAnhalten();
  t.after(() => halt.schliessen());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gescheitert = assert.rejects(startServerExpectExit({ env: pgStartUmgebung(db.adresse, halt.umgebung) }), ({ message }) => {
    assert.match(message, /NICHT beendet/);
    assert.match(message, /laeuft auf http:\/\/localhost:\d+/);
    return true;
  });
  await halt.freigeben();
  await gescheitert;
  await halt.prozessBeendet();
});
