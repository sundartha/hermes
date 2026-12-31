import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { fristImKindUmgebung, lasseFristAblaufen } from "../gemeinsam/frist-im-kind.mjs";
import { runnerUmgebung, workflow } from "../helpers/workflow-ausdruck.js";

const TESTLAUF = resolve(import.meta.dirname, "../testbaenke-run.mjs");
const PG_HELFER = pathToFileURL(resolve(import.meta.dirname, "../pg-helpers.js")).href;
const INSTANZ_AUSGABE = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/instanz-ausgabe.js")).href;
const ANTWORTFRIST = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/antwortfrist.mjs")).href;
const ANFRAGE_MIT_FRIST = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/anfrage-mit-frist.mjs")).href;
const BETTER_STACK_ATTRAPPE = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/better-stack-attrappe.mjs")).href;
const HELFER = pathToFileURL(resolve(import.meta.dirname, "../helpers.js")).href;
const ZWEI_PROZESSE = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/zwei-prozesse-an-adresse.js")).href;
const VORGAENGER = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/vorgaenger.js")).href;
const START_ANHALTEN = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/start-anhalten.js")).href;
const ABRECHNUNGS_GERUEST = pathToFileURL(resolve(import.meta.dirname, "../abrechnung/server-mit-testdatenbank.js")).href;
const KIND_FRAGEN = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/kind-fragen.js")).href;
const HALTESTELLEN = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/speicher-mit-haltestellen.js")).href;
const VORSPANN_FAHRZEUG = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/vorspann-fahrzeug.js")).href;
const EL_BEIN_ATTRAPPE = pathToFileURL(resolve(import.meta.dirname, "../anrufe/el-bein-attrappe.js")).href;
const INIT_INHALT = pathToFileURL(resolve(import.meta.dirname, "../anrufe/init-inhalt-testdatenbank.js")).href;
const WIDERRUF_HILFEN = pathToFileURL(resolve(import.meta.dirname, "../abrechnung/widerruf-hilfen.js")).href;
const HERMES_MIT_POSTGRES = pathToFileURL(resolve(import.meta.dirname, "../anrufe/hermes-mit-postgres.js")).href;
const POSTGRES_DATENBANK = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/postgres-datenbank.js")).href;
const SKRIPT_LAUF = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/skript-lauf.js")).href;
const SKRIPT_LAUF_PG = pathToFileURL(resolve(import.meta.dirname, "../gemeinsam/skript-lauf-pg.js")).href;
const TESTDATENBANK_HELFER = pathToFileURL(resolve(import.meta.dirname, "../testdatenbank.js")).href;
const MESSBAUM = pathToFileURL(resolve(import.meta.dirname, "../_iel-messbaum.mjs")).href;
const WORKFLOW_AUSDRUCK = pathToFileURL(resolve(import.meta.dirname, "../helpers/workflow-ausdruck.js")).href;
const ABDECKUNG_IM_PLAN = pathToFileURL(resolve(import.meta.dirname, "../helpers/abdeckung-im-plan.mjs")).href;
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

test("Kommt eine erwartete Meldung an Better Stack nie, nennt die Ausgabe an der Zeitgrenze die erwartete und die erhaltene Anzahl", TESTFRIST, async (t) => {
  const { status, ausgabe } = await testlauf(t, {
    "meldung.test.js": `import { after, before, test } from "node:test";
import { starteBetterStackAttrappe } from ${JSON.stringify(BETTER_STACK_ATTRAPPE)};
let attrappe;
before(async () => { attrappe = await starteBetterStackAttrappe(); });
after(() => attrappe.close());
test("wartet auf die zweite Meldung", { timeout: 1000 }, async () => {
  await fetch(attrappe.url, { method: "POST", body: JSON.stringify({ text: "x", incident: { id: "a", status: "open" } }) });
  await attrappe.aufMeldungen(2);
});
`,
  });
  assert.notEqual(status, 0, ausgabe);
  assert.match(abschnitt(ausgabe), /2 Meldung\(en\) erwartet, 1 erhalten \(.*meldung\.test\.js:8\)/, ausgabe);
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

const STARTWEGE = {
  startServer: [HELFER, "startServer({ env: { DATABASE_URL: ADRESSE, ...env } })"],
  startServerExpectExit: [HELFER, "startServerExpectExit({ env: { DATABASE_URL: ADRESSE, ...env } })"],
  prozessAnAdresse: [ZWEI_PROZESSE, "prozessAnAdresse(t, ADRESSE, env)"],
  vorgaengerStarten: [VORGAENGER, 'vorgaengerStarten(t, { adresse: ADRESSE, env, festgelegt: "HEAD" })'],
  starteHermesAufTestdatenbank: [PG_HELFER, "starteHermesAufTestdatenbank({ env })"],
};

for (const [name, [modul, aufruf]] of Object.entries(STARTWEGE)) {
  test(`${name}: wird Hermes nie bereit, nennt die Ausgabe an der Zeitgrenze den Serverstart und was Hermes zuletzt gemeldet hat, und der Prozess ist beendet`, TESTFRIST, async (t) => {
    const { status, ausgabe } = await testlauf(t, {
      "start.test.js": `import { after, before, test } from "node:test";
import { ${name} } from ${JSON.stringify(modul)};
import { startAnhalten } from ${JSON.stringify(START_ANHALTEN)};
const ADRESSE = "postgres://hermes@127.0.0.1:1/hermes";
const aufraeumen = [];
const t = { after: (haken) => aufraeumen.push(haken) };
let halt;
let start;
before(async () => {
  halt = await startAnhalten();
  const env = halt.umgebung;
  start = ${aufruf};
  start.catch(() => {});
  await halt.angehalten;
});
after(async () => { for (const haken of aufraeumen) await haken(); halt.schliessen(); });
test("wartet auf den Start", { timeout: 1000 }, () => start);
test("Hermes ist beendet", { timeout: 20000 }, () => halt.prozessBeendet());
`,
    }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
    assert.notEqual(status, 0, ausgabe);
    assert.match(ausgabe, /1 bestanden, 1 rot/, `Nur der wartende Test ist rot, Hermes ist danach beendet:\n${ausgabe}`);
    assert.match(abschnitt(ausgabe), /wartet auf: Serverstart/, ausgabe);
    assert.match(abschnitt(ausgabe), /Hermes haelt beim Start an/, ausgabe);
  });
}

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

test("Ist Hermes im Abrechnungs-Gerüst erst bereit, nachdem jede eigene Frist abgelaufen wäre, startet der Test normal", TESTFRIST, async (t) => {
  const { status, ausgabe } = await testlauf(t, {
    "spaet.test.js": `import assert from "node:assert/strict";
import { Server } from "node:http";
import { test } from "node:test";
import { starteHermesImTestprozess } from ${JSON.stringify(ABRECHNUNGS_GERUEST)};
const lauschen = Server.prototype.listen;
const abgelaufen = [];
AbortSignal.timeout = () => { const abbruch = new AbortController(); abgelaufen.push(abbruch); return abbruch.signal; };
Server.prototype.listen = function spaet(...argumente) {
  for (const abbruch of abgelaufen) abbruch.abort(new Error("eigene Frist abgelaufen"));
  setImmediate(() => lauschen.apply(this, argumente));
  return this;
};
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "", ohneStartanruf: true });
test("Hermes antwortet", async () => {
  assert.equal((await laufendesHermes().anfrage("/healthz")).status, 200);
});
`,
  }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
  assert.equal(status, 0, ausgabe);
});

const HERMES_OHNE_ANNAHME = `import { createServer } from "node:http";
const server = createServer((req, res) => { req.resume(); res.end("{}"); });
before(() => new Promise((fertig) => server.listen(0, "127.0.0.1", fertig)));
after(() => new Promise((fertig) => { server.close(fertig); server.closeAllConnections(); }));
const srv = {
  get localUrl() { return "http://127.0.0.1:" + server.address().port; },
  sql: async () => ({ rows: [{ status: "active", answered_at: null }] }),
  leseSpeicher: async () => ({ calls: [{ id: "call_still", status: "active", answeredAt: null }] }),
  warteBis: (t, bedingung) => warteBis(t, {}, bedingung),
};
`;

const BLEIBT_AUS = {
  "die Antwort eines Kindprozesses": {
    vorspann: `import { spawn } from "node:child_process";
import { frageKind } from ${JSON.stringify(KIND_FRAGEN)};
const kind = spawn(process.execPath, ["-e", "process.on('message', () => {})"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
after(() => kind.kill("SIGTERM"));
`,
    warten: 'frageKind(kind, { art: "leseSpeicher" })',
    genannt: /wartet auf: Antwort des Kindprozesses auf den Auftrag „leseSpeicher“ \(.*bleibt-aus\.test\.js:\d+\)/,
  },
  "eine Mail zum Widerruf": {
    vorspann: `import { EventEmitter } from "node:events";
import { warteAufMail } from ${JSON.stringify(WIDERRUF_HILFEN)};
const srv = { warteBis: (t, bedingung, quellen) => warteBis(t, { quellen }, bedingung) };
const mail = { ereignisse: new EventEmitter() };
`,
    warten: 'warteAufMail({ srv, mail }, t, { bedingung: () => 0, fehlt: "keine Meldung an uns über den Widerruf von erika@kunde.example" })',
    genannt: /wartet auf: keine Meldung an uns über den Widerruf von erika@kunde\.example \(.*bleibt-aus\.test\.js:\d+\)/,
  },
  "die Annahme eines Anrufs": {
    vorspann: `import ${JSON.stringify(EL_BEIN_ATTRAPPE)};
import ${JSON.stringify(ANTWORTFRIST)};
import { angerufenerHebtAb } from ${JSON.stringify(VORSPANN_FAHRZEUG)};
${HERMES_OHNE_ANNAHME}`,
    warten: 'angerufenerHebtAb(srv, "call_still")',
    genannt: /wartet auf: Annahme des Anrufs call_still/,
  },
  "die Annahme eines Anrufs auf der Testdatenbank": {
    vorspann: `import { initInhaltAufTestdatenbank } from ${JSON.stringify(INIT_INHALT)};\n${HERMES_OHNE_ANNAHME}`,
    warten: 'initInhaltAufTestdatenbank(srv, { callId: "call_still" })',
    genannt: /wartet auf: Annahme des Anrufs call_still/,
  },
  "ein Schreibvorgang neben einem hängenden Anruf": {
    vorspann: `import { ohneZuWarten } from ${JSON.stringify(HALTESTELLEN)};\n`,
    warten: 'ohneZuWarten(new Promise(() => {}), "Die Transkriptzeile wartet auf einen fremden Anruf")',
    genannt: /wartet auf: Die Transkriptzeile wartet auf einen fremden Anruf \(.*bleibt-aus\.test\.js:\d+\)/,
  },
};

for (const [name, { vorspann, warten, genannt }] of Object.entries(BLEIBT_AUS)) {
  test(`Bleibt ${name} aus, endet das Warten erst an der Zeitgrenze des Tests, und die Ausgabe nennt es`, TESTFRIST, async (t) => {
    const { status, ausgabe } = await testlauf(t, {
      "bleibt-aus.test.js": `${LADEN}${vorspann}test("wartet vergeblich", { timeout: 1000 }, (t) => ${warten});\n`,
    }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
    assert.notEqual(status, 0, ausgabe);
    assert.match(ausgabe, /0 bestanden, 1 rot/, ausgabe);
    assert.match(abschnitt(ausgabe), genannt, ausgabe);
  });
}

test("Endet eine Datenbanksitzung nie, nennt die Ausgabe an der Zeitgrenze die noch offene Sitzung", TESTFRIST, async (t) => {
  if (!process.env.HERMES_TEST_POSTGRES_URL) return t.skip("kein Postgres");
  const { status, ausgabe } = await testlauf(t, {
    "sitzung.test.js": `${LADEN}import { gibDatenbankFrei, sperreDatenbank } from ${JSON.stringify(HERMES_MIT_POSTGRES)};
import { echteDatenbank } from ${JSON.stringify(POSTGRES_DATENBANK)};
const aufraeumen = [];
let db;
before(async () => { db = await echteDatenbank({ after: (haken) => aufraeumen.push(haken) }); });
after(async () => { for (const haken of aufraeumen) await haken(); });
test("sperrt vergeblich", { timeout: 3000 }, async () => {
  const sql = () => new Promise((fertig) => setTimeout(fertig, 50, { rows: [{ pid: 4711, beendet: false }] }));
  try { await sperreDatenbank(sql, db); } finally { await gibDatenbankFrei(db); }
});
`,
  }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
  assert.notEqual(status, 0, ausgabe);
  assert.match(ausgabe, /0 bestanden, 1 rot/, ausgabe);
  assert.match(abschnitt(ausgabe), /wartet auf: Ende der Datenbanksitzungen, noch offen: .*4711/, ausgabe);
});

test("Stirbt Hermes nach dem Start von selbst, während ein Test wartet, nennt die Ausgabe an der Zeitgrenze sein Ende und seine letzten Zeilen", TESTFRIST, async (t) => {
  const { status, ausgabe } = await testlauf(t, {
    "gestorben.test.js": `${LADEN}import { once } from "node:events";
import { starteHermesAufTestdatenbank } from ${JSON.stringify(PG_HELFER)};
let srv;
before(async () => { srv = await starteHermesAufTestdatenbank(); });
after(() => srv.stop());
test("wartet auf einen toten Hermes", { timeout: 5000 }, async (t) => {
  const beendet = once(srv.child, "exit");
  process.kill(srv.child.pid, "SIGKILL");
  await beendet;
  await warteBis(t, {}, () => 0);
});
`,
  }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
  assert.notEqual(status, 0, ausgabe);
  assert.match(abschnitt(ausgabe), /Hermes 1 ist von selbst beendet \(Signal SIGKILL\)/, ausgabe);
  assert.match(abschnitt(ausgabe), /laeuft auf http:\/\/localhost:\d+/, ausgabe);
});

const SKRIPTWEGE = {
  "Skript aus scripts/ gegen die Testdatenbank": {
    vorspann: `import { skriptLaufGegenTestdatenbank } from ${JSON.stringify(SKRIPT_LAUF_PG)};
import { neueTestdatenbank } from ${JSON.stringify(TESTDATENBANK_HELFER)};
`,
    starten: "skriptLaufGegenTestdatenbank(await neueTestdatenbank(), [haenger])",
    genannt: /wartet auf: Ende von Skript .*haenger\.mjs, bisherige Ausgabe: \(.*skript\.test\.js:\d+\)\n\s+hallo-haenger/,
  },
  "Messwerkzeug iel-mess.mjs": {
    vorspann: `import { copyFileSync } from "node:fs";
import { bauMessBaum, spawnDry } from ${JSON.stringify(MESSBAUM)};
const baum = bauMessBaum();
copyFileSync(haenger, join(baum, "scripts", "iel-mess.mjs"));
`,
    starten: 'spawnDry(baum, ["N-D"])',
    genannt: /wartet auf: Ende von iel-mess\.mjs N-D --dry-run, bisherige Ausgabe: \(.*skript\.test\.js:\d+\)\n\s+hallo-haenger/,
  },
  "Schritt eines Workflows, dessen Befehl hängt": {
    vorspann: `import { bashSchritt } from ${JSON.stringify(WORKFLOW_AUSDRUCK)};\n`,
    starten: 'bashSchritt({ name: "Prüfen", run: \'"$NODE" "$HAENGER"; echo danach\' }, { cwd: ordner, umgebung: { ...process.env, NODE: process.execPath, HAENGER: haenger } })',
    genannt: /wartet auf: Ende von Schritt „Prüfen“, bisherige Ausgabe: \(.*skript\.test\.js:\d+\)\n\s+hallo-haenger/,
  },
  "eigener Testlauf mit einer hängenden Datei": {
    vorspann: `import { copyFileSync } from "node:fs";
import { testlaufMessen } from ${JSON.stringify(ABDECKUNG_IM_PLAN)};
copyFileSync(haenger, join(ordner, "innen.test.js"));
`,
    starten: 'testlaufMessen({ repo: ordner, basis: "HEAD", dateien: ["innen.test.js"], ablage: join(ordner, "ablage") })',
    genannt: /wartet auf: Ende von testbaenke-run\.mjs regression innen\.test\.js, .* \(.*skript\.test\.js:\d+\)/,
  },
  "Skript, das noch nichts ausgegeben hat": {
    vorspann: `import { skriptLauf } from ${JSON.stringify(SKRIPT_LAUF)};\n`,
    starten: 'skriptLauf("stilles.mjs", [process.execPath, haenger], { env: { ...process.env, STILL: "1" } })',
    genannt: /wartet auf: Ende von stilles\.mjs, bisher ohne Ausgabe \(.*skript\.test\.js:\d+\)/,
  },
};

const haengendesSkript = (port) => `import { connect } from "node:net";
if (!process.env.STILL) console.log("hallo-haenger");
connect(${port}, "127.0.0.1").on("error", () => process.exit(1));
`;

for (const [name, { vorspann, starten, genannt }] of Object.entries(SKRIPTWEGE)) {
  test(`${name}: endet es nie, nennt die Ausgabe an der Zeitgrenze das Skript und was es bisher ausgegeben hat, und der Prozess ist beendet`, TESTFRIST, async (t) => {
    const { status, ausgabe } = await testlauf(t, {
      "skript.test.js": `import { after, before, test } from "node:test";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
const server = createServer().listen(0, "127.0.0.1");
await once(server, "listening");
const ordner = mkdtempSync(join(tmpdir(), "haenger-"));
const haenger = join(ordner, "haenger.mjs");
writeFileSync(haenger, (${haengendesSkript.toString()})(server.address().port));
after(() => { server.close(); rmSync(ordner, { recursive: true, force: true }); });
${vorspann}let lauf;
let beendet;
before(async () => {
  const gestartet = once(server, "connection");
  lauf = (async () => { await ${starten}; })();
  lauf.catch(() => {});
  const [leitung] = await gestartet;
  beendet = new Promise((fertig) => leitung.on("error", () => {}).once("close", fertig).resume());
});
test("wartet auf das Skript", { timeout: 1000 }, () => lauf);
test("das Skript ist beendet", { timeout: 20000 }, () => beendet);
`,
    }, LAUFGRENZE_FALLS_HERMES_WEITERLAEUFT);
    assert.notEqual(status, 0, ausgabe);
    assert.match(ausgabe, /1 bestanden, 1 rot/, `Nur der wartende Test ist rot, das Skript ist danach beendet:\n${ausgabe}`);
    assert.match(abschnitt(ausgabe), genannt, ausgabe);
    assert.doesNotMatch(ausgabe, /Prozess nach dem Testlauf übrig/, ausgabe);
  });
}
