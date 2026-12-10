import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { BASE_ENV, ROOT, startServer } from "../helpers.js";
import { withoutGitVariables } from "./umgebung.mjs";
import { echteDatenbank } from "./echtes-postgres.js";
import {
  abhaengigkeitenBereitstellen,
  neuStarten,
  neuUndVorgaenger,
  npmInstallieren,
  VORGAENGER_VARIABLE,
  vorgaengerCommit,
  vorgaengerStarten,
  WURZEL_PRAEFIX,
} from "./vorgaenger.js";
import { anfrage, gemeinsameUmgebung } from "./zwei-prozesse.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";

const HTTP_OK = 200;
const COMMITS_MIT_ELTERNTEIL = 3;
const COMMITS_FREMDES_REPO = 1;
const ZEITGRENZE_MS = 180_000;
const MESSUMGEBUNG = ["NODE_V8_COVERAGE", "TESTABDECKUNG_DATEI", "TESTABDECKUNG_ARBEIT", "TESTABDECKUNG_TESTDATEI"];
const MESS_VORLADER = /(^|\s)--import=\S*tools\/abdeckung-vorladen\.mjs(?=\s|$)/g;

function ohneMessvorlader(optionen = "") {
  const rest = optionen.replace(MESS_VORLADER, " ");
  return rest.trim();
}

function ohneMessumgebung(umgebung) {
  const rest = { ...umgebung, ...Object.fromEntries(MESSUMGEBUNG.map((name) => [name, undefined])) };
  const optionen = ohneMessvorlader(umgebung.NODE_OPTIONS);
  if (optionen) rest.NODE_OPTIONS = optionen;
  else delete rest.NODE_OPTIONS;
  return rest;
}

async function ohneMessung(aktion) {
  const gemerkt = Object.fromEntries([...MESSUMGEBUNG, "NODE_OPTIONS"].map((name) => [name, process.env[name]]));
  for (const name of Object.keys(gemerkt)) delete process.env[name];
  const optionen = ohneMessvorlader(gemerkt.NODE_OPTIONS);
  if (optionen) process.env.NODE_OPTIONS = optionen;
  try {
    return await aktion();
  } finally {
    for (const [name, wert] of Object.entries(gemerkt)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
  }
}

function git(...argumente) {
  return execFileSync("git", argumente, {
    cwd: ROOT,
    encoding: "utf8",
    env: withoutGitVariables(ohneMessumgebung(process.env)),
  });
}

async function schemaAbbild(db) {
  const verbindung = await db.verbinden();
  const { rows } = await verbindung.query(
    "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, column_name",
  );
  return rows;
}

function liegtImRepo(verzeichnis) {
  const relativ = path.relative(ROOT, verzeichnis);
  return !relativ.startsWith("..") && !path.isAbsolute(relativ);
}

test(
  "Vorgänger: nach dem neuen Stand gestartet antworten beide auf /healthz, das Schema bleibt gleich",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    let neu = null;
    t.after(() => neu?.stop());
    const db = await echteDatenbank(t);
    if (!db) return;
    neu = await startServer({ env: gemeinsameUmgebung(db.adresse, {}) });
    const schemaVorher = await schemaAbbild(db);
    const vorgaenger = await ohneMessung(() => vorgaengerStarten(t, { adresse: db.adresse, env: {} }));
    for (const prozess of [neu, vorgaenger]) {
      const antwort = await anfrage(prozess, "/healthz");
      assert.equal(antwort.status, HTTP_OK);
      assert.equal((await antwort.json()).ok, true);
    }
    assert.equal(liegtImRepo(vorgaenger.wurzel), false);
    if (!process.env[VORGAENGER_VARIABLE]) {
      assert.notEqual(vorgaenger.commit, git("rev-parse", "HEAD").trim());
    }
    assert.deepEqual(await schemaAbbild(db), schemaVorher);
  },
);

test(
  "[NIE1] Der Vorgänger verändert weder Arbeitsbäume noch Arbeitsstand des Haupt-Repos",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const arbeitsbaeumeVorher = git("worktree", "list", "--porcelain");
    const stand = git("status", "--porcelain");
    const prozesse = await ohneMessung(() => neuUndVorgaenger(t));
    if (!prozesse) return;
    await prozesse.vorgaenger.stop();
    assert.equal(git("worktree", "list", "--porcelain"), arbeitsbaeumeVorher);
    assert.equal(git("status", "--porcelain"), stand);
  },
);

test(
  "[NIE2] Der Vorgänger ist ein anderer Commit als HEAD und liegt außerhalb des Repos",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const prozesse = await ohneMessung(() => neuUndVorgaenger(t));
    if (!prozesse) return;
    const { vorgaenger } = prozesse;
    assert.equal(liegtImRepo(vorgaenger.wurzel), false);
    if (!process.env[VORGAENGER_VARIABLE]) {
      assert.notEqual(vorgaenger.commit, git("rev-parse", "HEAD").trim());
    }
  },
);

test(
  "[NIE3] Die Umgebung des Vorgängers enthält nur Bekanntes, nichts vom Mutanten- und Abdeckungslauf, und hat ein eigenes DATA_DIR",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const prozesse = await ohneMessung(() => neuUndVorgaenger(t));
    if (!prozesse) return;
    const { db, neu, vorgaenger } = prozesse;
    const erlaubt = new Set([
      "PATH",
      "DATA_DIR",
      ...Object.keys(BASE_ENV),
      ...Object.keys(gemeinsameUmgebung(db.adresse, {})),
    ]);
    for (const schluessel of Object.keys(vorgaenger.umgebung)) {
      assert.equal(erlaubt.has(schluessel), true, schluessel);
    }
    assert.notEqual(vorgaenger.umgebung.DATA_DIR, neu.dataDir);
    assert.ok(vorgaenger.umgebung.DATA_DIR);
  },
);

test(
  "[NIE4] Beide Prozesse führen dieselbe Test-Datenbank hermes_test_<hex>",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const prozesse = await ohneMessung(() => neuUndVorgaenger(t));
    if (!prozesse) return;
    const { db, vorgaenger } = prozesse;
    assert.match(new URL(db.adresse).pathname, /^\/hermes_test_[0-9a-f]+$/);
    assert.equal(vorgaenger.umgebung.DATABASE_URL, db.adresse);
  },
);

const TENANT_MIT_NUMMER = "tenant-vorgaenger-attrappe";
const VOM_START_GELESENE_SPALTE = {
  tabelle: "tenant",
  spalte: "stripe_current_period_end",
  umbenannt: "stripe_current_period_end_alt",
  meldung: /vorzeitig beendet[\s\S]*column "stripe_current_period_end" does not exist/,
};

async function vorgaengerStartetOhneSchemaAenderung(t, db) {
  const schemaVorher = await schemaAbbild(db);
  const vorgaenger = await ohneMessung(() => vorgaengerStarten(t, { adresse: db.adresse, env: {} }));
  assert.deepEqual(await schemaAbbild(db), schemaVorher);
  return vorgaenger;
}

async function zerstoerendeMigrationEinspielen(db) {
  const verbindung = await db.verbinden();
  await verbindung.query("INSERT INTO tenant (id) VALUES ($1)", [TENANT_MIT_NUMMER]);
  await verbindung.query("INSERT INTO number (id, tenant_id, e164) VALUES ($1, $2, $3)", [
    "nummer-vorgaenger-attrappe",
    TENANT_MIT_NUMMER,
    "+4915112345678",
  ]);
  const { tabelle, spalte, umbenannt } = VOM_START_GELESENE_SPALTE;
  await verbindung.query(`ALTER TABLE ${tabelle} RENAME COLUMN ${spalte} TO ${umbenannt}`);
}

test(
  "[NIE1] Nach einer zerstörenden Migration scheitert der Vorgänger an der umbenannten, beim Start gelesenen Spalte",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const neuer = await neuStarten(t);
    if (!neuer) return;
    await zerstoerendeMigrationEinspielen(neuer.db);
    await assert.rejects(
      vorgaengerStartetOhneSchemaAenderung(t, neuer.db),
      VOM_START_GELESENE_SPALTE.meldung,
    );
  },
);

test(
  "[NIE2] Dieselbe Schema-Prüfung ohne zerstörende Migration ist grün",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const neuer = await neuStarten(t);
    if (!neuer) return;
    const vorgaenger = await vorgaengerStartetOhneSchemaAenderung(t, neuer.db);
    assert.equal((await (await anfrage(vorgaenger, "/healthz")).json()).ok, true);
  },
);

const UNERREICHBARE_DATENBANK = pgSpeicherUmgebung("postgresql://127.0.0.1:1/nirgends");
const NICHT_VORHANDENER_HASH = "0123456789abcdef0123456789abcdef01234567";
const WARTEZEITEN_LISTE = "tools/basis/echte-wartezeiten.json";

function wurzelnMitPraefix() {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(WURZEL_PRAEFIX));
}

function neueWurzeln(vorher) {
  return wurzelnMitPraefix().filter((name) => !vorher.includes(name));
}

function istBeendet(kindprozess) {
  return kindprozess.exitCode !== null || kindprozess.signalCode !== null;
}

function gitIn(verzeichnis, ...argumente) {
  const kennung = ["-c", "user.name=Probe", "-c", "user.email=probe@example.invalid"];
  return execFileSync("git", [...kennung, "-c", "commit.gpgsign=false", ...argumente], {
    cwd: verzeichnis,
    encoding: "utf8",
    env: withoutGitVariables(ohneMessumgebung(process.env)),
  }).trim();
}

function wegwerfVerzeichnis(t, praefix) {
  const verzeichnis = fs.mkdtempSync(path.join(os.tmpdir(), praefix));
  t.after(() => fs.promises.rm(verzeichnis, { recursive: true, force: true }));
  return verzeichnis;
}

function wegwerfRepo(t, anzahlCommits) {
  const repo = wegwerfVerzeichnis(t, "hermes-probe-repo-");
  gitIn(repo, "init", "--quiet");
  for (let nummer = 1; nummer <= anzahlCommits; nummer += 1) {
    gitIn(repo, "commit", "--allow-empty", "--quiet", "-m", `Commit ${nummer}`);
  }
  return repo;
}

function abhaengigkeitsPaar(t, { lockQuelle, lockWurzel }) {
  const quelle = wegwerfVerzeichnis(t, "hermes-probe-quelle-");
  const wurzel = wegwerfVerzeichnis(t, "hermes-probe-wurzel-");
  fs.mkdirSync(path.join(quelle, "node_modules", "paket-a"), { recursive: true });
  fs.mkdirSync(path.join(quelle, "node_modules", ".cache"));
  fs.writeFileSync(path.join(quelle, "package-lock.json"), lockQuelle);
  fs.writeFileSync(path.join(wurzel, "package-lock.json"), lockWurzel);
  return { quelle, wurzel };
}

test(
  "[NIE1] Nach grünem Ende sind beide Prozesse gestoppt und das Wegwerfverzeichnis ist gelöscht",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const vorher = wurzelnMitPraefix();
    const neuer = await neuStarten(t);
    if (!neuer) return;
    const { db, neu } = neuer;
    const vorgaenger = await ohneMessung(() => vorgaengerStarten(t, { adresse: db.adresse }));
    assert.equal(fs.existsSync(vorgaenger.wurzel), true);
    await neu.stop();
    await vorgaenger.entfernen();
    assert.equal(istBeendet(neu.child), true);
    assert.equal(istBeendet(vorgaenger.child), true);
    assert.equal(fs.existsSync(vorgaenger.wurzel), false);
    assert.deepEqual(neueWurzeln(vorher), []);
  },
);

test(
  "[NIE1] Scheitert der Start des Vorgängers, bleibt kein Wegwerfverzeichnis liegen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const vorher = wurzelnMitPraefix();
    const fehler = await ohneMessung(() => vorgaengerStarten(t, { adresse: "", env: UNERREICHBARE_DATENBANK })).then(
      () => null,
      (grund) => grund,
    );
    assert.match(fehler?.message ?? "", /vorzeitig beendet/);
    assert.equal(typeof fehler.wurzel, "string");
    assert.equal(fs.existsSync(fehler.wurzel), false);
    assert.deepEqual(neueWurzeln(vorher), []);
  },
);

test(
  "[NIE1] Nach einem Testfehler beenden die gesammelten Aufräum-Hooks den Vorgänger und löschen das Wegwerfverzeichnis",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const hooks = [];
    const hooksAusfuehren = async () => {
      for (const hook of hooks.splice(0)) await hook();
    };
    t.after(hooksAusfuehren);
    const db = await echteDatenbank(t);
    if (!db) return;
    const vorgaenger = await ohneMessung(() => vorgaengerStarten(
      { after: (hook) => hooks.push(hook) },
      { adresse: db.adresse },
    ));
    assert.equal(fs.existsSync(vorgaenger.wurzel), true);
    await hooksAusfuehren();
    assert.equal(istBeendet(vorgaenger.child), true);
    assert.equal(fs.existsSync(vorgaenger.wurzel), false);
  },
);

test(
  "[NIE2] Eine Überschreibung auf einen nicht vorhandenen Hash bricht rot ab und nennt die Variable",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await assert.rejects(
      ohneMessung(() => vorgaengerStarten(t, { adresse: "", festgelegt: NICHT_VORHANDENER_HASH })),
      new RegExp(VORGAENGER_VARIABLE),
    );
  },
);

test("[NIE2] Ohne Basis-Ref oder in einem flachen Repo ist der Vorgänger nicht bestimmbar und nennt die Variable", (t) => {
  const nennt = new RegExp(VORGAENGER_VARIABLE);
  const ohneBasis = wegwerfRepo(t, COMMITS_MIT_ELTERNTEIL);
  assert.throws(() => vorgaengerCommit({ repo: ohneBasis, festgelegt: "" }), nennt);
  const flach = wegwerfVerzeichnis(t, "hermes-probe-flach-");
  gitIn(flach, "clone", "--quiet", "--depth", "1", pathToFileURL(ohneBasis).href, ".");
  assert.equal(gitIn(flach, "rev-parse", "--is-shallow-repository"), "true");
  gitIn(flach, "update-ref", "refs/remotes/upstream/master", "HEAD");
  assert.throws(() => vorgaengerCommit({ repo: flach, festgelegt: "" }), nennt);
});

test("[NIE3] Bei gleichem package-lock.json zeigen die Einträge von node_modules als Symlinks auf das Haupt-Repo, ohne Installation", async (t) => {
  const { quelle, wurzel } = abhaengigkeitsPaar(t, {
    lockQuelle: "lock-gleich",
    lockWurzel: "lock-gleich",
  });
  const installationen = [];
  await abhaengigkeitenBereitstellen(wurzel, {
    quelle,
    installieren: (ziel) => installationen.push(ziel),
  });
  assert.deepEqual(installationen, []);
  assert.equal(fs.lstatSync(path.join(wurzel, "node_modules")).isSymbolicLink(), false);
  const eintrag = path.join(wurzel, "node_modules", "paket-a");
  assert.equal(fs.lstatSync(eintrag).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(eintrag), path.join(quelle, "node_modules", "paket-a"));
  assert.equal(fs.existsSync(path.join(wurzel, "node_modules", ".cache")), false);
});

test("[NIE3] Bei abweichendem package-lock.json wird im Wegwerfverzeichnis installiert, nie durch einen Symlink", async (t) => {
  const { quelle, wurzel } = abhaengigkeitsPaar(t, {
    lockQuelle: "lock-neu",
    lockWurzel: "lock-alt",
  });
  const installationen = [];
  const modulOrdnerVorhanden = [];
  await abhaengigkeitenBereitstellen(wurzel, {
    quelle,
    installieren: (ziel) => {
      installationen.push(ziel);
      modulOrdnerVorhanden.push(fs.existsSync(path.join(ziel, "node_modules")));
    },
  });
  assert.deepEqual(installationen, [wurzel]);
  assert.deepEqual(modulOrdnerVorhanden, [false]);
  assert.equal(fs.existsSync(path.join(wurzel, "node_modules")), false);
});

function npmUmgebung(t) {
  const cache = wegwerfVerzeichnis(t, "hermes-probe-npm-cache-");
  return ohneMessumgebung({
    ...process.env,
    npm_config_cache: cache,
    npm_config_registry: "http://127.0.0.1:1/",
    npm_config_fetch_retries: "0",
  });
}

const PROBE_PAKET = "nicht-da";
const PROBE_VERSION = "1.0.0";
const FALSCHE_PRUEFSUMME = `sha512-${"A".repeat(86)}==`;

function lockMitPaket(wurzel, { resolved, integrity }) {
  const paket = {
    name: "probe",
    version: "1.0.0",
    dependencies: { [PROBE_PAKET]: PROBE_VERSION },
  };
  fs.writeFileSync(path.join(wurzel, "package.json"), JSON.stringify(paket));
  const eintrag = { version: PROBE_VERSION, resolved, integrity };
  fs.writeFileSync(
    path.join(wurzel, "package-lock.json"),
    JSON.stringify({
      ...paket,
      lockfileVersion: 3,
      packages: { "": paket, [`node_modules/${PROBE_PAKET}`]: eintrag },
    }),
  );
}

async function paketAnbieten(t) {
  const quelle = wegwerfVerzeichnis(t, "hermes-probe-paket-");
  fs.writeFileSync(
    path.join(quelle, "package.json"),
    JSON.stringify({ name: PROBE_PAKET, version: PROBE_VERSION }),
  );
  const ablage = wegwerfVerzeichnis(t, "hermes-probe-tarball-");
  execFileSync("npm", ["pack", "--silent", "--pack-destination", ablage], { cwd: quelle });
  const tarball = fs.readFileSync(path.join(ablage, `${PROBE_PAKET}-${PROBE_VERSION}.tgz`));
  const server = http.createServer((_anfrage, antwort) => antwort.end(tarball));
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  t.after(() => server.close());
  const adresse = `http://127.0.0.1:${server.address().port}`;
  return {
    resolved: `${adresse}/${PROBE_PAKET}/-/${PROBE_PAKET}-${PROBE_VERSION}.tgz`,
    integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
  };
}

test("[NIE3] Der echte Installationsaufruf lädt bei leerem npm-Cache ein fehlendes Paket nach", async (t) => {
  const wurzel = wegwerfVerzeichnis(t, "hermes-probe-wurzel-");
  lockMitPaket(wurzel, await paketAnbieten(t));
  await npmInstallieren(wurzel, npmUmgebung(t));
  assert.equal(fs.existsSync(path.join(wurzel, "node_modules", PROBE_PAKET, "package.json")), true);
});

test("[NIE3] Scheitert der echte Installationsaufruf, nennt die Meldung die Ursache von npm", async (t) => {
  const wurzel = wegwerfVerzeichnis(t, "hermes-probe-wurzel-");
  lockMitPaket(wurzel, {
    resolved: `http://127.0.0.1:1/${PROBE_PAKET}/-/${PROBE_PAKET}-${PROBE_VERSION}.tgz`,
    integrity: FALSCHE_PRUEFSUMME,
  });
  await assert.rejects(
    npmInstallieren(wurzel, npmUmgebung(t)),
    /npm ci im Wegwerfverzeichnis gescheitert:[\s\S]*npm (error|ERR!)/,
  );
});

test("[NIE3] Scheitert die Installation, bricht die Bereitstellung rot ab und legt keine Symlinks an", async (t) => {
  const { quelle, wurzel } = abhaengigkeitsPaar(t, {
    lockQuelle: "lock-neu",
    lockWurzel: "lock-alt",
  });
  await assert.rejects(
    abhaengigkeitenBereitstellen(wurzel, {
      quelle,
      installieren: () => {
        throw new Error("npm ci offline gescheitert");
      },
    }),
    /npm ci offline gescheitert/,
  );
  assert.equal(fs.existsSync(path.join(wurzel, "node_modules")), false);
});

test("[NIE4] Auf master selbst ist der Vorgänger der erste Elternteil von HEAD, nie HEAD", (t) => {
  const repo = wegwerfRepo(t, COMMITS_MIT_ELTERNTEIL);
  const kopf = gitIn(repo, "rev-parse", "HEAD");
  const ersterElternteil = gitIn(repo, "rev-parse", "HEAD^1");
  const urahn = gitIn(repo, "rev-parse", "HEAD~2");
  gitIn(repo, "update-ref", "refs/remotes/upstream/master", kopf);
  assert.equal(vorgaengerCommit({ repo, festgelegt: "" }), ersterElternteil);
  assert.notEqual(vorgaengerCommit({ repo, festgelegt: "" }), kopf);
  gitIn(repo, "update-ref", "refs/remotes/upstream/master", urahn);
  assert.equal(vorgaengerCommit({ repo, festgelegt: "" }), urahn);
});

test("[NIE4] Ein geerbtes GIT_DIR lenkt die Bestimmung des Vorgängers nicht auf ein anderes Repo", (t) => {
  const repo = wegwerfRepo(t, COMMITS_MIT_ELTERNTEIL);
  const kopf = gitIn(repo, "rev-parse", "HEAD");
  const ersterElternteil = gitIn(repo, "rev-parse", "HEAD^1");
  gitIn(repo, "update-ref", "refs/remotes/upstream/master", kopf);
  const fremd = wegwerfRepo(t, COMMITS_FREMDES_REPO);
  const fremdeRefs = gitIn(fremd, "for-each-ref");
  const vorher = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(fremd, ".git");
  t.after(() => {
    if (vorher === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = vorher;
  });
  assert.equal(vorgaengerCommit({ repo, festgelegt: "" }), ersterElternteil);
  assert.equal(gitIn(fremd, "for-each-ref"), fremdeRefs);
});

test(
  "[ELTERNWAECHTER] Schließt der Testprozess die stdin-Leitung des Vorgängers, endet dieser von selbst",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const vorgaenger = await ohneMessung(() => vorgaengerStarten(t, { adresse: db.adresse }));
    const beendet = new Promise((fertig) => vorgaenger.child.once("exit", fertig));
    vorgaenger.child.stdin.end();
    await beendet;
    assert.equal(vorgaenger.child.signalCode, "SIGKILL");
  },
);

test(
  "[NIE5] Das Haupt-Repo ist nach Start und Aufräumen beider Prozesse unverändert",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const arbeitsbaeumeVorher = git("worktree", "list", "--porcelain");
    const stand = git("status", "--porcelain");
    const neuer = await neuStarten(t);
    if (!neuer) return;
    const { db, neu } = neuer;
    const vorgaenger = await ohneMessung(() => vorgaengerStarten(t, { adresse: db.adresse }));
    await neu.stop();
    await vorgaenger.entfernen();
    assert.equal(git("worktree", "list", "--porcelain"), arbeitsbaeumeVorher);
    assert.equal(git("status", "--porcelain"), stand);
  },
);

test(
  "[NIE6] Start und Aufräumen brauchen keine eigene feste Wartezeit, kein Eintrag der Liste echter Wartezeiten gehört zum Vorgänger-Gerüst",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const vorgaenger = await ohneMessung(() => vorgaengerStarten(t, { adresse: db.adresse }));
    assert.equal((await (await anfrage(vorgaenger, "/healthz")).json()).ok, true);
    await vorgaenger.entfernen();
    assert.equal(istBeendet(vorgaenger.child), true);
    const eintraege = JSON.parse(fs.readFileSync(path.join(ROOT, WARTEZEITEN_LISTE), "utf8"));
    assert.deepEqual(
      eintraege.filter((eintrag) => JSON.stringify(eintrag).includes("test/gemeinsam/vorgaenger")),
      [],
    );
  },
);
