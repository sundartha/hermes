import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { bauMessBaum, spawnDry } from "../_iel-messbaum.mjs";
import { warteAufMail } from "../abrechnung/widerruf-hilfen.js";
import { gibDatenbankFrei, sperreDatenbank } from "../anrufe/hermes-mit-postgres.js";
import { initInhaltAufTestdatenbank } from "../anrufe/init-inhalt-testdatenbank.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { fristImKindUmgebung, lasseFristAblaufen } from "../gemeinsam/frist-im-kind.mjs";
import { brichOffeneStellenAb, wartestand } from "../gemeinsam/instanz-ausgabe.js";
import { frageKind } from "../gemeinsam/kind-fragen.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { skriptLaufGegenTestdatenbank } from "../gemeinsam/skript-lauf-pg.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { ohneZuWarten } from "../gemeinsam/speicher-mit-haltestellen.js";
import { HAENGT_ZEILE, startAnhalten } from "../gemeinsam/start-anhalten.js";
import { vorgaengerStarten } from "../gemeinsam/vorgaenger.js";
import { angerufenerHebtAb } from "../gemeinsam/vorspann-fahrzeug.js";
import { prozessAnAdresse } from "../gemeinsam/zwei-prozesse-an-adresse.js";
import { startServer, startServerExpectExit } from "../helpers.js";
import { testlaufMessen } from "../helpers/abdeckung-im-plan.mjs";
import { bashSchritt, runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const TESTLAUF = resolve(import.meta.dirname, "../testbaenke-run.mjs");
const PG_HELFER = pathToFileURL(resolve(import.meta.dirname, "../pg-helpers.js")).href;
const INSTANZ_AUSGABE = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/instanz-ausgabe.js")).href;
const ANTWORTFRIST = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/antwortfrist.mjs")).href;
const ANFRAGE_MIT_FRIST = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/anfrage-mit-frist.mjs")).href;
const ABRECHNUNGS_GERUEST = pathToFileURL(resolve(import.meta.dirname, "../abrechnung/server-mit-testdatenbank.js")).href;
const TESTFRIST = { timeout: 180_000 };
const ABSCHNITT = "Worauf gewartet wurde:";
const LAUFGRENZE_MS = 600_000;
const LAUFGRENZE_NACH_SIGNAL_MINUTEN = "1";
const LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT = { HERMES_ZEITGRENZE_MINUTEN: "1" };
const BASH_MIT_MAPFILE = 4;
const NUR_AUSSEN = ["GITHUB_ACTIONS", "HERMES_LOKAL_SCHWER", "TEST_TIEFE", "HERMES_AUFRUFER_PID", "NODE_TEST_CONTEXT"];

function umgebung(zusatz = {}) {
  const basis = { ...process.env, ...zusatz };
  for (const name of NUR_AUSSEN) delete basis[name];
  return basis;
}

function abschnitt(ausgabe) {
  const [, text = ""] = ausgabe.split(ABSCHNITT);
  return text;
}

function neuerOrdner(t) {
  const ordner = mkdtempSync(join(tmpdir(), "wartestelle-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  return ordner;
}

function starte(t, [befehl, ...argumente], optionen) {
  const lauf = spawn(befehl, argumente, { stdio: ["ignore", "pipe", "pipe"], ...optionen });
  const text = { wert: "" };
  for (const strom of [lauf.stdout, lauf.stderr]) strom.on("data", (teil) => (text.wert += teil));
  const ende = once(lauf, "close").then(([status, signal]) => ({ status, signal, ausgabe: text.wert }));
  t.after(async () => {
    if (lauf.exitCode === null && lauf.signalCode === null) lauf.kill("SIGTERM");
    await ende;
  });
  return { lauf, ende };
}

function schreibe(ordner, dateien) {
  return Object.entries(dateien).map(([name, quelltext]) => {
    const pfad = join(ordner, name);
    writeFileSync(pfad, quelltext);
    return pfad;
  });
}

async function testlauf(t, dateien, zusatz) {
  const ordner = neuerOrdner(t);
  const pfade = schreibe(ordner, dateien);
  const { ende } = starte(t, [process.execPath, TESTLAUF, "regression", ...pfade], { cwd: ordner, env: umgebung(zusatz) });
  const ergebnis = await ende;
  return { ...ergebnis, protokoll: readFileSync(join(ordner, ".pruefung", "regression.log"), "utf8") };
}

const LADEN = `import { after, before, test } from "node:test";
import { warteBis } from ${JSON.stringify(PG_HELFER)};
const lebt = setInterval(() => {}, 1000);
after(() => clearInterval(lebt));
`;
const HAENGT_IM_BEFORE = `import { before, test } from "node:test";
import { connect } from "node:net";
import { warteAuf } from ${JSON.stringify(INSTANZ_AUSGABE)};
setInterval(() => {}, 1000);
const melden = () => process.env.PROBE_ADRESSE && connect(process.env.PROBE_ADRESSE).on("error", () => {});
before(() => warteAuf(() => "Antwort von Hermes", () => { melden(); return new Promise(() => {}); }));
test("kommt nie dran", () => {});
`;
const STELLE_IM_BEFORE = /wartet auf: Antwort von Hermes \(.*haengt-im-before\.test\.js:6\)/;

test("Läuft ein Test beim Warten auf Hermes in seine Zeitgrenze, nennt der rote Lauf die Wartestelle, den zuletzt gelesenen Wert und die letzten Zeilen von Hermes", TESTFRIST, async (t) => {
  const { status, ausgabe, protokoll } = await testlauf(t, {
    "wartet.test.js": `import { after, before, test } from "node:test";
import { starteHermesAufTestdatenbank } from ${JSON.stringify(PG_HELFER)};
let srv;
before(async () => { srv = await starteHermesAufTestdatenbank(); });
after(() => srv.stop());
test("wartet vergeblich", { timeout: 1000 }, async (t) => {
  await srv.warteBis(t, () => 0);
});
`,
  });
  assert.notEqual(status, 0, ausgabe);
  for (const [wo, text] of [["Ausgabe", ausgabe], ["Protokoll", protokoll]]) {
    const gemeldet = abschnitt(text);
    assert.match(gemeldet, /wartet vergeblich/, `${wo} nennt den Test:\n${text}`);
    assert.match(gemeldet, /wartet\.test\.js:7\b/, `${wo} nennt Datei und Zeile der Wartestelle:\n${text}`);
    assert.match(gemeldet, /zuletzt gelesen: 0/, `${wo} nennt den zuletzt gelesenen Wert:\n${text}`);
    assert.match(gemeldet, /laeuft auf http:\/\/localhost:\d+/, `${wo} zeigt, was Hermes zuletzt gemeldet hat:\n${text}`);
    assert.ok(gemeldet.lastIndexOf("zuletzt gelesen") > gemeldet.lastIndexOf("laeuft auf http"), `Die Wartestelle steht nach den Zeilen von Hermes, damit Kürzen sie nicht trifft:\n${text}`);
  }
});

test("Lädt die Testdatei die Wartehilfe erst im Test, erscheint an der Zeitgrenze dieselbe Meldung", TESTFRIST, async (t) => {
  const { status, ausgabe } = await testlauf(t, {
    "spaet-geladen.test.js": `import { test } from "node:test";
const laden = () => import(${JSON.stringify(PG_HELFER)});
test("lädt die Hilfe", async () => { await laden(); });
test("wartet danach", { timeout: 1000 }, async (t) => {
  const lebt = setInterval(() => {}, 1000);
  t.after(() => clearInterval(lebt));
  const { warteBis } = await laden();
  await warteBis(t, {}, () => 0);
});
`,
  });
  assert.notEqual(status, 0, ausgabe);
  assert.match(abschnitt(ausgabe), /wartet danach/, ausgabe);
  assert.match(abschnitt(ausgabe), /spaet-geladen\.test\.js:8\b/, ausgabe);
  assert.match(abschnitt(ausgabe), /zuletzt gelesen: 0/, ausgabe);
});

const MELDET_SICH = `import { connect } from "node:net";
const verbindung = connect(process.env.PROBE_ADRESSE);
await new Promise((fertig) => verbindung.on("connect", fertig));
`;

function zweiHaengenUndEineIstBeendet(server) {
  const lage = { gemeldet: 0, beendet: 0 };
  return new Promise((fertig) => {
    const pruefe = () => lage.gemeldet === 3 && lage.beendet === 1 && fertig();
    server.on("connection", (verbindung) => {
      lage.gemeldet += 1;
      verbindung.resume().on("close", () => {
        lage.beendet += 1;
        pruefe();
      });
      pruefe();
    });
  });
}

test("Endet der Lauf an seiner Zeitgrenze, nennt er genau die noch laufenden Dateien und deren offene Wartestelle", TESTFRIST, async (t) => {
  const ordner = neuerOrdner(t);
  const adresse = join(ordner, "s");
  const server = createServer().listen(adresse);
  t.after(() => server.close());
  await once(server, "listening");
  const pfade = schreibe(ordner, {
    "fertig.test.js": `${MELDET_SICH}import { test } from "node:test";\ntest("fertig", () => {});\nverbindung.unref();\n`,
    "haengt-im-before.test.js": HAENGT_IM_BEFORE,
    "haengt-beim-laden.test.js": `${MELDET_SICH}await new Promise(() => {});\n`,
  });
  const bereit = zweiHaengenUndEineIstBeendet(server);
  const { lauf, ende } = starte(t, [process.execPath, TESTLAUF, "regression", ...pfade, "--", "--test-concurrency=3"], {
    cwd: ordner,
    env: umgebung({ PROBE_ADRESSE: adresse, HERMES_ZEITGRENZE_MINUTEN: "", ...fristImKindUmgebung(LAUFGRENZE_MS) }),
  });
  const vorzeitig = ende.then(({ ausgabe }) => assert.fail(`Der Lauf endete, bevor beide Dateien hingen:\n${ausgabe}`));
  await Promise.race([bereit, vorzeitig]);
  vorzeitig.catch(() => {});
  lasseFristAblaufen(lauf.pid);
  const { status, ausgabe } = await ende;
  const protokoll = readFileSync(join(ordner, ".pruefung", "regression.log"), "utf8");
  assert.equal(status, 1, ausgabe);
  assert.match(ausgabe, /Zeitgrenze von 10 Minuten/);
  for (const text of [ausgabe, protokoll]) {
    const [gemeldet] = abschnitt(text).split("Zeitgrenze von");
    assert.match(gemeldet, STELLE_IM_BEFORE, `Die Wartestelle im before ist genannt:\n${text}`);
    assert.match(gemeldet, /haengt-beim-laden\.test\.js/, `Auch eine Datei ohne Wartestelle ist genannt:\n${text}`);
    assert.doesNotMatch(gemeldet, /fertig\.test\.js/, `Eine fertige Datei hängt nicht:\n${text}`);
  }
});

function bashMitMapfile() {
  const { stdout } = spawnSync("bash", ["-c", "echo $BASH_VERSINFO"], { encoding: "utf8" });
  return Number(stdout) >= BASH_MIT_MAPFILE;
}

function testSchritt(job) {
  const { steps } = workflow("ci.yml").jobs[job];
  const schritt = steps.find(({ run }) => /"\$\{dateien\[@\]\}"/.test(run ?? "") && /\bnpm test\b/.test(run));
  assert.ok(schritt, `Der Job ${job} hat einen Schritt mit npm test`);
  return schritt.run.replace("--chrome-pruefen", "");
}

function npmProjekt(ordner) {
  const { scripts } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8"));
  const befehl = scripts.test.replace("test/testbaenke-run.mjs", JSON.stringify(TESTLAUF));
  writeFileSync(join(ordner, "package.json"), JSON.stringify({ type: "module", scripts: { test: befehl } }));
}

for (const job of ["tests", "widget-browser"]) {
  test(`Bricht GitHub den Testschritt im Job ${job} ab, nennt das Protokoll die hängende Datei und ihre Wartestelle`, TESTFRIST, async (t) => {
    if (!bashMitMapfile()) return t.skip("Bash ab Version 4 fehlt");
    const ordner = neuerOrdner(t);
    const server = createServer().listen(join(ordner, "s"));
    t.after(() => server.close());
    await once(server, "listening");
    npmProjekt(ordner);
    const [datei, skript] = schreibe(ordner, {
      "haengt-im-before.test.js": HAENGT_IM_BEFORE,
      "schritt.sh": testSchritt(job),
    });
    const haengt = once(server, "connection", { signal: t.signal });
    const { lauf, ende } = starte(t, ["bash", "-e", skript], {
      cwd: ordner,
      env: runnerUmgebung({ PROBE_ADRESSE: join(ordner, "s"), DATEIEN: JSON.stringify([basename(datei)]), HERMES_ZEITGRENZE_MINUTEN: LAUFGRENZE_NACH_SIGNAL_MINUTEN }),
    });
    const vorzeitig = ende.then(({ ausgabe }) => assert.fail(`Der Schritt endete, bevor die Datei hing:\n${ausgabe}`));
    await Promise.race([haengt, vorzeitig]);
    vorzeitig.catch(() => {});
    lauf.kill("SIGINT");
    const { ausgabe } = await ende;
    assert.doesNotMatch(ausgabe, /Zeitgrenze von .* Minuten/, `Das Abbruchsignal erreicht den Testlauf, er endet nicht erst an seiner eigenen Grenze:\n${ausgabe}`);
    assert.match(abschnitt(ausgabe), STELLE_IM_BEFORE, `Der Abschnitt nennt Datei und Zeile der Wartestelle:\n${ausgabe}`);
  });
}

test("Ist kein Test an der Zeitgrenze gescheitert, erscheint der Abschnitt nicht, weder bei Grün noch bei Rot aus anderem Grund", TESTFRIST, async (t) => {
  const gruen = await testlauf(t, { "gruen.test.js": `${LADEN}test("grün", (t) => warteBis(t, {}, () => true));\n` });
  assert.equal(gruen.status, 0, gruen.ausgabe);
  assert.ok(!gruen.ausgabe.includes(ABSCHNITT), gruen.ausgabe);
  const rot = await testlauf(t, {
    "rot.test.js": `${LADEN}test("rot mit offener Wartestelle", (t) => {
  warteBis(t, {}, () => 0).catch(() => {});
  throw new Error("anderer Grund");
});
`,
  });
  assert.notEqual(rot.status, 0, rot.ausgabe);
  assert.match(rot.ausgabe, /anderer Grund/);
  assert.ok(!rot.ausgabe.includes(ABSCHNITT), rot.ausgabe);
});

test("Scheitern zwei Tests einer Datei nacheinander an ihrer Zeitgrenze, nennt jede Meldung nur die eigene Wartestelle, und der Test danach läuft normal", TESTFRIST, async (t) => {
  const { ausgabe } = await testlauf(t, {
    "nacheinander.test.js": `${LADEN}test("erster hängt", { timeout: 1000 }, async (t) => {
  warteBis({ signal: new AbortController().signal }, {}, () => null).catch(() => {});
  await warteBis(t, {}, () => false);
});
test("zweiter hängt", { timeout: 1000 }, (t) => warteBis(t, {}, () => 0));
test("dritter wartet kurz", (t) => warteBis(t, {}, () => true));
`,
  });
  assert.match(ausgabe, /1 bestanden, 2 rot/, ausgabe);
  const [vorher, zweiter] = abschnitt(ausgabe).split("zweiter hängt");
  assert.match(vorher, /zuletzt gelesen: null/, ausgabe);
  assert.match(vorher, /zuletzt gelesen: false/, ausgabe);
  assert.doesNotMatch(vorher, /zuletzt gelesen: 0/, ausgabe);
  assert.match(zweiter, /zuletzt gelesen: 0/, ausgabe);
  assert.doesNotMatch(zweiter, /zuletzt gelesen: (null|false)/, ausgabe);
});

const STUMMER_SERVER = `import { createServer } from "node:http";
import { after, before, test } from "node:test";
import anfrageMitFrist from ${JSON.stringify(ANFRAGE_MIT_FRIST)};
import { abrufMitFrist } from ${JSON.stringify(ANTWORTFRIST)};
let basis;
const server = createServer((req, res) => { if (req.url === "/halb") res.write("Anfang"); });
before(() => new Promise((fertig) => server.listen(0, "127.0.0.1", () => { basis = "http://127.0.0.1:" + server.address().port; fertig(); })));
after(() => new Promise((fertig) => server.close(fertig)));
`;

test("Antwortet der Server einem Test nie, nennt die Ausgabe an der Zeitgrenze Methode, Pfad und Aufrufort der Anfrage, und die Datei endet", TESTFRIST, async (t) => {
  const { status, ausgabe } = await testlauf(t, {
    "stumm.test.js": `${STUMMER_SERVER}test("wartet per fetch", { timeout: 1000 }, () => abrufMitFrist(basis + "/still?schluessel=geheim", { method: "post" }));
test("wartet per http", { timeout: 1000 }, () => new Promise((fertig, gescheitert) => {
  anfrageMitFrist(basis + "/leise", fertig).on("error", gescheitert).end();
}));
test("wartet auf den Rest", { timeout: 1000 }, async () => { await (await abrufMitFrist(basis + "/halb")).text(); });
`,
  });
  assert.notEqual(status, 0, ausgabe);
  const [perFetch, rest = ""] = abschnitt(ausgabe).split("wartet per http");
  const [perHttp, halb = ""] = rest.split("wartet auf den Rest");
  assert.match(perFetch, /POST \/still \(.*stumm\.test\.js:9\)/, `Die Anfrage per fetch ist genannt:\n${ausgabe}`);
  assert.doesNotMatch(ausgabe, /geheim/, `Die Abfrage der Adresse kann Zugangsdaten tragen und fehlt:\n${ausgabe}`);
  assert.match(perHttp, /GET \/leise \(.*stumm\.test\.js:11\)/, `Die Anfrage per http.request ist genannt:\n${ausgabe}`);
  assert.doesNotMatch(perHttp, /\/still/, `Eine abgebrochene Anfrage des vorigen Tests ist nicht mehr genannt:\n${ausgabe}`);
  assert.match(halb, /GET \/halb \(.*stumm\.test\.js:13\)/, `Auch eine angefangene Antwort, die nie endet, ist genannt:\n${ausgabe}`);
});

test("Reißt einer von zwei gleichzeitigen Tests seine Zeitgrenze, wartet der andere ungestört weiter und wird grün", TESTFRIST, async (t) => {
  const { ausgabe } = await testlauf(t, {
    "gleichzeitig.test.js": `${LADEN}import { describe } from "node:test";
import { EventEmitter } from "node:events";
const quelle = new EventEmitter();
let nachbarGescheitert = false;
describe("nebeneinander", { concurrency: 2 }, () => {
  test("hängt", { timeout: 1000 }, async (t) => {
    t.signal.addEventListener("abort", () => setTimeout(() => { nachbarGescheitert = true; quelle.emit("aenderung"); }, 500));
    await warteBis(t, {}, () => 0);
  });
  test("gesunder Nachbar", { timeout: 60000 }, (t) => warteBis(t, { quellen: [quelle] }, () => nachbarGescheitert));
});
`,
  });
  assert.match(ausgabe, /1 bestanden, 1 rot/, ausgabe);
  assert.match(abschnitt(ausgabe), /zuletzt gelesen: 0/, ausgabe);
  assert.doesNotMatch(abschnitt(ausgabe), /zuletzt gelesen: false/, `Die Wartestelle des Nachbarn gehört nicht in die Meldung:\n${ausgabe}`);
});

test("Scheitert der Start im Abrechnungs-Gerüst, ist die Datei rot und nennt den Grund, auch wenn sie das Ergebnis des Starts nie abfragt", TESTFRIST, async (t) => {
  const { status, ausgabe } = await testlauf(t, {
    "ohne-abfrage.test.js": `import { Server } from "node:http";
import { test } from "node:test";
import { starteHermesImTestprozess } from ${JSON.stringify(ABRECHNUNGS_GERUEST)};
Server.prototype.listen = () => { throw new Error("Testabsturz beim Start"); };
await starteHermesImTestprozess({ alarmPostfach: "", ohneStartanruf: true });
test("fragt das Ergebnis nie ab", () => {});
`,
  }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
  assert.notEqual(status, 0, ausgabe);
  assert.match(ausgabe, /Testabsturz beim Start/, ausgabe);
});

const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

async function wartestandNennt(t, erwartet) {
  while (!t.signal.aborted && !erwartet.test(wartestand(t.signal))) await naechsteRunde();
  assert.match(wartestand(t.signal), erwartet);
}

async function endetErstAnDerZeitgrenze(t, warten, { genannt, meldung = /Zeitgrenze gerissen/ }) {
  const abgebrochen = assert.rejects(warten, meldung);
  await Promise.race([wartestandNennt(t, genannt), abgebrochen]);
  assert.match(wartestand(t.signal), genannt, "Das Warten endete schon vor der Zeitgrenze");
  brichOffeneStellenAb(new Error("Zeitgrenze gerissen"), t.signal);
  await abgebrochen;
}

test("Kommt eine erwartete Meldung an Better Stack nie, nennt die Zeitgrenze die erwartete und die erhaltene Anzahl", TESTFRIST, async (t) => {
  const attrappe = await starteBetterStackAttrappe();
  t.after(() => attrappe.close());
  await abrufMitFrist(attrappe.url, { method: "POST", body: JSON.stringify({ text: "x", incident: { id: "a", status: "open" } }) });
  await endetErstAnDerZeitgrenze(t, attrappe.aufMeldungen(2), {
    genannt: /2 Meldung\(en\) erwartet, 1 erhalten \(.*testlauf-nennt-wartestelle\.test\.js:\d+\)/,
  });
});

const UNERREICHBAR = "postgres://hermes@127.0.0.1:1/hermes";
const STARTWEGE = {
  startServer: (t, env) => startServer({ env: { DATABASE_URL: UNERREICHBAR, ...env } }),
  startServerExpectExit: (t, env) => startServerExpectExit({ env: { DATABASE_URL: UNERREICHBAR, ...env } }),
  prozessAnAdresse: (t, env) => prozessAnAdresse(t, UNERREICHBAR, env),
  vorgaengerStarten: (t, env) => vorgaengerStarten(t, { adresse: UNERREICHBAR, env, festgelegt: "HEAD" }),
  starteHermesAufTestdatenbank: (t, env) => starteHermesAufTestdatenbank({ env }),
};

for (const [name, starteHermes] of Object.entries(STARTWEGE)) {
  test(`${name}: wird Hermes nie bereit, nennt die Zeitgrenze den Serverstart und was Hermes zuletzt gemeldet hat, und der Prozess ist beendet`, TESTFRIST, async (t) => {
    const halt = await startAnhalten();
    t.after(() => halt.schliessen());
    const start = starteHermes(t, halt.umgebung);
    await Promise.race([halt.angehalten, start]);
    await wartestandNennt(t, new RegExp(HAENGT_ZEILE));
    await endetErstAnDerZeitgrenze(t, start, { genannt: /wartet auf: Serverstart/ });
    await halt.prozessBeendet();
  });
}

const DIESE_DATEI = String.raw`\(.*testlauf-nennt-wartestelle\.test\.js:\d+\)`;

async function hermesOhneAnnahme(t) {
  const server = createHttpServer((req, res) => {
    req.resume();
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return {
    localUrl: `http://127.0.0.1:${server.address().port}`,
    sql: async () => ({ rows: [{ status: "active", answered_at: null }] }),
    leseSpeicher: async () => ({ calls: [{ id: "call_still", status: "active", answeredAt: null }] }),
    warteBis: (kontext, bedingung) => warteBis(kontext, {}, bedingung),
  };
}

const BLEIBT_AUS = {
  "die Antwort eines Kindprozesses": {
    warten: (t) => {
      const kind = spawn(process.execPath, ["-e", "process.on('message', () => {})"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
      t.after(() => kind.kill("SIGTERM"));
      return frageKind(kind, { art: "leseSpeicher" });
    },
    genannt: `Antwort des Kindprozesses auf den Auftrag „leseSpeicher“ ${DIESE_DATEI}`,
  },
  "eine Mail zum Widerruf": {
    warten: (t) => {
      const srv = { warteBis: (kontext, bedingung, quellen) => warteBis(kontext, { quellen }, bedingung) };
      return warteAufMail({ srv, mail: { ereignisse: new EventEmitter() } }, t, { bedingung: () => 0, fehlt: "keine Meldung an uns über den Widerruf von erika@kunde.example" });
    },
    genannt: `keine Meldung an uns über den Widerruf von erika@kunde\\.example ${DIESE_DATEI}`,
    meldung: /keine Meldung an uns über den Widerruf von erika@kunde\.example/,
  },
  "die Annahme eines Anrufs": {
    warten: async (t) => angerufenerHebtAb(await hermesOhneAnnahme(t), "call_still"),
    genannt: "Annahme des Anrufs call_still",
    meldung: /Bedingung bis zur Zeitgrenze des Tests nicht erfuellt/,
  },
  "die Annahme eines Anrufs auf der Testdatenbank": {
    warten: async (t) => initInhaltAufTestdatenbank(await hermesOhneAnnahme(t), { callId: "call_still" }),
    genannt: "Annahme des Anrufs call_still",
    meldung: /Bedingung bis zur Zeitgrenze des Tests nicht erfuellt/,
  },
  "ein Schreibvorgang neben einem hängenden Anruf": {
    warten: () => ohneZuWarten(new Promise(() => {}), "Die Transkriptzeile wartet auf einen fremden Anruf"),
    genannt: `Die Transkriptzeile wartet auf einen fremden Anruf ${DIESE_DATEI}`,
    meldung: /Die Transkriptzeile wartet auf einen fremden Anruf/,
  },
};

for (const [name, { warten, genannt, meldung }] of Object.entries(BLEIBT_AUS)) {
  test(`Bleibt ${name} aus, endet das Warten erst an der Zeitgrenze des Tests, und die Meldung nennt es`, TESTFRIST, (t) =>
    endetErstAnDerZeitgrenze(t, warten(t), { genannt: new RegExp(`wartet auf: ${genannt}`), meldung }));
}

test("Endet eine Datenbanksitzung nie, nennt die Zeitgrenze die noch offene Sitzung", TESTFRIST, async (t) => {
  if (!process.env.HERMES_TEST_POSTGRES_URL) return t.skip("kein Postgres");
  const db = await echteDatenbank(t);
  const sitzungBleibt = async () => {
    await naechsteRunde();
    return { rows: [{ pid: 4711, beendet: false }] };
  };
  try {
    await endetErstAnDerZeitgrenze(t, sperreDatenbank(sitzungBleibt, db), {
      genannt: /wartet auf: Ende der Datenbanksitzungen, noch offen: .*4711/,
    });
  } finally {
    await gibDatenbankFrei(db);
  }
});

test("Stirbt Hermes nach dem Start von selbst, während ein Test wartet, nennt die Zeitgrenze sein Ende und seine letzten Zeilen", TESTFRIST, async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  t.after(() => srv.stop());
  const beendet = once(srv.child, "close");
  process.kill(srv.child.pid, "SIGTERM");
  await beendet;
  await wartestandNennt(t, new RegExp(`Hermes \\d+ ist von selbst beendet \\((?:Signal SIGTERM|code \\d+)\\), letzte Zeilen:\\n(?: {4}.*\\n)*? {4}.*laeuft auf http://localhost:${srv.port}\\b`));
});

const SKRIPTWEGE = {
  "Skript aus scripts/ gegen die Testdatenbank": {
    starten: async ({ haenger }) => skriptLaufGegenTestdatenbank(await neueTestdatenbank(), [haenger]),
    genannt: `Ende von Skript .*haenger\\.mjs, bisherige Ausgabe: ${DIESE_DATEI}\\n\\s+hallo-haenger`,
  },
  "Messwerkzeug iel-mess.mjs": {
    starten: ({ haenger }) => {
      const baum = bauMessBaum();
      copyFileSync(haenger, join(baum, "scripts", "iel-mess.mjs"));
      return spawnDry(baum, ["N-D"]);
    },
    genannt: `Ende von iel-mess\\.mjs N-D --dry-run, bisherige Ausgabe: ${DIESE_DATEI}\\n\\s+hallo-haenger`,
  },
  "Schritt eines Workflows, dessen Befehl hängt": {
    starten: ({ ordner, haenger }) =>
      bashSchritt({ name: "Prüfen", run: '"$NODE" "$HAENGER"; echo danach' }, { cwd: ordner, umgebung: { ...process.env, NODE: process.execPath, HAENGER: haenger } }),
    genannt: `Ende von Schritt „Prüfen“, bisherige Ausgabe: ${DIESE_DATEI}\\n\\s+hallo-haenger`,
  },
  "eigener Testlauf mit einer hängenden Datei": {
    starten: ({ ordner, haenger }) => {
      copyFileSync(haenger, join(ordner, "innen.test.js"));
      return testlaufMessen({ repo: ordner, basis: "HEAD", dateien: ["innen.test.js"], ablage: join(ordner, "ablage") });
    },
    genannt: `Ende von testbaenke-run\\.mjs regression innen\\.test\\.js, .* ${DIESE_DATEI}`,
  },
  "Skript, das noch nichts ausgegeben hat": {
    starten: ({ haenger }) => skriptLauf("stilles.mjs", [process.execPath, haenger], { env: { ...process.env, STILL: "1" } }),
    genannt: `Ende von stilles\\.mjs, bisher ohne Ausgabe ${DIESE_DATEI}`,
  },
};

const haengendesSkript = (port) => `import { connect } from "node:net";
if (!process.env.STILL) console.log("hallo-haenger");
connect(${port}, "127.0.0.1").on("error", () => process.exit(1));
`;

for (const [name, { starten, genannt }] of Object.entries(SKRIPTWEGE)) {
  test(`${name}: endet es nie, nennt die Zeitgrenze das Skript und was es bisher ausgegeben hat, und der Prozess ist beendet`, TESTFRIST, async (t) => {
    const ordner = neuerOrdner(t);
    const server = createServer().listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const [haenger] = schreibe(ordner, { "haenger.mjs": haengendesSkript(server.address().port) });
    const verbunden = once(server, "connection", { signal: t.signal });
    const lauf = starten({ ordner, haenger });
    const [leitung] = await Promise.race([verbunden, lauf]);
    const beendet = new Promise((fertig) => leitung.on("error", () => {}).once("close", fertig).resume());
    await endetErstAnDerZeitgrenze(t, lauf, { genannt: new RegExp(`wartet auf: ${genannt}`) });
    await beendet;
  });
}
