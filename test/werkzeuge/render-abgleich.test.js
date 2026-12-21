import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { stringify } from "yaml";

import {
  RENDER_ABGLEICH_ADRESSE_MIT_ZUGANG,
  RENDER_ABGLEICH_GEHEIMER_WERT,
  RENDER_ABGLEICH_SCHLUESSEL,
} from "../gemeinsam/erfundene-geheimnisse.js";
import {
  AGENT,
  ARBEITER,
  GRUPPE,
  HERMES_REPO,
  SEITEN_KOPF_RAHMEN,
  SEITEN_KOPF_RICHTLINIE,
  SEITEN_ROUTE,
  SEITEN_WEITERLEITUNG,
  WEB,
  arbeiterAmRender,
  blaupause,
  cronJobAmRender,
  datenbankAmRender,
  datenbankInDatei,
  dienstAmRender,
  dockerUmgebung,
  lesekopieAmRender,
  privaterDienstAmRender,
  renderAttrappe,
  renderStand,
  statischeSeiteAmRender,
  speicherAmRender,
  statischeSeiteInDatei,
  webSeiteInDatei,
  webSeiteInStand,
} from "../helpers/render-attrappe.mjs";

const WERKZEUG = fileURLToPath(new URL("../../tools/render-abgleich.mjs", import.meta.url));
const GLEICH = 0;
const UNTERSCHIEDE = 1;
const UNVOLLSTAENDIG = 2;
const LAUF_FRIST_MS = 60_000;
const UEBERHOLT_ABSCHNITT = "bei Render überholt";
const WERT_NICHT_OEFFENTLICH = "Wert nicht öffentlich";
const DOPPELT = "doppelt bei Render";
const VARIABLEN_UEBER_ZWEI_SEITEN = 120;
const STELLE_AUF_ZWEITER_SEITE = 115;
const NAME_AUSSERHALB_DER_LISTE = "OIDC_ISSUER";
const WERT_AUS_BEISPIEL = "https://login.beispiel-abgleich.example";
const GEHEIM = { schluessel: RENDER_ABGLEICH_GEHEIMER_WERT, adresse: RENDER_ABGLEICH_ADRESSE_MIT_ZUGANG };

const aufraeumen = [];
after(() => {
  for (const schritt of aufraeumen) schritt();
});

function arbeitsordner(datei) {
  const ordner = mkdtempSync(join(tmpdir(), "abgleich-"));
  aufraeumen.push(() => rmSync(ordner, { recursive: true, force: true }));
  writeFileSync(join(ordner, "render.yaml"), stringify(datei));
  writeFileSync(join(ordner, ".env.example"), `${NAME_AUSSERHALB_DER_LISTE}=${WERT_AUS_BEISPIEL}\n`);
  return ordner;
}

function zerlegen(stdout, stderr) {
  const zeilen = stdout.split("\n");
  const grenze = zeilen.findIndex((zeile) => zeile.includes(UEBERHOLT_ABSCHNITT));
  const vorher = grenze === -1 ? zeilen : zeilen.slice(0, grenze);
  return {
    unterschiede: [...vorher, ...stderr.split("\n")],
    ueberholt: grenze === -1 ? [] : zeilen.slice(grenze),
  };
}

async function starten(ordner, umgebung) {
  const lauf = spawn(process.execPath, [WERKZEUG], { cwd: ordner, env: { PATH: process.env.PATH, ...umgebung }, timeout: LAUF_FRIST_MS });
  const stuecke = { stdout: [], stderr: [] };
  for (const strom of ["stdout", "stderr"]) lauf[strom].on("data", (stueck) => stuecke[strom].push(stueck));
  const exit = await new Promise((fertig) => lauf.on("close", fertig));
  const [stdout, stderr] = ["stdout", "stderr"].map((strom) => Buffer.concat(stuecke[strom]).toString());
  return { exit, text: `${stdout}\n${stderr}`, ...zerlegen(stdout, stderr) };
}

async function abgleich({ datei = blaupause(), stand = renderStand(GEHEIM), schluessel = RENDER_ABGLEICH_SCHLUESSEL, stoerung = null } = {}) {
  const render = await renderAttrappe(stand, { schluessel: RENDER_ABGLEICH_SCHLUESSEL, stoerung });
  aufraeumen.push(render.schliessen);
  const umgebung = { RENDER_API_URL: render.adresse };
  if (schluessel !== null) umgebung.RENDER_API_KEY = schluessel;
  const ergebnis = await starten(arbeitsordner(datei), umgebung);
  return { ...ergebnis, aufrufe: render.aufrufe };
}

function standMit(aendern) {
  const stand = renderStand(GEHEIM);
  aendern(stand);
  return stand;
}

function dateiMit(aendern) {
  const datei = blaupause();
  aendern(datei);
  return datei;
}

const agentAmRender = (stand) => stand.dienste.find((dienst) => dienst.name === AGENT);
const agentVariablen = (stand) => stand.variablen[agentAmRender(stand).id];
const agentInDatei = (datei) => datei.services.find((dienst) => dienst.name === AGENT);
const dateiVariablen = (...eintraege) => dateiMit((datei) => agentInDatei(datei).envVars.push(...eintraege));
const renderVariablen = (werte) => standMit((stand) => Object.assign(agentVariablen(stand), werte));

function nennt(zeilen, ziel, namen) {
  const alsWort = (name) => new RegExp(String.raw`(?<![\w])${name}(?![\w])`);
  return zeilen.some((zeile) => zeile.includes(ziel) && namen.some((name) => alsWort(name).test(zeile)));
}

function assertUnterschied(ergebnis, ziel, ...namen) {
  assert.ok(nennt(ergebnis.unterschiede, ziel, namen), `eine Zeile der Unterschiede nennt ${ziel} und ${namen.join(" oder ")}:\n${ergebnis.text}`);
}

function assertKeinUnterschied(ergebnis, ziel, name) {
  assert.ok(!nennt(ergebnis.unterschiede, ziel, [name]), `${name} bei ${ziel} gilt nicht als Unterschied:\n${ergebnis.text}`);
}

function assertVerborgen(ergebnis, ...werte) {
  for (const wert of [RENDER_ABGLEICH_SCHLUESSEL, RENDER_ABGLEICH_GEHEIMER_WERT, RENDER_ABGLEICH_ADRESSE_MIT_ZUGANG, ...werte]) {
    assert.ok(!ergebnis.text.includes(wert), `der Wert „${wert}“ fehlt in stdout und stderr`);
  }
}

function assertExit(ergebnis, erwartet, verhalten) {
  assert.equal(ergebnis.exit, erwartet, `${verhalten}:\n${ergebnis.text}`);
}

function assertNurGet(ergebnis) {
  const andere = ergebnis.aufrufe.filter(({ methode }) => methode !== "GET");
  assert.deepEqual(andere, [], "der Abgleich sendet an Render nur GET");
}

function assertKeinEinzelpfad(ergebnis) {
  const einzeln = ergebnis.aufrufe.filter(({ pfad }) => /^\/(postgres|key-value)\/./.test(pfad)).map(({ pfad }) => pfad);
  assert.deepEqual(einzeln, [], "der Abgleich liest nur Listen, keine Einzelpfade /postgres/{postgresId} oder /key-value/{keyValueId}");
}

test("S1: Datei und Render gleich: Exit 0, kein Unterschied, nur GET an Render", async () => {
  const ergebnis = await abgleich();
  assertExit(ergebnis, GLEICH, "gleicher Stand endet mit Exit 0");
  for (const ziel of [AGENT, ARBEITER]) assertKeinUnterschied(ergebnis, ziel, "plan");
  assertNurGet(ergebnis);
  assertVerborgen(ergebnis, "claude-haiku-4-5", "20017");
});

test("S2: Plan bei vodafone-agent weicht ab: Exit 1, Dienst und plan genannt, keiner der Pläne als Wert", async () => {
  const ergebnis = await abgleich({ stand: standMit((stand) => Object.assign(agentAmRender(stand).serviceDetails, { plan: "pro_max" })) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein abweichender Plan ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "plan");
  assertVerborgen(ergebnis, "pro_max", "starter");
});

test("S3: Name außerhalb der Liste auf sync: false mit Wert bei Render: kein Unterschied, Wert verborgen", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ ANTHROPIC_API_KEY: `${RENDER_ABGLEICH_GEHEIMER_WERT}-anders` }) });
  assertExit(ergebnis, GLEICH, "für einen Namen außerhalb der Liste zählt nur das Vorhandensein");
  assertKeinUnterschied(ergebnis, AGENT, "ANTHROPIC_API_KEY");
  assertVerborgen(ergebnis);
});

test("S3: Name außerhalb der Liste auf sync: false fehlt bei Render: Unterschied mit Namen", async () => {
  const ergebnis = await abgleich({ stand: standMit((stand) => Reflect.deleteProperty(agentVariablen(stand), "DATABASE_URL")) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Name, der bei Render fehlt, ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "DATABASE_URL");
  assertVerborgen(ergebnis);
});

test("S4: Name der Liste mit anderem Wert bei Render: Exit 1, nur der Name erscheint", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ CALL_SUMMARY_TIMEOUT_MS: "45023" }) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein anderer Wert eines öffentlichen Namens ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "CALL_SUMMARY_TIMEOUT_MS");
  assertVerborgen(ergebnis, "45023", "20017");
});

test("1c: Name der Liste steht in der Datei auf sync: false: nur Vorhandensein zählt", async () => {
  const datei = dateiMit((inhalt) => {
    const variablen = agentInDatei(inhalt).envVars;
    variablen[variablen.findIndex(({ key }) => key === "CLAUDE_MODEL")] = { key: "CLAUDE_MODEL", sync: false };
  });
  const ergebnis = await abgleich({ datei, stand: renderVariablen({ CLAUDE_MODEL: "claude-anders-abgleich" }) });
  assertExit(ergebnis, GLEICH, "ein öffentlicher Name auf sync: false wird nur auf Vorhandensein geprüft");
  assertVerborgen(ergebnis, "claude-anders-abgleich");
});

test("S5: Render hat eine Variable, die nicht in der Datei steht und nicht überholt ist: Exit 1, nur ihr Name", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ UNBEKANNT_NUR_RENDER: RENDER_ABGLEICH_GEHEIMER_WERT }) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Variable nur bei Render ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "UNBEKANNT_NUR_RENDER");
  assertVerborgen(ergebnis);
});

test("S6: Name außerhalb der Liste mit value in der Datei: Exit 1, Wert nicht öffentlich, gleich was Render hat", async () => {
  for (const stand of [renderStand(GEHEIM), renderVariablen({ [NAME_AUSSERHALB_DER_LISTE]: WERT_AUS_BEISPIEL })]) {
    const datei = dateiVariablen({ key: NAME_AUSSERHALB_DER_LISTE, value: WERT_AUS_BEISPIEL });
    const ergebnis = await abgleich({ datei, stand });
    assertExit(ergebnis, UNTERSCHIEDE, "ein Wert außerhalb der festen Liste ist ein Unterschied");
    assertUnterschied(ergebnis, AGENT, NAME_AUSSERHALB_DER_LISTE);
    assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes(NAME_AUSSERHALB_DER_LISTE) && zeile.includes(WERT_NICHT_OEFFENTLICH)), `die Zeile sagt „${WERT_NICHT_OEFFENTLICH}“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, WERT_AUS_BEISPIEL);
  }
});

test("S6: generateValue für einen Namen außerhalb der Liste ist Wert nicht öffentlich", async () => {
  const ergebnis = await abgleich({ datei: dateiVariablen({ key: "SESSION_SECRET", generateValue: true }), stand: renderVariablen({ SESSION_SECRET: RENDER_ABGLEICH_GEHEIMER_WERT }) });
  assertExit(ergebnis, UNTERSCHIEDE, "generateValue außerhalb der Liste ist ein Unterschied");
  assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes("SESSION_SECRET") && zeile.includes(WERT_NICHT_OEFFENTLICH)), `SESSION_SECRET steht als „${WERT_NICHT_OEFFENTLICH}“ da:\n${ergebnis.text}`);
  assertVerborgen(ergebnis);
});

test("S7: Hermes-Dienst nur bei Render wird mit Namen gemeldet, Abfrage ohne Vorschauen", async () => {
  const ergebnis = await abgleich({ stand: standMit((stand) => stand.dienste.push(dienstAmRender("hermes-neu-abgleich"))) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Hermes-Dienst, der in der Datei fehlt, ist ein Unterschied");
  assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes("hermes-neu-abgleich")), `hermes-neu-abgleich wird genannt:\n${ergebnis.text}`);
  const liste = ergebnis.aufrufe.filter(({ pfad }) => pfad === "/services");
  assert.ok(liste.length > 0 && liste.every(({ abfrage }) => abfrage.get("includePreviews") === "false"), "die Abfrage der Dienste trägt includePreviews=false");
});

test("S7: fremder Dienst erscheint nicht mit Namen, seine Variablen werden nie gelesen", async () => {
  const fremd = dienstAmRender("fremd-dienst-abgleich", { repo: "https://github.com/anderes/projekt" });
  const stand = standMit((inhalt) => {
    inhalt.dienste.push(fremd);
    Object.assign(inhalt.variablen, { [fremd.id]: { FREMD_GEHEIM: RENDER_ABGLEICH_GEHEIMER_WERT } });
  });
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, GLEICH, "ein fremder Dienst ist kein Unterschied");
  assert.ok(!ergebnis.text.includes("fremd-dienst-abgleich"), `der fremde Dienst erscheint nur als Anzahl:\n${ergebnis.text}`);
  assert.ok(!ergebnis.aufrufe.some(({ pfad }) => pfad.startsWith(`/services/${fremd.id}`)), "vom fremden Dienst wird nichts gelesen");
  assertVerborgen(ergebnis);
});

test("S8: zwei Hermes-Dienste mit gleichem Namen: Exit 2, doppelt bei Render", async () => {
  const stand = standMit((inhalt) => inhalt.dienste.push(dienstAmRender(AGENT, { id: "srv-zweiteragent" })));
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter Name bei Render ist nicht eindeutig");
  assert.ok(ergebnis.text.split("\n").some((zeile) => zeile.includes(AGENT) && zeile.includes(DOPPELT)), `${AGENT} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
  assertVerborgen(ergebnis);
});

function zusatzNamen() {
  return Array.from({ length: VARIABLEN_UEBER_ZWEI_SEITEN }, (_, stelle) => `ZUSATZ_VARIABLE_${String(stelle).padStart(3, "0")}`);
}

function vieleVariablen(render) {
  const namen = zusatzNamen();
  const datei = dateiVariablen(...namen.map((key) => ({ key, sync: false })));
  const stand = renderVariablen(Object.fromEntries(namen.map((name) => [name, RENDER_ABGLEICH_GEHEIMER_WERT])));
  render(agentVariablen(stand), namen);
  return { datei, stand };
}

test("S9: über 100 Variablen auf zwei Seiten, alle gleich: Exit 0", async () => {
  const ergebnis = await abgleich(vieleVariablen(() => {}));
  assertExit(ergebnis, GLEICH, "alle Seiten werden gelesen, ohne falschen Unterschied");
  assert.ok(ergebnis.aufrufe.some(({ abfrage }) => abfrage.has("cursor")), "die Variablen werden über cursor geblättert");
});

test("S9: Abweichung auf der zweiten Seite wird gefunden", async () => {
  const ergebnis = await abgleich(vieleVariablen((variablen, namen) => Reflect.deleteProperty(variablen, namen[STELLE_AUF_ZWEITER_SEITE])));
  assertExit(ergebnis, UNTERSCHIEDE, "eine fehlende Variable auf Seite 2 ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, zusatzNamen()[STELLE_AUF_ZWEITER_SEITE]);
  assertNurGet(ergebnis);
  assertVerborgen(ergebnis);
});

const STOERUNGEN = [
  ["401 bei falschem Schlüssel", { schluessel: `${RENDER_ABGLEICH_SCHLUESSEL}-falsch` }],
  ["ohne RENDER_API_KEY", { schluessel: null }],
  ["500 bei der Liste der Dienste", { stoerung: { trifft: (url) => url.pathname === "/services", status: 500, text: "{}" } }],
  ["500 bei den Variablen", { stoerung: { trifft: (url) => url.pathname.endsWith("/env-vars"), status: 500, text: "{}" } }],
  ["unlesbarer Inhalt bei den Variablen", { stoerung: { trifft: (url) => url.pathname.endsWith("/env-vars"), status: 200, text: "<html>kaputt" } }],
  ["unbekannter Aufbau der Dienstliste", { stoerung: { trifft: (url) => url.pathname === "/services", status: 200, text: JSON.stringify([{ id: "srv-ohnehuelle", name: AGENT }]) } }],
  ["Variable ohne Namen", { stoerung: { trifft: (url) => url.pathname.endsWith("/env-vars"), status: 200, text: JSON.stringify([{ envVar: { value: "x" }, cursor: "cur0" }]) } }],
  ["Plan fehlt in der Antwort", { stand: standMit((stand) => Reflect.deleteProperty(agentAmRender(stand).serviceDetails, "plan")) }],
  ["serviceDetails fehlt in der Antwort", { stand: standMit((stand) => Reflect.deleteProperty(agentAmRender(stand), "serviceDetails")) }],
];

for (const [fall, stoerend] of STOERUNGEN) {
  test(`S10: ${fall}: Exit 2, nie „kein Unterschied“`, async () => {
    const ergebnis = await abgleich(stoerend);
    assertExit(ergebnis, UNVOLLSTAENDIG, "ein nicht vollständig lesbarer Stand endet mit Exit 2");
    assertVerborgen(ergebnis);
  });
}

test("S11: MAX_BUDGET_EUR bei Render, sonst gleich: Exit 0, steht unter bei Render überholt", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ MAX_BUDGET_EUR: "50013" }) });
  assertExit(ergebnis, GLEICH, "eine überholte Variable bei Render ändert den Exit nicht");
  assertKeinUnterschied(ergebnis, AGENT, "MAX_BUDGET_EUR");
  assert.ok(nennt(ergebnis.ueberholt, AGENT, ["MAX_BUDGET_EUR"]), `Dienst und Name stehen unter „${UEBERHOLT_ABSCHNITT}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, "50013");
});

test("S11: überholte und unbekannte Variable bei Render: Exit 1, nur die unbekannte ist ein Unterschied", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ MAX_BUDGET_EUR: "50013", UNBEKANNT_NUR_RENDER: RENDER_ABGLEICH_GEHEIMER_WERT }) });
  assertExit(ergebnis, UNTERSCHIEDE, "die unbekannte Variable ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "UNBEKANNT_NUR_RENDER");
  assertKeinUnterschied(ergebnis, AGENT, "MAX_BUDGET_EUR");
  assert.ok(nennt(ergebnis.ueberholt, AGENT, ["MAX_BUDGET_EUR"]), `MAX_BUDGET_EUR steht unter „${UEBERHOLT_ABSCHNITT}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, "50013");
});

test("S12: überholte Variable in render.yaml ist ein Unterschied, gleich ob Render sie hat", async () => {
  for (const stand of [renderStand(GEHEIM), renderVariablen({ BUDGET_MONTH_ENABLED: "true" })]) {
    const ergebnis = await abgleich({ datei: dateiVariablen({ key: "BUDGET_MONTH_ENABLED", sync: false }), stand });
    assertExit(ergebnis, UNTERSCHIEDE, "eine überholte Variable in der Datei ist ein Unterschied");
    assertUnterschied(ergebnis, AGENT, "BUDGET_MONTH_ENABLED");
  }
});

test("S13: fehlende Felder und Render zeigt den Standard: kein Unterschied; autoDeploy false gegen off", async () => {
  const datei = dateiMit((inhalt) => {
    const arbeiter = inhalt.services.find((dienst) => dienst.name === ARBEITER);
    Reflect.deleteProperty(arbeiter, "autoDeployTrigger");
    Object.assign(arbeiter, { autoDeploy: false });
  });
  const ergebnis = await abgleich({ datei });
  assertExit(ergebnis, GLEICH, "Standardwerte bei Render und autoDeploy false gegen off sind gleich");
});

const details = (feld, wert) => (stand) => Object.assign(agentAmRender(stand).serviceDetails, { [feld]: wert });
const befehle = (feld, wert) => (stand) => Object.assign(agentAmRender(stand).serviceDetails.envSpecificDetails, { [feld]: wert });
const oben = (werte) => (stand) => Object.assign(agentAmRender(stand), werte);

const FELDER = [
  ["Region", details("region", "singapore"), ["region"], ["singapore", "frankfurt"]],
  ["Instanzzahl, Standard 1 fehlt in der Datei", details("numInstances", 3), ["numInstances"], []],
  ["Branch", oben({ branch: "nebenzweig-abgleich" }), ["branch"], ["nebenzweig-abgleich"]],
  ["Wurzelordner", oben({ rootDir: "unterordner-abgleich" }), ["rootDir"], ["unterordner-abgleich"]],
  ["Laufzeit", (stand) => Object.assign(agentAmRender(stand).serviceDetails, { runtime: "python", env: "python" }), ["runtime", "env"], ["python"]],
  ["Baubefehl", befehle("buildCommand", "npm run bauen-abgleich"), ["buildCommand"], ["bauen-abgleich"]],
  ["Startbefehl", befehle("startCommand", "node start-abgleich.js"), ["startCommand"], ["start-abgleich"]],
  ["preDeployCommand", befehle("preDeployCommand", "npm run vorab-abgleich"), ["preDeployCommand"], ["vorab-abgleich"]],
  ["Healthcheck-Pfad", details("healthCheckPath", "/gesund-abgleich"), ["healthCheckPath"], ["gesund-abgleich"]],
  ["Auto-Deploy", oben({ autoDeploy: "yes", autoDeployTrigger: "commit" }), ["autoDeploy", "autoDeployTrigger"], []],
  ["buildFilter", oben({ buildFilter: { paths: [], ignoredPaths: ["nur-abgleich/**"] } }), ["buildFilter"], ["nur-abgleich"]],
  ["maxShutdownDelaySeconds, Standard 30 fehlt in der Datei", details("maxShutdownDelaySeconds", 90), ["maxShutdownDelaySeconds"], []],
  ["onrender.com-Adresse, Standard fehlt in der Datei", details("renderSubdomainPolicy", "disabled"), ["renderSubdomainPolicy"], []],
  ["Vorschauen, Standard fehlt in der Datei", details("previews", { generation: "automatic" }), ["previews"], []],
  ["Platte", details("disk", { id: "dsk-abgleich", name: "platte-abgleich", mountPath: "/daten-abgleich", sizeGB: 10 }), ["disk"], ["platte-abgleich", "daten-abgleich"]],
  ["eigene Domains", (stand) => Object.assign(stand.domains, { [agentAmRender(stand).id]: ["andere-abgleich.example"] }), ["domains"], ["andere-abgleich.example"]],
  ["Umgebungsgruppe nicht verknüpft", (stand) => Object.assign(stand.gruppen[0], { serviceLinks: [] }), ["fromGroup", "envVarGroups", "envGroups", GRUPPE], []],
];

for (const [feld, aendern, namen, werte] of FELDER) {
  test(`1a: ${feld} weicht bei vodafone-agent ab: Exit 1, Feld genannt, kein Wert`, async () => {
    const ergebnis = await abgleich({ stand: standMit(aendern) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein abweichendes Feld (${feld}) ist ein Unterschied`);
    assertUnterschied(ergebnis, AGENT, ...namen);
    assertVerborgen(ergebnis, ...werte);
  });
}

test("1a: Art des Dienstes weicht ab: Exit 1, Feld type genannt", async () => {
  const stand = standMit((inhalt) => Object.assign(inhalt.dienste.find((dienst) => dienst.name === ARBEITER), privaterDienstAmRender()));
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, UNTERSCHIEDE, "eine andere Art des Dienstes ist ein Unterschied");
  assertUnterschied(ergebnis, ARBEITER, "type");
});

test("1d: Dienst aus der Datei fehlt bei Render: Unterschied mit Namen", async () => {
  const stand = standMit((inhalt) => inhalt.dienste.splice(inhalt.dienste.findIndex((dienst) => dienst.name === ARBEITER), 1));
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Dienst, der bei Render fehlt, ist ein Unterschied");
  assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes(ARBEITER)), `${ARBEITER} wird genannt:\n${ergebnis.text}`);
});

const PLATTE_STANDARD_GB = 10;
const PLATTE_ABWEICHEND_GB = 20;
const PLATTE_IN_DATEI = { name: "platte-abgleich", mountPath: "/daten-abgleich" };
const platteAmRender = (sizeGB) => details("disk", { id: "dsk-abgleich", ...PLATTE_IN_DATEI, sizeGB });
const ohneFeld = (feld) => (datei) => Reflect.deleteProperty(agentInDatei(datei), feld);
const nichts = () => {};

const STANDARD_FELDER = [
  ["repo", nichts, oben({ repo: HERMES_REPO }), null, ["repo"]],
  ["branch", nichts, oben({ branch: "master" }), oben({ branch: "nebenzweig-abgleich" }), ["branch"]],
  ["rootDir", nichts, oben({ rootDir: "" }), oben({ rootDir: "unterordner-abgleich" }), ["rootDir"]],
  ["plan", ohneFeld("plan"), details("plan", "starter"), details("plan", "standard"), ["plan"]],
  ["region", ohneFeld("region"), details("region", "oregon"), details("region", "frankfurt"), ["region"]],
  ["numInstances", nichts, details("numInstances", 1), details("numInstances", 3), ["numInstances"]],
  ["maxShutdownDelaySeconds", nichts, details("maxShutdownDelaySeconds", 30), details("maxShutdownDelaySeconds", 90), ["maxShutdownDelaySeconds"]],
  ["renderSubdomainPolicy", nichts, details("renderSubdomainPolicy", "enabled"), details("renderSubdomainPolicy", "disabled"), ["renderSubdomainPolicy"]],
  ["previews", nichts, details("previews", { generation: "off" }), details("previews", { generation: "automatic" }), ["previews"]],
  ["preDeployCommand", nichts, nichts, befehle("preDeployCommand", "npm run vorab-abgleich"), ["preDeployCommand"]],
  ["healthCheckPath", ohneFeld("healthCheckPath"), details("healthCheckPath", ""), details("healthCheckPath", "/gesund-abgleich"), ["healthCheckPath"]],
  ["autoDeploy", ohneFeld("autoDeploy"), oben({ autoDeploy: "yes", autoDeployTrigger: "commit" }), oben({ autoDeploy: "no", autoDeployTrigger: "off" }), ["autoDeploy", "autoDeployTrigger"]],
  ["buildFilter", ohneFeld("buildFilter"), oben({ buildFilter: { paths: [], ignoredPaths: [] } }), oben({ buildFilter: { paths: [], ignoredPaths: ["nur-abgleich/**"] } }), ["buildFilter"]],
  ["domains", ohneFeld("domains"), (stand) => Object.assign(stand.domains, { [agentAmRender(stand).id]: [] }), (stand) => Object.assign(stand.domains, { [agentAmRender(stand).id]: ["andere-abgleich.example"] }), ["domains"]],
  ["disk ohne sizeGB", (datei) => Object.assign(agentInDatei(datei), { disk: { ...PLATTE_IN_DATEI } }), platteAmRender(PLATTE_STANDARD_GB), platteAmRender(PLATTE_ABWEICHEND_GB), ["disk"]],
];

for (const [feld, dateiAendern, standard, abweichend, namen] of STANDARD_FELDER) {
  test(`S13: ${feld} fehlt in der Datei, Render zeigt den Standard: kein Unterschied`, async () => {
    const ergebnis = await abgleich({ datei: dateiMit(dateiAendern), stand: standMit(standard) });
    assertExit(ergebnis, GLEICH, `der Standard von ${feld} gilt als gleich, wenn die Datei das Feld weglässt`);
    for (const name of namen) assertKeinUnterschied(ergebnis, AGENT, name);
  });
  if (abweichend === null) continue;
  test(`S13: ${feld} fehlt in der Datei, Render zeigt etwas anderes als den Standard: Unterschied mit Feldnamen`, async () => {
    const ergebnis = await abgleich({ datei: dateiMit(dateiAendern), stand: standMit((stand) => {
      standard(stand);
      abweichend(stand);
    }) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein anderer Wert als der Standard von ${feld} ist ein Unterschied`);
    assertUnterschied(ergebnis, AGENT, ...namen);
  });
}

const CRON = "hermes-cron";
const cronInDatei = () => ({ type: "cron", name: CRON, runtime: "node", schedule: "0 3 * * *", buildCommand: "npm ci", startCommand: "node tools/nichts.mjs" });

for (const [fall, name, eintrag] of [
  ["statische Seite", WEB, () => statischeSeiteInDatei()],
  ["Cron-Job", CRON, cronInDatei],
]) {
  test(`${fall} ${name} steht in render.yaml und fehlt bei Render: Exit 1, „${name}: fehlt bei Render“`, async () => {
    const ergebnis = await abgleich({ datei: dateiMit((inhalt) => inhalt.services.push(eintrag())) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein Eintrag der Datei, den Render nicht hat, ist ein Unterschied (${fall})`);
    assert.ok(zeileMit(ergebnis, `${name}: fehlt bei Render`), `die Ausgabe nennt „${name}: fehlt bei Render“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis);
  });
}

test("S13: Datei ohne repo und branch, Render zeigt das Hermes-Repo auf master: Exit 0", async () => {
  const datei = blaupause();
  for (const dienst of datei.services) assert.ok(!("repo" in dienst) && !("branch" in dienst), `${dienst.name} lässt repo und branch weg wie render.yaml`);
  const ergebnis = await abgleich({ datei });
  assertExit(ergebnis, GLEICH, "fehlendes repo gilt als Hermes-Repo, fehlender branch als master");
});

const ohneOben = (feld) => (stand) => Reflect.deleteProperty(agentAmRender(stand), feld);
const ohneDetail = (feld) => (stand) => Reflect.deleteProperty(agentAmRender(stand).serviceDetails, feld);
const ohneBefehl = (feld) => (stand) => Reflect.deleteProperty(agentAmRender(stand).serviceDetails.envSpecificDetails, feld);

const PFLICHTFELDER = [
  ["autoDeploy", ohneOben("autoDeploy")],
  ["rootDir", ohneOben("rootDir")],
  ["plan", ohneDetail("plan")],
  ["region", ohneDetail("region")],
  ["numInstances", ohneDetail("numInstances")],
  ["runtime", ohneDetail("runtime")],
  ["envSpecificDetails", ohneDetail("envSpecificDetails")],
  ["buildCommand", ohneBefehl("buildCommand")],
  ["startCommand", ohneBefehl("startCommand")],
  ["healthCheckPath beim Web-Dienst", ohneDetail("healthCheckPath")],
];

for (const [feld, entfernen] of PFLICHTFELDER) {
  test(`S10: Pflichtfeld ${feld} fehlt in der Antwort von Render: Exit 2`, async () => {
    const ergebnis = await abgleich({ stand: standMit(entfernen) });
    assertExit(ergebnis, UNVOLLSTAENDIG, `ohne ${feld} ist der Stand bei Render nicht vollständig lesbar`);
    assertVerborgen(ergebnis);
  });
}

test("S10: Worker ohne healthCheckPath bei Render: Exit 0, der Pfad ist nur beim Web-Dienst Pflicht", async () => {
  const stand = renderStand(GEHEIM);
  const arbeiter = stand.dienste.find((dienst) => dienst.name === ARBEITER);
  assert.ok(!("healthCheckPath" in arbeiter.serviceDetails), "der Worker der Attrappe hat keinen healthCheckPath");
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, GLEICH, "ein Worker ohne healthCheckPath ist vollständig");
});

test("S10: rootDir ist bei Render ein leerer Text: gültig, Exit 0", async () => {
  const ergebnis = await abgleich({ stand: standMit(oben({ rootDir: "" })) });
  assertExit(ergebnis, GLEICH, "ein leerer rootDir ist ein gültiger Wert");
});

test("S10: Docker-Dienst ohne Bau- und Startbefehl bei Render: Exit 0", async () => {
  const datei = dateiMit((inhalt) => {
    const agent = agentInDatei(inhalt);
    for (const feld of ["buildCommand", "startCommand"]) Reflect.deleteProperty(agent, feld);
    Object.assign(agent, { runtime: "docker" });
  });
  const stand = standMit((inhalt) => {
    Object.assign(agentAmRender(inhalt).serviceDetails, { runtime: "docker", env: "docker", envSpecificDetails: dockerUmgebung() });
  });
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "bei runtime docker sind Bau- und Startbefehl keine Pflicht");
});

const SKALIERUNG_MIN = 2;
const SKALIERUNG_MAX = 5;
const SKALIERUNG_MAX_ANDERS = 8;
const ZIEL_CPU_PROZENT = 60;
const ZIEL_SPEICHER_PROZENT = 70;
const INSTANZEN_OHNE_BEDEUTUNG = 4;

const autoscalingAmRender = (max, enabled = true) => details("autoscaling", {
  enabled,
  min: SKALIERUNG_MIN,
  max,
  criteria: { cpu: { enabled: true, percentage: ZIEL_CPU_PROZENT }, memory: { enabled: false, percentage: ZIEL_SPEICHER_PROZENT } },
});
const scalingInDatei = (datei) => Object.assign(agentInDatei(datei), {
  scaling: { minInstances: SKALIERUNG_MIN, maxInstances: SKALIERUNG_MAX, targetCPUPercent: ZIEL_CPU_PROZENT },
});

test("Skalierung nur bei Render aktiv: Exit 1, Unterschied scaling", async () => {
  const ergebnis = await abgleich({ stand: standMit(autoscalingAmRender(SKALIERUNG_MAX)) });
  assertExit(ergebnis, UNTERSCHIEDE, "Autoscaling nur bei Render ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "scaling");
});

test("Skalierung nur in der Datei: Exit 1, Unterschied scaling", async () => {
  const ergebnis = await abgleich({ datei: dateiMit(scalingInDatei) });
  assertExit(ergebnis, UNTERSCHIEDE, "scaling nur in der Datei ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "scaling");
});

test("Skalierung auf beiden Seiten gleich: Exit 0, numInstances zählt dann nicht", async () => {
  const stand = standMit((inhalt) => {
    autoscalingAmRender(SKALIERUNG_MAX)(inhalt);
    details("numInstances", INSTANZEN_OHNE_BEDEUTUNG)(inhalt);
  });
  const ergebnis = await abgleich({ datei: dateiMit(scalingInDatei), stand });
  assertExit(ergebnis, GLEICH, "gleiche Skalierung ist kein Unterschied, auch wenn numInstances abweicht");
});

test("Skalierung auf beiden Seiten verschieden: Exit 1, Unterschied scaling", async () => {
  const ergebnis = await abgleich({ datei: dateiMit(scalingInDatei), stand: standMit(autoscalingAmRender(SKALIERUNG_MAX_ANDERS)) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein anderes Maximum ist ein Unterschied");
  assertUnterschied(ergebnis, AGENT, "scaling");
});

test("Skalierung bei Render mit enabled false gilt wie keine: Exit 0", async () => {
  const ergebnis = await abgleich({ stand: standMit(autoscalingAmRender(SKALIERUNG_MAX, false)) });
  assertExit(ergebnis, GLEICH, "Autoscaling mit enabled false gilt wie keines");
  assertKeinUnterschied(ergebnis, AGENT, "scaling");
});

test("S8: Web-Dienst und statische Seite gleichen Namens bei Render: Exit 2, doppelt bei Render", async () => {
  const dienst = statischeSeiteAmRender(AGENT);
  const stand = standMit((inhalt) => inhalt.dienste.push({ ...dienst, id: "srv-agentstatisch", name: AGENT, slug: AGENT }));
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "doppelte Namen zählen über alle Dienste aus dem Hermes-Repo");
  assert.ok(ergebnis.text.split("\n").some((zeile) => zeile.includes(AGENT) && zeile.includes(DOPPELT)), `${AGENT} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
});

const WERT_NICHT_ANGEGEBEN = "Wert nicht angegeben";
const claudeModellErsetzen = (eintrag) => dateiMit((inhalt) => {
  const variablen = agentInDatei(inhalt).envVars;
  variablen[variablen.findIndex(({ key }) => key === "CLAUDE_MODEL")] = eintrag;
});

for (const [fall, eintrag] of [
  ["nur key", { key: "CLAUDE_MODEL" }],
  ["fromService", { key: "CLAUDE_MODEL", fromService: { name: ARBEITER, type: "worker", envVarKey: "CLAUDE_MODEL" } }],
]) {
  test(`1c: Name der Liste ohne value und ohne sync: false (${fall}): Unterschied ${WERT_NICHT_ANGEGEBEN}`, async () => {
    const ergebnis = await abgleich({ datei: claudeModellErsetzen(eintrag) });
    assertExit(ergebnis, UNTERSCHIEDE, "ein öffentlicher Name ohne Wert in der Datei ist ein Unterschied");
    assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes(AGENT) && zeile.includes("CLAUDE_MODEL") && zeile.includes(WERT_NICHT_ANGEGEBEN)), `CLAUDE_MODEL steht als „${WERT_NICHT_ANGEGEBEN}“ da:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, "claude-haiku-4-5");
  });
}

test("1c: Render liefert für einen Namen der Liste keinen value: Exit 2", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ CLAUDE_MODEL: undefined }) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein öffentlicher Name ohne Wert bei Render ist nicht vollständig lesbar");
});

test("1c: leerer Text als Wert eines Namens der Liste auf beiden Seiten: Exit 0", async () => {
  const ergebnis = await abgleich({ datei: claudeModellErsetzen({ key: "CLAUDE_MODEL", value: "" }), stand: renderVariablen({ CLAUDE_MODEL: "" }) });
  assertExit(ergebnis, GLEICH, "ein leerer Text ist ein gültiger Wert");
});

const DOPPELT_IN_DATEI = "doppelt in der Datei";

for (const [fall, aendern] of [
  ["zwei Web-Dienste", (inhalt) => inhalt.services.push(structuredClone(agentInDatei(inhalt)))],
  ["Web-Dienst und statische Seite", (inhalt) => inhalt.services.push({ ...statischeSeiteInDatei(), name: AGENT })],
]) {
  test(`Doppelter Dienstname in render.yaml (${fall}): Exit 2, ${DOPPELT_IN_DATEI}`, async () => {
    const ergebnis = await abgleich({ datei: dateiMit(aendern) });
    assertExit(ergebnis, UNVOLLSTAENDIG, "eine nicht eindeutige Datei endet mit Exit 2");
    assert.ok(ergebnis.text.split("\n").some((zeile) => zeile.includes(AGENT) && zeile.includes(DOPPELT_IN_DATEI)), `${AGENT} steht als „${DOPPELT_IN_DATEI}“ da:\n${ergebnis.text}`);
  });
}

test(`Doppelter key eines Dienstes in render.yaml: Exit 2, ${DOPPELT_IN_DATEI}`, async () => {
  const ergebnis = await abgleich({ datei: dateiVariablen({ key: "DATABASE_URL", sync: false }) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter key endet mit Exit 2");
  assert.ok(ergebnis.text.split("\n").some((zeile) => zeile.includes("DATABASE_URL") && zeile.includes(DOPPELT_IN_DATEI)), `DATABASE_URL steht als „${DOPPELT_IN_DATEI}“ da:\n${ergebnis.text}`);
  assertVerborgen(ergebnis);
});

const planInDatei = (plan) => dateiMit((inhalt) => {
  if (plan === null) Reflect.deleteProperty(agentInDatei(inhalt), "plan");
  else Object.assign(agentInDatei(inhalt), { plan });
});

const PLAENE = [
  ["fehlt in der Datei, Render starter (Standard der Blueprint-Referenz)", null, "starter", GLEICH],
  ["fehlt in der Datei, Render 0.5c-512mb", null, "0.5c-512mb", UNTERSCHIEDE],
  ["starter gegen starter", "starter", "starter", GLEICH],
  ["starter gegen 0.5c-512mb", "starter", "0.5c-512mb", UNTERSCHIEDE],
  ["starter gegen 1c-2g", "starter", "1c-2g", UNTERSCHIEDE],
  ["pro plus gegen pro_plus", "pro plus", "pro_plus", GLEICH],
  ["pro plus gegen 4c-8g", "pro plus", "4c-8g", UNTERSCHIEDE],
];

for (const [fall, datei, render, erwartet] of PLAENE) {
  test(`Plan ${fall}: Exit ${erwartet}`, async () => {
    const ergebnis = await abgleich({ datei: planInDatei(datei), stand: standMit(details("plan", render)) });
    assertExit(ergebnis, erwartet, `der Plan wird verglichen, Leerzeichen, Bindestrich und Unterstrich in der Kennung gelten gleich, ein fehlender Plan gilt als starter (${fall})`);
    if (erwartet === UNTERSCHIEDE) assertUnterschied(ergebnis, AGENT, "plan");
    else assertKeinUnterschied(ergebnis, AGENT, "plan");
  });
}

const vorschauAmRender = (generation, schalter) => (stand) => {
  const einzelheiten = agentAmRender(stand).serviceDetails;
  if (generation === null) Reflect.deleteProperty(einzelheiten, "previews");
  else einzelheiten.previews = { generation };
  einzelheiten.pullRequestPreviewsEnabled = schalter;
};
const vorschauInDatei = (generation, schalter) => dateiMit((inhalt) => {
  const agent = agentInDatei(inhalt);
  if (generation !== null) agent.previews = { generation };
  if (schalter !== null) agent.pullRequestPreviewsEnabled = schalter;
});

const VORSCHAUEN = [
  ["Render ohne generation, Schalter yes", vorschauInDatei(null, null), vorschauAmRender(null, "yes"), UNTERSCHIEDE],
  ["Render ohne generation, Schalter no", vorschauInDatei(null, null), vorschauAmRender(null, "no"), GLEICH],
  ["Render generation off vor Schalter yes", vorschauInDatei(null, null), vorschauAmRender("off", "yes"), GLEICH],
  ["Render generation automatic vor Schalter no", vorschauInDatei(null, null), vorschauAmRender("automatic", "no"), UNTERSCHIEDE],
  ["Datei nur Schalter true", vorschauInDatei(null, true), vorschauAmRender("off", "no"), UNTERSCHIEDE],
  ["Datei nur Schalter true, Render automatic", vorschauInDatei(null, true), vorschauAmRender("automatic", "yes"), GLEICH],
  ["Datei generation off vor Schalter true", vorschauInDatei("off", true), vorschauAmRender("off", "no"), GLEICH],
  ["Datei generation automatic vor Schalter false", vorschauInDatei("automatic", false), vorschauAmRender("off", "no"), UNTERSCHIEDE],
];

for (const [fall, datei, aendern, erwartet] of VORSCHAUEN) {
  test(`Vorschauen: ${fall}: Exit ${erwartet}`, async () => {
    const ergebnis = await abgleich({ datei, stand: standMit(aendern) });
    assertExit(ergebnis, erwartet, `previews.generation hat Vorrang vor pullRequestPreviewsEnabled (${fall})`);
    if (erwartet === UNTERSCHIEDE) assertUnterschied(ergebnis, AGENT, "previews");
    else assertKeinUnterschied(ergebnis, AGENT, "previews");
  });
}

const arbeiterAls = (typ) => ({
  datei: dateiMit((inhalt) => Object.assign(inhalt.services.find((dienst) => dienst.name === ARBEITER), { type: typ })),
  stand: standMit((inhalt) => Object.assign(inhalt.dienste.find((dienst) => dienst.name === ARBEITER), arbeiterBeiRender[typ]())),
});
const renderArt = { worker: "background_worker", pserv: "private_service" };
const arbeiterBeiRender = { worker: arbeiterAmRender, pserv: privaterDienstAmRender };

for (const typ of ["worker", "pserv"]) {
  test(`Eigene Domains: ${renderArt[typ]} ohne Domains in der Datei, Render antwortet dort mit 404: Exit 0, kein Unterschied`, async () => {
    const ergebnis = await abgleich(arbeiterAls(typ));
    assertExit(ergebnis, GLEICH, `ein ${renderArt[typ]} hat bei Render keine eigenen Domains und ist vollständig lesbar`);
    assertKeinUnterschied(ergebnis, ARBEITER, "domains");
    assertNurGet(ergebnis);
  });
}

test("S10: Platte bei Render ohne sizeGB: Exit 2", async () => {
  const datei = dateiMit((inhalt) => Object.assign(agentInDatei(inhalt), { disk: { ...PLATTE_IN_DATEI } }));
  const stand = standMit(details("disk", { id: "dsk-abgleich", ...PLATTE_IN_DATEI }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "eine Platte ohne sizeGB bei Render ist nicht vollständig lesbar");
  assertVerborgen(ergebnis);
});

const ohneVorschau = (stand) => {
  for (const feld of ["previews", "pullRequestPreviewsEnabled"]) Reflect.deleteProperty(agentAmRender(stand).serviceDetails, feld);
};
const NICHT_STANDARD_IN_DATEI = { maxShutdownDelaySeconds: 90 };

const OPTIONAL_IN_DETAILS = [
  ["maxShutdownDelaySeconds", "maxShutdownDelaySeconds", ohneDetail("maxShutdownDelaySeconds"), (agent) => Object.assign(agent, NICHT_STANDARD_IN_DATEI)],
  ["renderSubdomainPolicy beim Web-Dienst", "renderSubdomainPolicy", ohneDetail("renderSubdomainPolicy"), (agent) => Object.assign(agent, { renderSubdomainPolicy: "disabled" })],
  ["previews", "previews", ohneVorschau, (agent) => Object.assign(agent, { previews: { generation: "automatic" } })],
  ["branch", "branch", ohneOben("branch"), (agent) => Object.assign(agent, { branch: "nebenzweig-abgleich" })],
];

for (const [fall, feld, renderOhne, dateiAnders] of OPTIONAL_IN_DETAILS) {
  test(`S10b: ${fall} fehlt bei Render und in der Datei: optional laut Schema, Standard auf beiden Seiten, Exit 0`, async () => {
    const ergebnis = await abgleich({ stand: standMit(renderOhne) });
    assertExit(ergebnis, GLEICH, `${feld} ist im Schema von Render optional; fehlt es, gilt der Standard der Blueprint-Referenz`);
    assertKeinUnterschied(ergebnis, AGENT, feld);
    assertVerborgen(ergebnis);
  });
  test(`S10b: ${fall} fehlt bei Render, die Datei hat einen anderen Wert als den Standard: Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: dateiMit((inhalt) => dateiAnders(agentInDatei(inhalt))), stand: standMit(renderOhne) });
    assertExit(ergebnis, UNTERSCHIEDE, `fehlt ${feld} bei Render, gilt dort der Standard, und ein anderer Wert in der Datei ist ein Unterschied`);
    assertUnterschied(ergebnis, AGENT, feld);
    assertVerborgen(ergebnis, "nebenzweig-abgleich");
  });
}

const TYP_UNGLEICH = "type: ungleich";
const NUR_BEI_RENDER = "nur bei Render";
const zeileMit = (ergebnis, ...teile) => ergebnis.unterschiede.some((zeile) => teile.every((teil) => zeile.includes(teil)));

function agentBeiRenderAls(typ) {
  return standMit((inhalt) => {
    const agent = agentAmRender(inhalt);
    const dienst = typ === "cron_job" ? cronJobAmRender(AGENT) : statischeSeiteAmRender(AGENT);
    Reflect.deleteProperty(inhalt.variablen, agent.id);
    inhalt.dienste.splice(inhalt.dienste.indexOf(agent), 1, { ...dienst, id: agent.id, name: AGENT, slug: AGENT, type: typ });
    Object.assign(inhalt.gruppen[0], { serviceLinks: [] });
  });
}

for (const typ of ["static_site", "cron_job"]) {
  test(`Art: Server-Dienst ${AGENT} in der Datei, Render hat unter dem Namen nur einen ${typ} aus dem Hermes-Repo: Exit 1, ${TYP_UNGLEICH}`, async () => {
    const ergebnis = await abgleich({ stand: agentBeiRenderAls(typ) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein ${typ} unter dem Namen eines Server-Dienstes der Datei ist ein Unterschied der Art, kein unlesbarer Stand`);
    assert.ok(zeileMit(ergebnis, `${AGENT}: ${TYP_UNGLEICH}`), `die Ausgabe nennt „${AGENT}: ${TYP_UNGLEICH}“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis);
  });
}

test(`Art: statische Seite ${WEB} in der Datei, Render hat unter dem Namen einen Web-Dienst: Exit 1, ${TYP_UNGLEICH}, nicht ${NUR_BEI_RENDER}`, async () => {
  const datei = dateiMit((inhalt) => inhalt.services.push(statischeSeiteInDatei()));
  const stand = standMit((inhalt) => inhalt.dienste.push(dienstAmRender(WEB)));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Web-Dienst unter dem Namen einer statischen Seite der Datei ist ein Unterschied der Art");
  assert.ok(zeileMit(ergebnis, `${WEB}: ${TYP_UNGLEICH}`), `die Ausgabe nennt „${WEB}: ${TYP_UNGLEICH}“:\n${ergebnis.text}`);
  assert.ok(!zeileMit(ergebnis, WEB, NUR_BEI_RENDER), `${WEB} steht nicht als „${NUR_BEI_RENDER}“ da:\n${ergebnis.text}`);
  assertVerborgen(ergebnis);
});

const seitenDatei = (aendern = () => {}) => dateiMit((inhalt) => {
  const seite = webSeiteInDatei();
  aendern(seite);
  inhalt.services.push(seite);
});
const seitenStand = (aendern = () => {}) => standMit((inhalt) => aendern(webSeiteInStand(inhalt), inhalt));
const angefragt = (ergebnis, pruefen) => ergebnis.aufrufe.some(({ methode, pfad }) => methode === "GET" && pruefen(pfad));

function assertSeiteGelesen(ergebnis) {
  for (const teil of ["routes", "headers"]) {
    assert.ok(angefragt(ergebnis, (pfad) => pfad.endsWith(`/${teil}`)), `die ${teil} der statischen Seite werden per GET bei Render gelesen`);
  }
}

test("S14: statische Seite gleich, Header bei Render in anderer Reihenfolge: Exit 0, Routen und Header gelesen", async () => {
  const stand = seitenStand((seite, inhalt) => inhalt.kopfzeilen[seite.id].reverse());
  const ergebnis = await abgleich({ datei: seitenDatei(), stand });
  assertExit(ergebnis, GLEICH, "gleiche Header in anderer Reihenfolge sind kein Unterschied");
  assertSeiteGelesen(ergebnis);
  for (const feld of ["routes", "headers", "staticPublishPath", "publishPath"]) assertKeinUnterschied(ergebnis, WEB, feld);
  assertNurGet(ergebnis);
});

test("S14: statische Seite, Routen bei Render nach priority in anderer Reihenfolge als in der Datei: Exit 1, routes genannt", async () => {
  const stand = seitenStand((seite, inhalt) => inhalt.routen[seite.id].reverse());
  const ergebnis = await abgleich({ datei: seitenDatei(), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "Routen gelten als Folge: bei Render nach priority, in der Datei in der Reihenfolge der Liste");
  assertUnterschied(ergebnis, WEB, "routes");
  assertKeinUnterschied(ergebnis, WEB, "headers");
  assertVerborgen(ergebnis, SEITEN_ROUTE.destination, SEITEN_WEITERLEITUNG.destination);
});

const ROUTE_ANDERS = { ...SEITEN_WEITERLEITUNG, destination: "/abgleich-anders/:splat" };
const KOPF_ANDERS = { ...SEITEN_KOPF_RICHTLINIE, value: "default-src 'self' abgleich-anders.example" };

const SEITEN_ABWEICHUNGEN = [
  ["eine Route hat bei Render ein anderes Ziel", ["routes"], (seite, inhalt) => inhalt.routen[seite.id].splice(1, 1, { ...ROUTE_ANDERS })],
  ["eine Route fehlt bei Render", ["routes"], (seite, inhalt) => inhalt.routen[seite.id].splice(0, 1)],
  ["Render hat eine zusätzliche Route", ["routes"], (seite, inhalt) => inhalt.routen[seite.id].push({ ...ROUTE_ANDERS, source: "/extra/*" })],
  ["ein Header hat bei Render einen anderen Wert", ["headers"], (seite, inhalt) => inhalt.kopfzeilen[seite.id].splice(1, 1, { ...KOPF_ANDERS })],
  ["ein Header fehlt bei Render", ["headers"], (seite, inhalt) => inhalt.kopfzeilen[seite.id].splice(0, 1)],
  ["der Veröffentlichungsordner weicht ab", ["staticPublishPath", "publishPath"], (seite) => Object.assign(seite.serviceDetails, { publishPath: "build-abgleich" })],
];

for (const [fall, felder, aendern] of SEITEN_ABWEICHUNGEN) {
  test(`S14: ${fall}: Exit 1, Dienst und Feld genannt, kein Wert`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(aendern) });
    assertExit(ergebnis, UNTERSCHIEDE, `eine Abweichung der statischen Seite ist ein Unterschied (${fall})`);
    assertUnterschied(ergebnis, WEB, ...felder);
    assertVerborgen(ergebnis, ROUTE_ANDERS.destination, KOPF_ANDERS.value, SEITEN_KOPF_RICHTLINIE.value, "build-abgleich");
  });
}

test("S14: Route nur in der Datei, Render hat keine: Exit 1, routes genannt", async () => {
  const datei = seitenDatei((seite) => seite.routes.push({ type: "rewrite", source: "/nur-datei/*", destination: SEITEN_ROUTE.destination }));
  const ergebnis = await abgleich({ datei, stand: seitenStand() });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Route, die Render nicht hat, ist ein Unterschied");
  assertUnterschied(ergebnis, WEB, "routes");
});

test("S14: Header nur in der Datei: Exit 1, headers genannt", async () => {
  const datei = seitenDatei((seite) => seite.headers.push({ ...SEITEN_KOPF_RAHMEN, name: "X-Content-Type-Options", value: "nosniff" }));
  const ergebnis = await abgleich({ datei, stand: seitenStand() });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Header, den Render nicht hat, ist ein Unterschied");
  assertUnterschied(ergebnis, WEB, "headers");
});

test("1c: statische Seite, Name der Liste mit anderem Wert bei Render: Exit 1, nur der Name", async () => {
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.variablen[seite.id], { PUBLIC_GATEWAY_URL: "https://abgleich-anders.example" }));
  const ergebnis = await abgleich({ datei: seitenDatei(), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "auch bei einer statischen Seite werden die Variablen verglichen");
  assertUnterschied(ergebnis, WEB, "PUBLIC_GATEWAY_URL");
  assertVerborgen(ergebnis, "https://abgleich-anders.example");
});

test("1c: statische Seite, Render hat eine Variable, die nicht in der Datei steht: Exit 1, nur ihr Name", async () => {
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.variablen[seite.id], { SEITE_NUR_RENDER: RENDER_ABGLEICH_GEHEIMER_WERT }));
  const ergebnis = await abgleich({ datei: seitenDatei(), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Variable nur bei Render ist auch bei einer statischen Seite ein Unterschied");
  assertUnterschied(ergebnis, WEB, "SEITE_NUR_RENDER");
  assertVerborgen(ergebnis);
});

test("1a: statische Seite mit anderem Baubefehl bei Render: Exit 1, buildCommand genannt", async () => {
  const stand = seitenStand((seite) => Object.assign(seite.serviceDetails, { buildCommand: "npm run abgleich-anders" }));
  const ergebnis = await abgleich({ datei: seitenDatei(), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "die gemeinsamen Felder werden auch bei einer statischen Seite verglichen");
  assertUnterschied(ergebnis, WEB, "buildCommand");
  assertVerborgen(ergebnis, "npm run abgleich-anders");
});

const DATENBANK_OHNE_HERMES = "daten-primaer";
const KOPIE = "daten-kopie";
const FREMDE_DATENBANK = "kunde-fremd-db";
const IP_FREIGABE = { cidrBlock: "203.0.113.7/32", description: "buero-abgleich" };
const FREMDE_DATENBANKEN_VOR_DER_EIGENEN = 120;

const mitDatenbank = (...namen) => dateiMit((inhalt) => Object.assign(inhalt, { databases: namen.map(datenbankInDatei) }));
const datenbankenBeiRender = (...eintraege) => standMit((inhalt) => inhalt.datenbanken.push(...eintraege));
const postgresGelesen = (ergebnis) => angefragt(ergebnis, (pfad) => pfad === "/postgres");

test("S15: Datenbank der Datei ohne hermes im Namen, bei Render gleich: Exit 0, Datenbanken per GET gelesen", async () => {
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES)) });
  assertExit(ergebnis, GLEICH, "eine gleiche Datenbank ist kein Unterschied");
  assert.ok(postgresGelesen(ergebnis), "die Datenbanken werden mit GET /postgres bei Render gelesen");
  assertNurGet(ergebnis);
});

test("S15: Datenbank der Datei ohne hermes im Namen weicht im Plan ab: Exit 1, Name und plan genannt, kein Plan als Wert", async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: "pro_abgleich_4gb" }));
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "jede Datenbank der Datei wird verglichen, gleich wie sie heißt");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
  assertVerborgen(ergebnis, "pro_abgleich_4gb", "basic_256mb");
});

test("S15: Datenbank der Datei fehlt bei Render: Exit 1, sie wird genannt", async () => {
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Datenbank der Datei, die Render nicht hat, ist ein Unterschied");
  assert.ok(zeileMit(ergebnis, DATENBANK_OHNE_HERMES, "fehlt bei Render"), `die Ausgabe nennt „${DATENBANK_OHNE_HERMES}“ mit „fehlt bei Render“:\n${ergebnis.text}`);
});

const DATENBANK_ABWEICHUNGEN = [
  ["Region", ["region"], { region: "oregon" }],
  ["Version", ["postgresMajorVersion", "version"], { version: "17" }],
  ["Datenbankname", ["databaseName"], { databaseName: "andere_daten" }],
  ["Nutzername", ["user", "databaseUser"], { databaseUser: "anderer_nutzer" }],
  ["Plattengröße", ["diskSizeGB"], { diskSizeGB: 40 }],
  ["Hochverfügbarkeit", ["highAvailability", "highAvailabilityEnabled"], { highAvailabilityEnabled: true }],
  ["Kopien", ["readReplicas"], { readReplicas: [{ id: "dpg-kopie", name: KOPIE }] }],
];

for (const [fall, felder, abweichend] of DATENBANK_ABWEICHUNGEN) {
  test(`2b: Datenbank weicht bei Render in ${fall} ab: Exit 1, Datenbank und Feld genannt`, async () => {
    const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, abweichend));
    const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand });
    assertExit(ergebnis, UNTERSCHIEDE, `eine Abweichung in ${fall} ist ein Unterschied`);
    assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, ...felder);
    assertVerborgen(ergebnis, "andere_daten", "anderer_nutzer");
  });
}

test("2b: Hochverfügbarkeit und Kopie in der Datei wie bei Render: Exit 0", async () => {
  const datei = dateiMit((inhalt) => Object.assign(inhalt, {
    databases: [{ ...datenbankInDatei(DATENBANK_OHNE_HERMES), highAvailability: { enabled: true }, readReplicas: [{ name: KOPIE }] }],
  }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { highAvailabilityEnabled: true, readReplicas: [{ id: "dpg-kopie", name: KOPIE }] }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "gleiche Hochverfügbarkeit und gleiche Kopien sind kein Unterschied");
  assert.ok(postgresGelesen(ergebnis), "die Datenbanken werden mit GET /postgres bei Render gelesen");
});

test("S15: Datenbank der Datei steht bei Render erst auf der zweiten Seite und weicht ab: Exit 1, gefunden", async () => {
  const fremde = Array.from({ length: FREMDE_DATENBANKEN_VOR_DER_EIGENEN }, (_, stelle) => datenbankAmRender(`kunde-${String(stelle).padStart(3, "0")}`));
  const stand = datenbankenBeiRender(...fremde, datenbankAmRender(DATENBANK_OHNE_HERMES, { diskSizeGB: 40 }));
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "alle Seiten der Datenbanken werden gelesen");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "diskSizeGB");
  assert.ok(!zeileMit(ergebnis, DATENBANK_OHNE_HERMES, "fehlt bei Render"), `${DATENBANK_OHNE_HERMES} gilt nicht als fehlend:\n${ergebnis.text}`);
});

for (const name of ["hermes-zusatz-db", "vodafone-alt-db"]) {
  test(`S16: Render hat die Datenbank ${name}, die nicht in der Datei steht: Exit 1, mit Namen gemeldet`, async () => {
    const ergebnis = await abgleich({ stand: datenbankenBeiRender(datenbankAmRender(name)) });
    assertExit(ergebnis, UNTERSCHIEDE, "eine Hermes-Datenbank, die in der Datei fehlt, ist ein Unterschied");
    assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes(name)), `${name} wird genannt:\n${ergebnis.text}`);
    assertNurGet(ergebnis);
  });
}

test("S16: fremde Datenbank bei Render erscheint nur als Anzahl: Exit 0, Name fehlt im Text", async () => {
  const ergebnis = await abgleich({ stand: datenbankenBeiRender(datenbankAmRender(FREMDE_DATENBANK)) });
  assertExit(ergebnis, GLEICH, "eine fremde Datenbank ist kein Unterschied");
  assert.ok(postgresGelesen(ergebnis), "die Datenbanken werden mit GET /postgres bei Render gelesen");
  assert.ok(!ergebnis.text.includes(FREMDE_DATENBANK), `die fremde Datenbank erscheint nur als Anzahl:\n${ergebnis.text}`);
});

test("S16: zwei Datenbanken mit gleichem Namen bei Render: Exit 2, doppelt bei Render", async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES), datenbankAmRender(DATENBANK_OHNE_HERMES, { id: "dpg-zweite" }));
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter Datenbankname bei Render ist nicht eindeutig");
  assert.ok(ergebnis.text.split("\n").some((zeile) => zeile.includes(DATENBANK_OHNE_HERMES) && zeile.includes(DOPPELT)), `${DATENBANK_OHNE_HERMES} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
});

test("S16: zwei Datenbanken mit gleichem Namen, die nicht in der Datei stehen: Exit 2", async () => {
  const name = "hermes-doppelt-db";
  const ergebnis = await abgleich({ stand: datenbankenBeiRender(datenbankAmRender(name), datenbankAmRender(name, { id: "dpg-zweite" })) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter Datenbankname bei Render ist nicht eindeutig, auch ohne Eintrag in der Datei");
});

test("S17: Datenbank mit IP-Freigabeliste und abweichendem Plan: Exit 1, im Text höchstens gesetzt, nie eine Adresse", async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: "pro_abgleich_4gb", ipAllowList: [{ ...IP_FREIGABE }] }));
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "der abweichende Plan ist ein Unterschied");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
  assertVerborgen(ergebnis, IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description);
});

test("S10: Datenbank bei Render ohne Plan in der Antwort: Exit 2", async () => {
  const datenbank = datenbankAmRender(DATENBANK_OHNE_HERMES);
  Reflect.deleteProperty(datenbank, "plan");
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: datenbankenBeiRender(datenbank) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "eine Datenbank ohne Pflichtfeld ist nicht vollständig lesbar");
});

test("S10: 500 bei der Liste der Datenbanken: Exit 2", async () => {
  const stoerung = { trifft: (url) => url.pathname === "/postgres", status: 500, text: "{}" };
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES)), stoerung });
  assertExit(ergebnis, UNVOLLSTAENDIG, "eine nicht lesbare Liste der Datenbanken ist kein vollständiger Stand");
});

test("2b: Key-Value-Speicher bei Render erscheint mit Namen, gelesen per GET /key-value", async () => {
  const name = "hermes-speicher-abgleich";
  const ergebnis = await abgleich({ stand: standMit((inhalt) => inhalt.speicher.push(speicherAmRender(name))) });
  assert.ok(angefragt(ergebnis, (pfad) => pfad === "/key-value"), "die Key-Value-Speicher werden mit GET /key-value gelesen");
  assert.ok(ergebnis.text.includes(name), `der Key-Value-Speicher erscheint mit Namen:\n${ergebnis.text}`);
  assertNurGet(ergebnis);
});

const SEITEN_FELDER_ABWEICHEND = [
  ["previews", (seite) => Object.assign(seite.serviceDetails, { previews: { generation: "automatic" } })],
  ["renderSubdomainPolicy", (seite) => Object.assign(seite.serviceDetails, { renderSubdomainPolicy: "disabled" })],
];

for (const [feld, aendern] of SEITEN_FELDER_ABWEICHEND) {
  test(`S13/S14: statische Seite, ${feld} weicht bei Render vom Standard ab, die Datei lässt das Feld weg: Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(aendern) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein anderer Wert als der Standard von ${feld} ist auch bei einer statischen Seite ein Unterschied`);
    assertUnterschied(ergebnis, WEB, feld);
    assertVerborgen(ergebnis);
  });
}

const SEITEN_FELDER_FEHLEND = [
  ["previews", (seite) => {
    for (const feld of ["previews", "pullRequestPreviewsEnabled"]) Reflect.deleteProperty(seite.serviceDetails, feld);
  }],
  ["renderSubdomainPolicy", (seite) => Reflect.deleteProperty(seite.serviceDetails, "renderSubdomainPolicy")],
];

for (const [feld, entfernen] of SEITEN_FELDER_FEHLEND) {
  test(`S13/S14: statische Seite ohne ${feld} in der Antwort von Render, die Datei lässt das Feld weg: Exit 0, Standard eingesetzt`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(entfernen) });
    assertExit(ergebnis, GLEICH, `${feld} ist bei einer statischen Seite in der Antwort von Render optional und gilt ohne Angabe als Standard`);
    assertKeinUnterschied(ergebnis, WEB, feld);
    assertVerborgen(ergebnis);
  });
}

const IP_FREIGABE_IN_DATEI = { source: IP_FREIGABE.cidrBlock, description: IP_FREIGABE.description };
const IP_LISTE_UNGLEICH = "ipAllowList: ungleich";
const IP_LISTE_IN_DATEI = "ipAllowList: in der Datei";
const ALLE_ADRESSEN = "0.0.0.0/0";

test("2b/4c: IP-Freigabeliste nur bei Render gesetzt, die Datei lässt ipAllowList weg: Exit 0, keine Adresse im Text", async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { ipAllowList: [{ ...IP_FREIGABE }] }));
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand });
  assertExit(ergebnis, GLEICH, "eine IP-Freigabeliste steht nie in der Datei, Render behält sie beim Verknüpfen; ohne Eintrag in der Datei ist sie kein Unterschied");
  assertKeinUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "ipAllowList");
  assertVerborgen(ergebnis, IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description);
});

test(`2b: IP-Freigabeliste nur in der Datei gesetzt: Exit 1, „${IP_LISTE_IN_DATEI}“, keine Adresse im Text`, async () => {
  const eintragInDatei = { ...datenbankInDatei(DATENBANK_OHNE_HERMES), ipAllowList: [{ ...IP_FREIGABE_IN_DATEI }] };
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [eintragInDatei] }));
  const ergebnis = await abgleich({ datei, stand: datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES)) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine IP-Freigabeliste, die nur in der Datei gesetzt ist, ist ein Unterschied");
  assert.ok(zeileMit(ergebnis, DATENBANK_OHNE_HERMES, IP_LISTE_IN_DATEI), `die Ausgabe nennt ${DATENBANK_OHNE_HERMES} mit „${IP_LISTE_IN_DATEI}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description);
});

test("S10: Datenbank bei Render ohne ipAllowList in der Antwort: Exit 2", async () => {
  const datenbank = datenbankAmRender(DATENBANK_OHNE_HERMES);
  Reflect.deleteProperty(datenbank, "ipAllowList");
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: datenbankenBeiRender(datenbank) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "eine Datenbank ohne ipAllowList in der Antwort ist nicht vollständig lesbar");
});

const DATENBANK_STANDARD_PLAN = "basic_256mb";
const datenbankOhne = (...felder) => dateiMit((inhalt) => {
  const eintrag = datenbankInDatei(DATENBANK_OHNE_HERMES);
  for (const feld of felder) Reflect.deleteProperty(eintrag, feld);
  Object.assign(inhalt, { databases: [eintrag] });
});

test(`S13: Datenbank ohne plan in der Datei, Render zeigt den Standard ${DATENBANK_STANDARD_PLAN}: Exit 0`, async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: DATENBANK_STANDARD_PLAN }));
  const ergebnis = await abgleich({ datei: datenbankOhne("plan"), stand });
  assertExit(ergebnis, GLEICH, `der Standardplan ${DATENBANK_STANDARD_PLAN} gilt als gleich, wenn die Datei plan weglässt`);
  assertKeinUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
});

test("S13: Datenbank ohne plan in der Datei, Render zeigt einen anderen Plan: Exit 1, plan genannt", async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: "pro_abgleich_4gb" }));
  const ergebnis = await abgleich({ datei: datenbankOhne("plan"), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "ein anderer Plan als der Standard ist ein Unterschied, auch wenn die Datei plan weglässt");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
  assertVerborgen(ergebnis, "pro_abgleich_4gb");
});

test("S13: Datenbank ohne Version, Datenbankname, Nutzername und Plattengröße in der Datei: nicht verglichen, Exit 0", async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, {
    version: "17",
    databaseName: "andere_daten",
    databaseUser: "anderer_nutzer",
    diskSizeGB: 40,
  }));
  const ergebnis = await abgleich({ datei: datenbankOhne("postgresMajorVersion", "databaseName", "user", "diskSizeGB"), stand });
  assertExit(ergebnis, GLEICH, "Felder ohne Standard, die die Datei weglässt, behält Render beim Verknüpfen und gelten nicht als Unterschied");
  assertVerborgen(ergebnis, "andere_daten", "anderer_nutzer");
});

const ohnePlattengroesse = () => {
  const datenbank = datenbankAmRender(DATENBANK_OHNE_HERMES);
  Reflect.deleteProperty(datenbank, "diskSizeGB");
  return datenbankenBeiRender(datenbank);
};

test("2b: Postgres-Antwort ohne diskSizeGB, die Datei lässt diskSizeGB weg: kein Abbruch, Exit 0", async () => {
  const ergebnis = await abgleich({ datei: datenbankOhne("diskSizeGB"), stand: ohnePlattengroesse() });
  assertExit(ergebnis, GLEICH, "diskSizeGB ist in der Antwort von Render optional; ohne Angabe auf beiden Seiten ist es kein Unterschied");
  assertKeinUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "diskSizeGB");
  assertKeinEinzelpfad(ergebnis);
});

test("2b: Postgres-Antwort ohne diskSizeGB, die Datei nennt diskSizeGB: Exit 1, diskSizeGB genannt", async () => {
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: ohnePlattengroesse() });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Plattengröße in der Datei, die Render nicht zeigt, ist ein Unterschied, kein Abbruch");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "diskSizeGB");
  assertKeinEinzelpfad(ergebnis);
});

const LESEKOPIE = "hermes-db-replica";
const HAUPTDATENBANK = "hermes-db";

test("S16: Lesekopie unter readReplicas der Hauptdatenbank bei Render, in der Datei ebenso: Exit 0, nicht als „nur bei Render“", async () => {
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(HAUPTDATENBANK), readReplicas: [{ name: LESEKOPIE }] }] }));
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const kopie = lesekopieAmRender(LESEKOPIE, haupt);
  const ergebnis = await abgleich({ datei, stand: datenbankenBeiRender(haupt, kopie) });
  assertExit(ergebnis, GLEICH, "eine Lesekopie wird über readReplicas der Hauptdatenbank verglichen, nicht als eigene Datenbank");
  assert.ok(!zeileMit(ergebnis, LESEKOPIE, "nur bei Render"), `${LESEKOPIE} steht nicht als „nur bei Render“ da:\n${ergebnis.text}`);
});

test("2b: Lesekopie bei Render, die Datei nennt sie nicht unter readReplicas: Exit 1, readReplicas der Hauptdatenbank genannt", async () => {
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const kopie = lesekopieAmRender(LESEKOPIE, haupt);
  const ergebnis = await abgleich({ datei: mitDatenbank(HAUPTDATENBANK), stand: datenbankenBeiRender(haupt, kopie) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Lesekopie, die in der Datei fehlt, ist ein Unterschied an der Hauptdatenbank");
  assertUnterschied(ergebnis, HAUPTDATENBANK, "readReplicas");
  assert.ok(!zeileMit(ergebnis, LESEKOPIE, "nur bei Render"), `${LESEKOPIE} steht nicht als eigene Datenbank „nur bei Render“ da:\n${ergebnis.text}`);
});

test(`2b/4c: leere IP-Freigabeliste in der Datei: Exit 1, „${IP_LISTE_IN_DATEI}“`, async () => {
  const eintragInDatei = { ...datenbankInDatei(DATENBANK_OHNE_HERMES), ipAllowList: [] };
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [eintragInDatei] }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { ipAllowList: [{ ...IP_FREIGABE }] }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "auch eine leere IP-Freigabeliste in der Datei ist ein Unterschied, denn sie sperrt beim Verknüpfen alle Verbindungen von außen");
  assert.ok(zeileMit(ergebnis, DATENBANK_OHNE_HERMES, IP_LISTE_IN_DATEI), `die Ausgabe nennt ${DATENBANK_OHNE_HERMES} mit „${IP_LISTE_IN_DATEI}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description);
});

test(`2b/4c: IP-Freigabeliste in der Datei und bei Render gesetzt: Exit 1, „${IP_LISTE_IN_DATEI}“, keine Adresse im Text`, async () => {
  const eintragInDatei = { ...datenbankInDatei(DATENBANK_OHNE_HERMES), ipAllowList: [{ ...IP_FREIGABE_IN_DATEI }] };
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [eintragInDatei] }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { ipAllowList: [{ ...IP_FREIGABE }] }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "eine IP-Freigabeliste in der Datei ist immer ein Unterschied, auch wenn Render ebenfalls eine hat");
  assert.ok(zeileMit(ergebnis, DATENBANK_OHNE_HERMES, IP_LISTE_IN_DATEI), `die Ausgabe nennt ${DATENBANK_OHNE_HERMES} mit „${IP_LISTE_IN_DATEI}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description);
});

test(`1g: IP-Freigabeliste ${ALLE_ADRESSEN} in der Datei einer Datenbank, Render mit derselben Liste: Exit 1, „${IP_LISTE_IN_DATEI}“`, async () => {
  const eintragInDatei = { ...datenbankInDatei(DATENBANK_OHNE_HERMES), ipAllowList: [{ source: ALLE_ADRESSEN }] };
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [eintragInDatei] }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { ipAllowList: [{ cidrBlock: ALLE_ADRESSEN, description: "alle" }] }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "bei einer Datenbank ist jede ipAllowList in der Datei ein Unterschied, auch „alle“ und auch bei gleicher Liste bei Render");
  assert.ok(zeileMit(ergebnis, DATENBANK_OHNE_HERMES, IP_LISTE_IN_DATEI), `die Ausgabe nennt ${DATENBANK_OHNE_HERMES} mit „${IP_LISTE_IN_DATEI}“:\n${ergebnis.text}`);
});

const HERMES_SPEICHER = "hermes-cache";
const FREMDER_SPEICHER = "kunde-fremd-cache";
const speicherBeiRender = (...namen) => standMit((inhalt) => inhalt.speicher.push(...namen.map(speicherAmRender)));
const speicherEintrag = (typ, abweichend = {}) => ({ type: typ, name: HERMES_SPEICHER, plan: "starter", region: "frankfurt", ipAllowList: [], ...abweichend });
const speicherInDatei = (typ, abweichend = {}) => dateiMit((inhalt) => inhalt.services.push(speicherEintrag(typ, abweichend)));
const speicherStand = (abweichend) => standMit((inhalt) => inhalt.speicher.push(speicherAmRender(HERMES_SPEICHER, abweichend)));

test(`1d: Hermes-Key-Value-Speicher nur bei Render: Exit 1, „${HERMES_SPEICHER}: ${NUR_BEI_RENDER}, nicht in der Datei“`, async () => {
  const ergebnis = await abgleich({ stand: speicherBeiRender(HERMES_SPEICHER) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Hermes-Key-Value-Speicher, der in der Datei fehlt, ist ein Unterschied wie bei Datenbanken");
  assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, "nur bei Render, nicht in der Datei"), `die Ausgabe nennt ${HERMES_SPEICHER} als „nur bei Render, nicht in der Datei“:\n${ergebnis.text}`);
  assertNurGet(ergebnis);
});

test("1d: fremder Key-Value-Speicher nur bei Render: Exit 0, kein Unterschied", async () => {
  const ergebnis = await abgleich({ stand: speicherBeiRender(FREMDER_SPEICHER) });
  assertExit(ergebnis, GLEICH, "ein fremder Key-Value-Speicher ist kein Unterschied");
  assert.ok(!zeileMit(ergebnis, FREMDER_SPEICHER, NUR_BEI_RENDER), `der fremde Speicher steht nicht als „${NUR_BEI_RENDER}“ da:\n${ergebnis.text}`);
});

for (const typ of ["keyvalue", "redis"]) {
  test(`Key-Value-Speicher mit type ${typ} in der Datei, Render hat ihn unter /key-value: Exit 0, nicht „fehlt bei Render“`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei(typ), stand: speicherBeiRender(HERMES_SPEICHER) });
    assertExit(ergebnis, GLEICH, "ein Key-Value-Speicher der Datei wird gegen GET /key-value abgeglichen");
    assert.ok(!zeileMit(ergebnis, HERMES_SPEICHER, "fehlt bei Render"), `${HERMES_SPEICHER} gilt nicht als fehlend:\n${ergebnis.text}`);
    assert.ok(angefragt(ergebnis, (pfad) => pfad === "/key-value"), "die Key-Value-Speicher werden mit GET /key-value gelesen");
  });

  test(`Key-Value-Speicher mit type ${typ} in der Datei, Render hat ihn nicht: Exit 1, „${HERMES_SPEICHER}: fehlt bei Render“`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei(typ) });
    assertExit(ergebnis, UNTERSCHIEDE, "ein Key-Value-Speicher der Datei, den Render nicht hat, ist ein Unterschied");
    assert.ok(zeileMit(ergebnis, `${HERMES_SPEICHER}: fehlt bei Render`), `die Ausgabe nennt „${HERMES_SPEICHER}: fehlt bei Render“:\n${ergebnis.text}`);
  });
}

const IP_LISTE_EINGESCHRAENKT_IN_DATEI = "ipAllowList: eingeschränkt in der Datei";

test(`1g: Key-Value-Speicher mit einer Adresse in der Datei, Render hat dieselbe Adresse: Exit 1, „${IP_LISTE_EINGESCHRAENKT_IN_DATEI}“, keine Adresse im Text`, async () => {
  const datei = speicherInDatei("keyvalue", { ipAllowList: [{ ...IP_FREIGABE_IN_DATEI }] });
  const stand = speicherStand({ ipAllowList: [{ ...IP_FREIGABE }] });
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Adresse außer „alle“ steht nie in der Datei, auch wenn Render dieselbe hat");
  assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, IP_LISTE_EINGESCHRAENKT_IN_DATEI), `die Ausgabe nennt ${HERMES_SPEICHER} mit „${IP_LISTE_EINGESCHRAENKT_IN_DATEI}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description);
});

const MAXMEMORY_RENDER = "allkeys_lru";
const MAXMEMORY_ANDERS = "noeviction";

for (const [feld, inDatei, beiRender] of [
  ["plan", { plan: "standard" }, {}],
  ["region", { region: "oregon" }, {}],
  ["maxmemoryPolicy", { maxmemoryPolicy: MAXMEMORY_ANDERS }, {}],
  ["plan", {}, { plan: "standard" }],
  ["region", {}, { region: "oregon" }],
  ["maxmemoryPolicy", {}, { options: { maxmemoryPolicy: MAXMEMORY_ANDERS } }],
]) {
  test(`Key-Value-Speicher: ${feld} in der Datei ${JSON.stringify(inDatei)} gegen Render ${JSON.stringify(beiRender)}: Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", inDatei), stand: speicherStand(beiRender) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein abweichendes ${feld} eines Key-Value-Speichers ist ein Unterschied, sonst setzt das Verknüpfen ihn zurück`);
    assertUnterschied(ergebnis, HERMES_SPEICHER, feld);
  });
}

test(`Key-Value-Speicher: Datei mit maxmemoryPolicy ${MAXMEMORY_RENDER} wie bei Render: Exit 0`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { maxmemoryPolicy: MAXMEMORY_RENDER }), stand: speicherStand({}) });
  assertExit(ergebnis, GLEICH, "gleiche maxmemoryPolicy ist kein Unterschied");
});

for (const feld of ["plan", "region"]) {
  test(`S10: Key-Value-Speicher: ${feld} fehlt in der Render-Antwort: Exit 2, nie „kein Unterschied“`, async () => {
    const datei = speicherInDatei("keyvalue", { [feld]: feld === "plan" ? "standard" : "oregon" });
    const ergebnis = await abgleich({ datei, stand: speicherStand({ [feld]: undefined }) });
    assertExit(ergebnis, UNVOLLSTAENDIG, `ein Key-Value-Speicher ohne Pflichtfeld ${feld} in der Antwort ist nicht vollständig lesbar`);
  });
}

test(`S10b: Key-Value-Speicher: options.maxmemoryPolicy fehlt in der Render-Antwort, die Datei lässt es weg: Exit 0, Standard ${MAXMEMORY_RENDER}`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue"), stand: speicherStand({ options: {} }) });
  assertExit(ergebnis, GLEICH, "options.maxmemoryPolicy ist im Schema optional; fehlt es, gilt auf beiden Seiten der Standard");
  assertKeinUnterschied(ergebnis, HERMES_SPEICHER, "maxmemoryPolicy");
  assertKeinEinzelpfad(ergebnis);
});

test(`S10b: Key-Value-Speicher: options.maxmemoryPolicy fehlt in der Render-Antwort, die Datei nennt ${MAXMEMORY_ANDERS}: Exit 1, maxmemoryPolicy genannt`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { maxmemoryPolicy: MAXMEMORY_ANDERS }), stand: speicherStand({ options: {} }) });
  assertExit(ergebnis, UNTERSCHIEDE, "fehlt maxmemoryPolicy bei Render, gilt dort der Standard, und ein anderer Wert in der Datei ist ein Unterschied");
  assertUnterschied(ergebnis, HERMES_SPEICHER, "maxmemoryPolicy");
  assertKeinEinzelpfad(ergebnis);
});

const MAXMEMORY_BLUEPRINT = "allkeys-lru";

test(`Key-Value-Speicher: Datei mit maxmemoryPolicy ${MAXMEMORY_BLUEPRINT}, Render zeigt ${MAXMEMORY_RENDER}: Exit 0, gleiche Kennung`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { maxmemoryPolicy: MAXMEMORY_BLUEPRINT }), stand: speicherStand({}) });
  assertExit(ergebnis, GLEICH, "die Blueprint-Kennung mit Bindestrich und die API-Kennung mit Unterstrich nennen dieselbe maxmemoryPolicy");
  assertKeinUnterschied(ergebnis, HERMES_SPEICHER, "maxmemoryPolicy");
});

test(`1e: zwei Key-Value-Speicher ${HERMES_SPEICHER} bei Render, die Datei führt ${HERMES_SPEICHER}: Exit 2, doppelt bei Render`, async () => {
  const stand = standMit((inhalt) => inhalt.speicher.push(speicherAmRender(HERMES_SPEICHER), speicherAmRender(HERMES_SPEICHER, { id: "red-zweiter" })));
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue"), stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter Speichername bei Render ist nicht eindeutig");
  assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, DOPPELT), `${HERMES_SPEICHER} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
});

const SEITEN_EINTRAEGE_UNVOLLSTAENDIG = [
  ...["source", "type", "destination"].map((feld) => [`eine Route ohne ${feld}`, (seite, inhalt) => Reflect.deleteProperty(inhalt.routen[seite.id][0], feld)]),
  ...["path", "name", "value"].map((feld) => [`ein Header ohne ${feld}`, (seite, inhalt) => Reflect.deleteProperty(inhalt.kopfzeilen[seite.id][0], feld)]),
];

for (const [fall, entfernen] of SEITEN_EINTRAEGE_UNVOLLSTAENDIG) {
  test(`S10: statische Seite, Render liefert ${fall}: Exit 2, nie „kein Unterschied“`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(entfernen) });
    assertExit(ergebnis, UNVOLLSTAENDIG, `eine Antwort mit ${fall} ist nicht vollständig lesbar`);
    assertVerborgen(ergebnis, SEITEN_KOPF_RICHTLINIE.value);
  });
}

const SEITEN_PFLICHT_FEHLEND = [
  ["publishPath", (seite) => Reflect.deleteProperty(seite.serviceDetails, "publishPath")],
  ["buildCommand", (seite) => Reflect.deleteProperty(seite.serviceDetails, "buildCommand")],
  ["rootDir", (seite) => Reflect.deleteProperty(seite, "rootDir")],
  ["autoDeploy", (seite) => {
    for (const feld of ["autoDeploy", "autoDeployTrigger"]) Reflect.deleteProperty(seite, feld);
  }],
];

for (const [feld, entfernen] of SEITEN_PFLICHT_FEHLEND) {
  test(`S10: statische Seite ohne ${feld} in der Antwort von Render: Exit 2, kein Standard eingesetzt`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(entfernen) });
    assertExit(ergebnis, UNVOLLSTAENDIG, `eine statische Seite ohne ${feld} in der Antwort ist nicht vollständig lesbar, nie „kein Unterschied“`);
    assertVerborgen(ergebnis, SEITEN_KOPF_RICHTLINIE.value);
  });
}

test(`1e: zwei Hermes-Key-Value-Speicher ${HERMES_SPEICHER} bei Render, die Datei führt keinen Speicher: Exit 2, doppelt bei Render`, async () => {
  const stand = standMit((inhalt) => inhalt.speicher.push(speicherAmRender(HERMES_SPEICHER), speicherAmRender(HERMES_SPEICHER, { id: "red-zweiter" })));
  const ergebnis = await abgleich({ stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter Hermes-Speichername bei Render ist nicht eindeutig, auch ohne Eintrag in der Datei");
  assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, DOPPELT), `${HERMES_SPEICHER} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
  assert.ok(!zeileMit(ergebnis, HERMES_SPEICHER, NUR_BEI_RENDER), `${HERMES_SPEICHER} steht nicht als „${NUR_BEI_RENDER}“ da:\n${ergebnis.text}`);
});

function cronBeiRender(name) {
  return standMit((inhalt) => inhalt.dienste.push(cronJobAmRender(name)));
}

test(`Key-Value-Speicher ${HERMES_SPEICHER} in der Datei, Render hat unter dem Namen nur einen Cron-Job: Exit 1, „fehlt bei Render“`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue"), stand: cronBeiRender(HERMES_SPEICHER) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Speicher der Datei wird nur gegen GET /key-value geprüft, ein gleichnamiger Cron-Job zählt nicht");
  assert.ok(zeileMit(ergebnis, `${HERMES_SPEICHER}: fehlt bei Render`), `die Ausgabe nennt „${HERMES_SPEICHER}: fehlt bei Render“:\n${ergebnis.text}`);
});

test(`Cron-Job ${CRON} in der Datei, Render hat unter dem Namen nur einen Key-Value-Speicher: Exit 1, „fehlt bei Render“`, async () => {
  const datei = dateiMit((inhalt) => inhalt.services.push(cronInDatei()));
  const stand = standMit((inhalt) => inhalt.speicher.push(speicherAmRender(CRON)));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Cron-Job der Datei wird nur gegen GET /services geprüft, ein gleichnamiger Speicher zählt nicht");
  assert.ok(zeileMit(ergebnis, `${CRON}: fehlt bei Render`), `die Ausgabe nennt „${CRON}: fehlt bei Render“:\n${ergebnis.text}`);
});

test("2b: Datenbank mit plan basic-256mb in der Datei, Render zeigt basic_256mb: Exit 0, gleiche Kennung", async () => {
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(DATENBANK_OHNE_HERMES), plan: "basic-256mb" }] }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: "basic_256mb" }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "die Blueprint-Kennung mit Bindestrich und die API-Kennung mit Unterstrich nennen denselben Plan");
  assertKeinUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
});

const PLAN_BLUEPRINT_LEERZEICHEN = "pro plus";
const PLAN_API_UNTERSTRICH = "pro_plus";
const PLAN_ECHT_ANDERS = "pro_max";

test(`1b: Key-Value-Speicher mit plan ${PLAN_BLUEPRINT_LEERZEICHEN} in der Datei, Render zeigt ${PLAN_API_UNTERSTRICH}: Exit 0, gleiche Kennung`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { plan: PLAN_BLUEPRINT_LEERZEICHEN }), stand: speicherStand({ plan: PLAN_API_UNTERSTRICH }) });
  assertExit(ergebnis, GLEICH, "die Blueprint-Kennung mit Leerzeichen und die API-Kennung mit Unterstrich nennen denselben Plan");
  assertKeinUnterschied(ergebnis, HERMES_SPEICHER, "plan");
});

test(`1b: Key-Value-Speicher mit plan ${PLAN_BLUEPRINT_LEERZEICHEN} in der Datei, Render zeigt ${PLAN_ECHT_ANDERS}: Exit 1, plan genannt`, async () => {
  const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { plan: PLAN_BLUEPRINT_LEERZEICHEN }), stand: speicherStand({ plan: PLAN_ECHT_ANDERS }) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein echt anderer Plan bleibt ein Unterschied");
  assertUnterschied(ergebnis, HERMES_SPEICHER, "plan");
});

test(`1b: Datenbank mit plan ${PLAN_BLUEPRINT_LEERZEICHEN} in der Datei, Render zeigt ${PLAN_API_UNTERSTRICH}: Exit 0, gleiche Kennung`, async () => {
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(DATENBANK_OHNE_HERMES), plan: PLAN_BLUEPRINT_LEERZEICHEN }] }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: PLAN_API_UNTERSTRICH }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "die Blueprint-Kennung mit Leerzeichen und die API-Kennung mit Unterstrich nennen denselben Plan");
  assertKeinUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
});

test(`1b: Datenbank mit plan ${PLAN_BLUEPRINT_LEERZEICHEN} in der Datei, Render zeigt ${PLAN_ECHT_ANDERS}: Exit 1, plan genannt`, async () => {
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(DATENBANK_OHNE_HERMES), plan: PLAN_BLUEPRINT_LEERZEICHEN }] }));
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { plan: PLAN_ECHT_ANDERS }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "ein echt anderer Plan bleibt ein Unterschied");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "plan");
});

const ROUTE_ALLES = { type: "rewrite", source: "/*", destination: "/index.html" };
const ueberschneidendeRouten = () => [{ ...SEITEN_WEITERLEITUNG }, { ...ROUTE_ALLES }];

test("S14: Routen mit überschneidenden Quellen (redirect /alt/* vor rewrite /*) in der Datei vertauscht: Exit 1, routes genannt", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: ueberschneidendeRouten().reverse() }));
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: ueberschneidendeRouten() }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "bei Render gilt die erste passende Route; vertauschte Routen mit überschneidenden Quellen ändern das Verhalten der Website");
  assertUnterschied(ergebnis, WEB, "routes");
  assertVerborgen(ergebnis, SEITEN_WEITERLEITUNG.destination, ROUTE_ALLES.destination);
});

test("S14: Routen mit überschneidenden Quellen in derselben Reihenfolge: Exit 0", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: ueberschneidendeRouten() }));
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: ueberschneidendeRouten() }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "überschneidende Routen in derselben Reihenfolge sind kein Unterschied");
  assertKeinUnterschied(ergebnis, WEB, "routes");
});

const IP_LISTE_FEHLT_IN_DATEI = "ipAllowList: fehlt in der Datei";
const IP_LISTE_BEI_RENDER_EINGESCHRAENKT = "ipAllowList: bei Render eingeschränkt";
const ALLE_IN_DATEI = () => [{ source: ALLE_ADRESSEN, description: "alle-abgleich" }];
const ALLE_BEI_RENDER = () => [{ cidrBlock: ALLE_ADRESSEN, description: "alle-abgleich" }];
const ADRESSEN_IM_TEXT = [IP_FREIGABE.cidrBlock, "203.0.113.7", IP_FREIGABE.description];

for (const [fall, inDatei, beiRender] of [
  ["Datei [] und Render leer", [], []],
  [`Datei ${ALLE_ADRESSEN} und Render genau ${ALLE_ADRESSEN}`, ALLE_IN_DATEI(), ALLE_BEI_RENDER()],
]) {
  test(`S18b: Key-Value-Speicher, ${fall}: Exit 0, ipAllowList kein Unterschied`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { ipAllowList: inDatei }), stand: speicherStand({ ipAllowList: beiRender }) });
    assertExit(ergebnis, GLEICH, "gleiche Klasse der IP-Freigabeliste in Datei und bei Render ist kein Unterschied");
    assertKeinUnterschied(ergebnis, HERMES_SPEICHER, "ipAllowList");
  });
}

for (const [fall, inDatei, beiRender] of [
  [`Datei [], Render ${ALLE_ADRESSEN}`, [], ALLE_BEI_RENDER()],
  [`Datei ${ALLE_ADRESSEN}, Render leer`, ALLE_IN_DATEI(), []],
]) {
  test(`S18b: Key-Value-Speicher, ${fall}: Exit 1, „${IP_LISTE_UNGLEICH}“`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { ipAllowList: inDatei }), stand: speicherStand({ ipAllowList: beiRender }) });
    assertExit(ergebnis, UNTERSCHIEDE, "verschiedene Klassen der IP-Freigabeliste („leer“ gegen „alle“) sind ein Unterschied");
    assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, IP_LISTE_UNGLEICH), `die Ausgabe nennt ${HERMES_SPEICHER} mit „${IP_LISTE_UNGLEICH}“:\n${ergebnis.text}`);
  });
}

test(`S18b: Key-Value-Speicher ohne ipAllowList in der Datei: Exit 1, „${IP_LISTE_FEHLT_IN_DATEI}“`, async () => {
  const datei = dateiMit((inhalt) => {
    const eintrag = speicherEintrag("keyvalue");
    Reflect.deleteProperty(eintrag, "ipAllowList");
    inhalt.services.push(eintrag);
  });
  const ergebnis = await abgleich({ datei, stand: speicherStand({}) });
  assertExit(ergebnis, UNTERSCHIEDE, "ipAllowList ist bei Key Value im Blueprint Pflicht; fehlt sie in der Datei, ist das ein Unterschied");
  assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, IP_LISTE_FEHLT_IN_DATEI), `die Ausgabe nennt ${HERMES_SPEICHER} mit „${IP_LISTE_FEHLT_IN_DATEI}“:\n${ergebnis.text}`);
});

for (const [fall, inDatei] of [
  ["eine andere Adresse", [{ ...IP_FREIGABE_IN_DATEI }]],
  [`${ALLE_ADRESSEN} und eine weitere Adresse`, [...ALLE_IN_DATEI(), { ...IP_FREIGABE_IN_DATEI }]],
]) {
  test(`S18b: Key-Value-Speicher mit ${fall} in der Datei, Render leer: Exit 1, „${IP_LISTE_EINGESCHRAENKT_IN_DATEI}“, keine Adresse im Text`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue", { ipAllowList: inDatei }), stand: speicherStand({ ipAllowList: [] }) });
    assertExit(ergebnis, UNTERSCHIEDE, "eine eingeschränkte IP-Freigabeliste steht nie in der Datei");
    assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, IP_LISTE_EINGESCHRAENKT_IN_DATEI), `die Ausgabe nennt ${HERMES_SPEICHER} mit „${IP_LISTE_EINGESCHRAENKT_IN_DATEI}“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT);
  });
}

for (const [fall, beiRender] of [
  ["eine Adresse", [{ ...IP_FREIGABE }]],
  [`${ALLE_ADRESSEN} und eine weitere Adresse`, [...ALLE_BEI_RENDER(), { ...IP_FREIGABE }]],
]) {
  test(`S18b: Key-Value-Speicher, Render mit ${fall}, Datei []: Exit 1, „${IP_LISTE_BEI_RENDER_EINGESCHRAENKT}“, keine Adresse im Text`, async () => {
    const ergebnis = await abgleich({ datei: speicherInDatei("keyvalue"), stand: speicherStand({ ipAllowList: beiRender }) });
    assertExit(ergebnis, UNTERSCHIEDE, "eine eingeschränkte Liste bei Render lässt sich in der Datei nicht darstellen und bleibt ein Unterschied");
    assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, IP_LISTE_BEI_RENDER_EINGESCHRAENKT), `die Ausgabe nennt ${HERMES_SPEICHER} mit „${IP_LISTE_BEI_RENDER_EINGESCHRAENKT}“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT);
  });
}

const leererText = (liste, feld) => (seite, inhalt) => Object.assign(inhalt[liste][seite.id][0], { [feld]: "" });

for (const [fall, aendern, feld] of [
  ["ein Header mit value \"\"", leererText("kopfzeilen", "value"), "headers"],
  ["eine Route mit leerem destination", leererText("routen", "destination"), "routes"],
]) {
  test(`S14b: statische Seite, Render liefert ${fall}, die Datei nicht: kein Abbruch, Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(aendern) });
    assertExit(ergebnis, UNTERSCHIEDE, "ein leerer Text ist ein Wert und wird verglichen, kein unlesbarer Stand");
    assertUnterschied(ergebnis, WEB, feld);
  });
}

test("S14b: statische Seite, Header mit value \"\" in Datei und bei Render: Exit 0", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite.headers[0], { value: "" }));
  const ergebnis = await abgleich({ datei, stand: seitenStand(leererText("kopfzeilen", "value")) });
  assertExit(ergebnis, GLEICH, "ein leerer Header-Wert auf beiden Seiten ist kein Unterschied");
  assertKeinUnterschied(ergebnis, WEB, "headers");
});

test("S14b: statische Seite, Route mit leerem destination in Datei und bei Render: Exit 0", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite.routes[0], { destination: "" }));
  const ergebnis = await abgleich({ datei, stand: seitenStand(leererText("routen", "destination")) });
  assertExit(ergebnis, GLEICH, "ein leeres Routenziel auf beiden Seiten ist kein Unterschied");
  assertKeinUnterschied(ergebnis, WEB, "routes");
});

for (const [fall, liste, feld] of [
  ["Header-value ist kein Text", "kopfzeilen", "value"],
  ["Routen-destination ist kein Text", "routen", "destination"],
]) {
  test(`S14b: statische Seite, ${fall} in der Antwort von Render: Exit 2`, async () => {
    const stand = seitenStand((seite, inhalt) => Object.assign(inhalt[liste][seite.id][0], { [feld]: null }));
    const ergebnis = await abgleich({ datei: seitenDatei(), stand });
    assertExit(ergebnis, UNVOLLSTAENDIG, "ein Feld eines Headers oder einer Route, das kein Text ist, macht die Antwort unvollständig");
  });
}

test("S14a: statische Seite, buildCommand ist bei Render ein leerer Text: ein Wert, kein Abbruch, Exit 1 mit buildCommand", async () => {
  const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand((seite) => Object.assign(seite.serviceDetails, { buildCommand: "" })) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein leerer Baubefehl bei Render ist ein Wert und weicht vom Baubefehl der Datei ab");
  assertUnterschied(ergebnis, WEB, "buildCommand");
});

test("S14a: statische Seite, rootDir ist bei Render ein leerer Text: ein Wert, Exit 0", async () => {
  const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand((seite) => Object.assign(seite, { rootDir: "" })) });
  assertExit(ergebnis, GLEICH, "ein leerer Wurzelordner bei Render ist ein gültiger Wert und entspricht der Datei ohne rootDir");
  assertKeinUnterschied(ergebnis, WEB, "rootDir");
});

const WEITERLEITUNG_WURZEL = { type: "redirect", source: "/app", destination: "/neu" };
const wurzelUndPlatzhalter = () => [{ ...WEITERLEITUNG_WURZEL }, { ...SEITEN_ROUTE }];

test("S14: Redirect /app und Rewrite /app/* in der Datei vertauscht: Exit 1, routes genannt", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: wurzelUndPlatzhalter().reverse() }));
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: wurzelUndPlatzhalter() }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNTERSCHIEDE, "/app/* trifft auch /app; vertauscht ändert sich, welche Route zuerst greift");
  assertUnterschied(ergebnis, WEB, "routes");
  assertVerborgen(ergebnis, WEITERLEITUNG_WURZEL.destination, SEITEN_ROUTE.destination);
});

test("S14: Redirect /app und Rewrite /app/* in derselben Reihenfolge: Exit 0", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: wurzelUndPlatzhalter() }));
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: wurzelUndPlatzhalter() }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "überschneidende Routen in derselben Reihenfolge sind kein Unterschied");
  assertKeinUnterschied(ergebnis, WEB, "routes");
});

test(`1e: zwei Lesekopien ${LESEKOPIE} unter derselben Hauptdatenbank bei Render: Exit 2, doppelt bei Render`, async () => {
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(HAUPTDATENBANK), readReplicas: [{ name: LESEKOPIE }] }] }));
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const ersteKopie = lesekopieAmRender(LESEKOPIE, haupt);
  const zweiteKopie = { ...lesekopieAmRender(LESEKOPIE, haupt), id: "dpg-zweite-kopie" };
  const ergebnis = await abgleich({ datei, stand: datenbankenBeiRender(haupt, ersteKopie, zweiteKopie) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "zwei Lesekopien gleichen Namens sind nicht eindeutig");
  assert.ok(zeileMit(ergebnis, LESEKOPIE, DOPPELT), `${LESEKOPIE} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
});

const SPEICHER_STANDARD_PLAN = "starter";
const STANDARD_REGION = "oregon";
const ANDERE_REGION = "virginia";
const speicherOhne = (feld) => dateiMit((inhalt) => {
  const eintrag = speicherEintrag("keyvalue");
  Reflect.deleteProperty(eintrag, feld);
  inhalt.services.push(eintrag);
});

for (const [feld, standard, anders] of [
  ["plan", SPEICHER_STANDARD_PLAN, "standard"],
  ["region", STANDARD_REGION, ANDERE_REGION],
]) {
  test(`1b/2c: Key-Value-Speicher ohne ${feld} in der Datei, Render zeigt den Standard ${standard}: Exit 0`, async () => {
    const ergebnis = await abgleich({ datei: speicherOhne(feld), stand: speicherStand({ [feld]: standard }) });
    assertExit(ergebnis, GLEICH, `fehlt ${feld} in der Datei, gilt der Blueprint-Standard ${standard} als gleich`);
    assertKeinUnterschied(ergebnis, HERMES_SPEICHER, feld);
  });

  test(`1b/2c: Key-Value-Speicher ohne ${feld} in der Datei, Render zeigt ${anders}: Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: speicherOhne(feld), stand: speicherStand({ [feld]: anders }) });
    assertExit(ergebnis, UNTERSCHIEDE, `ein anderer Wert als der Standard ist ein Unterschied, auch wenn die Datei ${feld} weglässt`);
    assertUnterschied(ergebnis, HERMES_SPEICHER, feld);
    assertVerborgen(ergebnis, anders);
  });
}

test(`1b/2b: Datenbank ohne region in der Datei, Render zeigt den Standard ${STANDARD_REGION}: Exit 0`, async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { region: STANDARD_REGION }));
  const ergebnis = await abgleich({ datei: datenbankOhne("region"), stand });
  assertExit(ergebnis, GLEICH, `fehlt region in der Datei, gilt der Blueprint-Standard ${STANDARD_REGION} als gleich`);
  assertKeinUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "region");
});

test(`1b/2b: Datenbank ohne region in der Datei, Render zeigt ${ANDERE_REGION}: Exit 1, region genannt`, async () => {
  const stand = datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { region: ANDERE_REGION }));
  const ergebnis = await abgleich({ datei: datenbankOhne("region"), stand });
  assertExit(ergebnis, UNTERSCHIEDE, "eine andere Region als der Standard ist ein Unterschied, auch wenn die Datei region weglässt");
  assertUnterschied(ergebnis, DATENBANK_OHNE_HERMES, "region");
  assertVerborgen(ergebnis, ANDERE_REGION);
});

test("S10: GET /postgres mit einem Eintrag ohne id, nicht in der Datei: Exit 2", async () => {
  const ohneKennung = datenbankAmRender(FREMDE_DATENBANK);
  Reflect.deleteProperty(ohneKennung, "id");
  const ergebnis = await abgleich({ stand: datenbankenBeiRender(ohneKennung) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein Eintrag ohne Kennung ist nicht vollständig lesbar, nie „kein Unterschied“");
});

const NICHT_EINDEUTIG = "nicht eindeutig";
const GLEICHE_PRIORITAET = 0;

for (const [fall, prioritaet] of [
  ["ohne priority", undefined],
  ["mit priority als Text", "1"],
]) {
  test(`S10/2a: statische Seite, Route ${fall} in der Antwort von Render: Exit 2`, async () => {
    const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen[seite.id][0], { priority: prioritaet }));
    const ergebnis = await abgleich({ datei: seitenDatei(), stand });
    assertExit(ergebnis, UNVOLLSTAENDIG, "ohne ganzzahlige priority ist die Reihenfolge der Routen bei Render nicht lesbar");
    assert.ok(!/Keine Unterschiede/i.test(ergebnis.text), `der Lauf meldet nicht „keine Unterschiede“:\n${ergebnis.text}`);
  });
}

test(`2a: statische Seite, überschneidende Routen (/alt/* und /*) mit gleicher priority bei Render: Exit 2, „${NICHT_EINDEUTIG}“`, async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: ueberschneidendeRouten() }));
  const gleichrangig = () => ueberschneidendeRouten().map((route) => ({ ...route, priority: GLEICHE_PRIORITAET }));
  const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: gleichrangig() }));
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "bei gleicher priority überschneidender Routen ist nicht entscheidbar, welche zuerst greift");
  assert.ok(ergebnis.text.includes(NICHT_EINDEUTIG), `die Ausgabe nennt den Stand „${NICHT_EINDEUTIG}“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, SEITEN_WEITERLEITUNG.destination, ROUTE_ALLES.destination);
});

test(`2a: statische Seite, unabhängige Routen (/app/* und /alt/*) mit gleicher priority bei Render: Exit 2, „${NICHT_EINDEUTIG}“`, async () => {
  const stand = seitenStand((seite, inhalt) => {
    for (const route of inhalt.routen[seite.id]) Object.assign(route, { priority: GLEICHE_PRIORITAET });
  });
  const ergebnis = await abgleich({ datei: seitenDatei(), stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "gleiche priority zweier Routen macht die Folge bei Render nicht eindeutig, auch ohne überschneidende Quellen");
  assert.ok(ergebnis.text.includes(NICHT_EINDEUTIG), `die Ausgabe nennt den Stand „${NICHT_EINDEUTIG}“:\n${ergebnis.text}`);
  assert.ok(!/Keine Unterschiede/i.test(ergebnis.text), `der Lauf meldet nicht „keine Unterschiede“:\n${ergebnis.text}`);
});

const WEITERLEITUNG_ORDNER = { type: "redirect", source: "/app/", destination: "/neu/" };

for (const [fall, routen] of [
  ["/app und /app/", () => [{ ...WEITERLEITUNG_WURZEL }, { ...WEITERLEITUNG_ORDNER }]],
  ["/app/* und /alt/*", () => [{ ...SEITEN_ROUTE }, { ...SEITEN_WEITERLEITUNG }]],
]) {
  test(`S14/2a: Routen ${fall} in der Datei vertauscht: Exit 1, routes genannt`, async () => {
    const datei = seitenDatei((seite) => Object.assign(seite, { routes: routen().reverse() }));
    const stand = seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: routen() }));
    const ergebnis = await abgleich({ datei, stand });
    assertExit(ergebnis, UNTERSCHIEDE, "Routen werden als feste Folge verglichen, auch wenn sich ihre Quellen nicht überschneiden");
    assertUnterschied(ergebnis, WEB, "routes");
  });
}

const VORLAGE_DIENSTE = "/services";
const VORLAGE_ROUTEN = "/services/{serviceId}/routes";
const VORLAGE_HEADER = "/services/{serviceId}/headers";
const VORLAGE_VARIABLEN = "/services/{serviceId}/env-vars";
const VORLAGE_DATENBANKEN = "/postgres";
const VORLAGE_SPEICHER = "/key-value";
const FEHLT = "fehlt";
const TYP = "Typ";

const seitenOhne = (feld) => ({ datei: seitenDatei(), stand: seitenStand((seite) => Reflect.deleteProperty(seite.serviceDetails, feld)) });
const routeMit = (werte) => ({ datei: seitenDatei(), stand: seitenStand((seite, inhalt) => Object.assign(inhalt.routen[seite.id][0], werte)) });
const datenbankAntwortOhne = (feld) => {
  const datenbank = datenbankAmRender(DATENBANK_OHNE_HERMES);
  Reflect.deleteProperty(datenbank, feld);
  return { datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: datenbankenBeiRender(datenbank) };
};
const speicherAntwortOhne = (feld) => ({ datei: speicherInDatei("keyvalue"), stand: speicherStand({ [feld]: undefined }) });
const variableOhneNamen = {
  stoerung: { trifft: (url) => url.pathname.endsWith("/env-vars"), status: 200, text: JSON.stringify([{ envVar: { value: RENDER_ABGLEICH_GEHEIMER_WERT }, cursor: "cur0" }]) },
};
const ipEintragOhneBeschreibung = {
  datei: mitDatenbank(DATENBANK_OHNE_HERMES),
  stand: datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, { ipAllowList: [{ cidrBlock: IP_FREIGABE.cidrBlock }] })),
};
const platteOhneGroesse = {
  datei: dateiMit((inhalt) => Object.assign(agentInDatei(inhalt), { disk: { ...PLATTE_IN_DATEI } })),
  stand: standMit(details("disk", { id: "dsk-abgleich", ...PLATTE_IN_DATEI })),
};

const SCHEMA_VERLETZT = [
  ["Dienst ohne rootDir", VORLAGE_DIENSTE, "rootDir", FEHLT, { stand: standMit(ohneOben("rootDir")) }],
  ["Dienst ohne autoDeploy", VORLAGE_DIENSTE, "autoDeploy", FEHLT, { stand: standMit(ohneOben("autoDeploy")) }],
  ["Dienst ohne serviceDetails", VORLAGE_DIENSTE, "serviceDetails", FEHLT, { stand: standMit(ohneOben("serviceDetails")) }],
  ...["plan", "region", "numInstances", "runtime", "envSpecificDetails", "healthCheckPath"].map((feld) => [
    `Web-Dienst ohne ${feld}`, VORLAGE_DIENSTE, feld, FEHLT, { stand: standMit(ohneDetail(feld)) },
  ]),
  ["Platte ohne sizeGB", VORLAGE_DIENSTE, "sizeGB", FEHLT, platteOhneGroesse],
  ["statische Seite ohne buildCommand", VORLAGE_DIENSTE, "buildCommand", FEHLT, seitenOhne("buildCommand")],
  ["statische Seite ohne publishPath", VORLAGE_DIENSTE, "publishPath", FEHLT, seitenOhne("publishPath")],
  ["Route ohne priority", VORLAGE_ROUTEN, "priority", FEHLT, routeMit({ priority: undefined })],
  ["Route mit priority als Text", VORLAGE_ROUTEN, "priority", TYP, routeMit({ priority: "1" })],
  ["Header mit value null", VORLAGE_HEADER, "value", TYP, { datei: seitenDatei(), stand: seitenStand((seite, inhalt) => Object.assign(inhalt.kopfzeilen[seite.id][0], { value: null })) }],
  ["Variable ohne key", VORLAGE_VARIABLEN, "key", FEHLT, variableOhneNamen],
  ...["ipAllowList", "readReplicas", "highAvailabilityEnabled"].map((feld) => [
    `Datenbank ohne ${feld}`, VORLAGE_DATENBANKEN, feld, FEHLT, datenbankAntwortOhne(feld),
  ]),
  ...["plan", "region", "options", "ipAllowList"].map((feld) => [
    `Key-Value-Speicher ohne ${feld}`, VORLAGE_SPEICHER, feld, FEHLT, speicherAntwortOhne(feld),
  ]),
  ["Eintrag einer IP-Liste ohne description", VORLAGE_DATENBANKEN, "description", FEHLT, ipEintragOhneBeschreibung],
];

function assertSchemaMeldung(ergebnis, { vorlage, feld, art }) {
  const alsWort = new RegExp(String.raw`(?<![\w])${feld}(?![\w])`);
  const zeilen = ergebnis.text.split("\n");
  assert.ok(
    zeilen.some((zeile) => zeile.includes(vorlage) && alsWort.test(zeile) && zeile.includes(art)),
    `eine Meldung nennt Pfadvorlage ${vorlage}, Feld ${feld} und „${art}“:\n${ergebnis.text}`,
  );
}

for (const [fall, vorlage, feld, art, eingabe] of SCHEMA_VERLETZT) {
  test(`S10a: ${fall} in der Antwort von Render widerspricht dem Schema: Exit 2, Meldung mit ${vorlage} und ${feld}, kein Wert, kein Einzelpfad`, async () => {
    const ergebnis = await abgleich(eingabe);
    assertExit(ergebnis, UNVOLLSTAENDIG, `eine Antwort gegen das Schema der Render-API (${fall}) endet mit Exit 2`);
    assertSchemaMeldung(ergebnis, { vorlage, feld, art });
    assert.ok(!/Keine Unterschiede/i.test(ergebnis.text), `der Lauf meldet nicht „keine Unterschiede“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT, SEITEN_KOPF_RICHTLINIE.value, "claude-haiku-4-5");
    assertKeinEinzelpfad(ergebnis);
    assertNurGet(ergebnis);
  });
}

test("S10a: Wert einer Variablen außerhalb der Liste hat bei Render den falschen Typ: Exit 2, der Wert steht nicht im Text", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ ANTHROPIC_API_KEY: { geheim: RENDER_ABGLEICH_GEHEIMER_WERT } }) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein Wert, der laut Schema kein Text ist, macht die Antwort ungültig, auch bei einem Namen außerhalb der Liste");
  assertSchemaMeldung(ergebnis, { vorlage: VORLAGE_VARIABLEN, feld: "value", art: TYP });
  assertVerborgen(ergebnis);
});

test("S10c: Variable mit leerem Namen bei Render: kein Abbruch, Exit 1 als Variable, die nicht in der Datei steht", async () => {
  const ergebnis = await abgleich({ stand: renderVariablen({ "": RENDER_ABGLEICH_GEHEIMER_WERT }) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein leerer Text ist ein gültiger Name; die Variable fehlt in der Datei");
  assert.ok(zeileMit(ergebnis, AGENT, "fehlt in der Datei"), `die Ausgabe nennt bei ${AGENT} eine Variable, die in der Datei fehlt:\n${ergebnis.text}`);
  assertVerborgen(ergebnis);
});

for (const [fall, feld, renderOhne, dateiAnders] of [
  ["branch", "branch", (seite) => Reflect.deleteProperty(seite, "branch"), (seite) => Object.assign(seite, { branch: "nebenzweig-abgleich" })],
  ["previews", "previews", SEITEN_FELDER_FEHLEND[0][1], (seite) => Object.assign(seite, { previews: { generation: "automatic" } })],
  ["renderSubdomainPolicy", "renderSubdomainPolicy", SEITEN_FELDER_FEHLEND[1][1], (seite) => Object.assign(seite, { renderSubdomainPolicy: "disabled" })],
]) {
  test(`S10b: statische Seite ohne ${fall} in der Antwort von Render, die Datei lässt das Feld weg: Exit 0`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(), stand: seitenStand(renderOhne) });
    assertExit(ergebnis, GLEICH, `${feld} ist im Schema optional; fehlt es, gilt auf beiden Seiten der Standard`);
    assertKeinUnterschied(ergebnis, WEB, feld);
  });

  test(`S10b: statische Seite ohne ${fall} in der Antwort von Render, die Datei nennt einen anderen Wert als den Standard: Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: seitenDatei(dateiAnders), stand: seitenStand(renderOhne) });
    assertExit(ergebnis, UNTERSCHIEDE, `fehlt ${feld} bei Render, gilt dort der Standard, und ein anderer Wert in der Datei ist ein Unterschied`);
    assertUnterschied(ergebnis, WEB, feld);
    assertVerborgen(ergebnis, "nebenzweig-abgleich");
  });
}

const FREMDE_HAUPTDATENBANK = "kunden-db";
const FREMDE_KOPIE_MIT_HERMES = "hermes-lesekopie";
const KOPIE_MIT_HAUPTNAMEN = "hermes-archiv-db";
const mitKopieInDatei = (kopie = LESEKOPIE) => dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(HAUPTDATENBANK), readReplicas: [{ name: kopie }] }] }));

test("S16: die Datenbanken werden mit includeReplicas=false gelesen", async () => {
  const ergebnis = await abgleich({ datei: mitDatenbank(DATENBANK_OHNE_HERMES), stand: datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES)) });
  assertExit(ergebnis, GLEICH, "eine gleiche Datenbank ist kein Unterschied");
  const liste = ergebnis.aufrufe.filter(({ pfad }) => pfad === "/postgres");
  assert.ok(liste.length > 0 && liste.every(({ abfrage }) => abfrage.get("includeReplicas") === "false"), "die Abfrage der Datenbanken trägt includeReplicas=false");
  assertKeinEinzelpfad(ergebnis);
});

test("S16: die Datei nennt eine Lesekopie, die Hauptdatenbank hat bei Render keine: Exit 1, readReplicas genannt", async () => {
  const ergebnis = await abgleich({ datei: mitKopieInDatei(), stand: datenbankenBeiRender(datenbankAmRender(HAUPTDATENBANK)) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Lesekopie nur in der Datei ist ein Unterschied an der Hauptdatenbank");
  assertUnterschied(ergebnis, HAUPTDATENBANK, "readReplicas");
});

test(`S16: fremde Hauptdatenbank ${FREMDE_HAUPTDATENBANK} (nicht in der Datei) führt die Kopie ${FREMDE_KOPIE_MIT_HERMES}: Exit 1, nur bei Render, nicht in der Datei`, async () => {
  const fremd = datenbankAmRender(FREMDE_HAUPTDATENBANK);
  const kopie = lesekopieAmRender(FREMDE_KOPIE_MIT_HERMES, fremd);
  const ergebnis = await abgleich({ stand: datenbankenBeiRender(fremd, kopie) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Hermes-Lesekopie unter einer fremden Hauptdatenbank, die die Datei nirgends nennt, ist ein Unterschied");
  assert.ok(zeileMit(ergebnis, `${FREMDE_KOPIE_MIT_HERMES}: nur bei Render, nicht in der Datei`), `die Ausgabe nennt „${FREMDE_KOPIE_MIT_HERMES}: nur bei Render, nicht in der Datei“:\n${ergebnis.text}`);
  assert.ok(!ergebnis.text.includes(FREMDE_HAUPTDATENBANK), `die fremde Hauptdatenbank erscheint nur als Anzahl:\n${ergebnis.text}`);
  assertKeinEinzelpfad(ergebnis);
});

test(`1e: Kopien ${LESEKOPIE} unter zwei verschiedenen Hauptdatenbanken bei Render: Exit 2, doppelt bei Render`, async () => {
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const fremd = datenbankAmRender(FREMDE_HAUPTDATENBANK);
  const ersteKopie = lesekopieAmRender(LESEKOPIE, haupt);
  const zweiteKopie = { ...lesekopieAmRender(LESEKOPIE, fremd), id: "dpg-zweite-kopie" };
  fremd.readReplicas[0].id = zweiteKopie.id;
  const ergebnis = await abgleich({ datei: mitKopieInDatei(), stand: datenbankenBeiRender(haupt, fremd, ersteKopie, zweiteKopie) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "zwei Lesekopien gleichen Hermes-Namens sind nicht eindeutig, auch unter verschiedenen Hauptdatenbanken");
  assert.ok(zeileMit(ergebnis, LESEKOPIE, DOPPELT), `${LESEKOPIE} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
});

test(`1e: eine Lesekopie trägt den Namen der Hauptdatenbank ${KOPIE_MIT_HAUPTNAMEN}: Exit 2, doppelt bei Render`, async () => {
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const kopie = lesekopieAmRender(KOPIE_MIT_HAUPTNAMEN, haupt);
  const zweite = datenbankAmRender(KOPIE_MIT_HAUPTNAMEN, { id: "dpg-archiv-haupt" });
  const ergebnis = await abgleich({ datei: mitDatenbank(HAUPTDATENBANK), stand: datenbankenBeiRender(haupt, kopie, zweite) });
  assertExit(ergebnis, UNVOLLSTAENDIG, "Namen von Hauptdatenbanken und Lesekopien zählen zusammen; derselbe Name zweimal ist nicht eindeutig");
  assert.ok(zeileMit(ergebnis, KOPIE_MIT_HAUPTNAMEN, DOPPELT), `${KOPIE_MIT_HAUPTNAMEN} steht als „${DOPPELT}“ da:\n${ergebnis.text}`);
});

test("S16: GET /postgres liefert trotz includeReplicas=false einen Eintrag mit role replica: Exit 2, nie „keine Unterschiede“", async () => {
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const kopie = lesekopieAmRender(LESEKOPIE, haupt);
  const stand = datenbankenBeiRender(haupt, kopie);
  stand.kopienTrotzIncludeReplicas = true;
  const ergebnis = await abgleich({ datei: mitKopieInDatei(), stand });
  assertExit(ergebnis, UNVOLLSTAENDIG, "eine Antwort mit Lesekopie trotz includeReplicas=false ist nicht wie angefragt");
  assert.ok(!/Keine Unterschiede/i.test(ergebnis.text), `der Lauf meldet nicht „keine Unterschiede“:\n${ergebnis.text}`);
});

for (const [fall, dateiAendern, dateiZeile] of [
  ["Datei ohne ipAllowList", (eintrag) => Reflect.deleteProperty(eintrag, "ipAllowList"), IP_LISTE_FEHLT_IN_DATEI],
  ["Datei mit derselben Adresse", (eintrag) => Object.assign(eintrag, { ipAllowList: [{ ...IP_FREIGABE_IN_DATEI }] }), IP_LISTE_EINGESCHRAENKT_IN_DATEI],
]) {
  test(`S18b: Key-Value-Speicher, Render eingeschränkt und ${fall}: Exit 1, „${dateiZeile}“ und „${IP_LISTE_BEI_RENDER_EINGESCHRAENKT}“`, async () => {
    const datei = dateiMit((inhalt) => {
      const eintrag = speicherEintrag("keyvalue");
      dateiAendern(eintrag);
      inhalt.services.push(eintrag);
    });
    const ergebnis = await abgleich({ datei, stand: speicherStand({ ipAllowList: [{ ...IP_FREIGABE }] }) });
    assertExit(ergebnis, UNTERSCHIEDE, "Datei und Render werden für die IP-Freigabeliste getrennt beurteilt");
    assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, dateiZeile), `die Ausgabe nennt ${HERMES_SPEICHER} mit „${dateiZeile}“:\n${ergebnis.text}`);
    assert.ok(zeileMit(ergebnis, HERMES_SPEICHER, IP_LISTE_BEI_RENDER_EINGESCHRAENKT), `die Klasse bei Render wird immer bestimmt, die Ausgabe nennt auch „${IP_LISTE_BEI_RENDER_EINGESCHRAENKT}“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT);
  });
}

for (const [fall, ziel, dateiMitListe, standDazu] of [
  [
    "Web-Dienst",
    AGENT,
    (ipAllowList) => dateiMit((inhalt) => Object.assign(agentInDatei(inhalt), { ipAllowList })),
    () => renderStand(GEHEIM),
  ],
  [
    "statische Seite",
    WEB,
    (ipAllowList) => seitenDatei((seite) => Object.assign(seite, { ipAllowList })),
    () => seitenStand(),
  ],
]) {
  test(`${fall} mit einer Adresse in ipAllowList in der Datei: Exit 1, „${IP_LISTE_IN_DATEI}“, keine Adresse im Text`, async () => {
    const ergebnis = await abgleich({ datei: dateiMitListe([{ ...IP_FREIGABE_IN_DATEI }]), stand: standDazu() });
    assertExit(ergebnis, UNTERSCHIEDE, "eine Adresse steht nie in der Datei, auch nicht bei einem Dienst");
    assert.ok(zeileMit(ergebnis, `${ziel}: ${IP_LISTE_IN_DATEI}`), `die Ausgabe nennt „${ziel}: ${IP_LISTE_IN_DATEI}“:\n${ergebnis.text}`);
    assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT);
  });
}

const datenbankMit = (werte) => dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(DATENBANK_OHNE_HERMES), ...werte }] }));
const speicherMitPersistenz = (persistenceMode) => speicherStand({ options: { maxmemoryPolicy: MAXMEMORY_RENDER, persistenceMode } });
const datenbankStand = (werte) => datenbankenBeiRender(datenbankAmRender(DATENBANK_OHNE_HERMES, werte));

for (const { feld, ziel, dateiOhne, dateiGenannt, renderGleich, renderAnders } of [
  {
    feld: "persistenceMode",
    ziel: HERMES_SPEICHER,
    dateiOhne: () => speicherInDatei("keyvalue"),
    dateiGenannt: () => speicherInDatei("keyvalue", { persistenceMode: "journal-snapshot" }),
    renderGleich: () => speicherMitPersistenz("journal_snapshot"),
    renderAnders: () => speicherMitPersistenz("off"),
  },
  {
    feld: "connectionPool",
    ziel: DATENBANK_OHNE_HERMES,
    dateiOhne: () => datenbankMit({}),
    dateiGenannt: () => datenbankMit({ connectionPool: "pgbouncer" }),
    renderGleich: () => datenbankStand({ connectionPool: "pgbouncer" }),
    renderAnders: () => datenbankStand({ connectionPool: "none" }),
  },
  {
    feld: "storageAutoscalingEnabled",
    ziel: DATENBANK_OHNE_HERMES,
    dateiOhne: () => datenbankMit({}),
    dateiGenannt: () => datenbankMit({ storageAutoscalingEnabled: true }),
    renderGleich: () => datenbankStand({ diskAutoscalingEnabled: true }),
    renderAnders: () => datenbankStand({ diskAutoscalingEnabled: false }),
  },
]) {
  test(`${feld} in der Datei wie bei Render: Exit 0`, async () => {
    const ergebnis = await abgleich({ datei: dateiGenannt(), stand: renderGleich() });
    assertExit(ergebnis, GLEICH, `gleiches ${feld} ist kein Unterschied`);
    assertKeinUnterschied(ergebnis, ziel, feld);
  });

  test(`${feld} in der Datei anders als bei Render: Exit 1, ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ datei: dateiGenannt(), stand: renderAnders() });
    assertExit(ergebnis, UNTERSCHIEDE, `ein anderes ${feld} würde beim Verknüpfen geändert und ist ein Unterschied`);
    assertUnterschied(ergebnis, ziel, feld);
  });

  test(`${feld} fehlt in der Datei: nicht verglichen, Exit 0, gleich was Render zeigt`, async () => {
    for (const stand of [renderGleich(), renderAnders()]) {
      const ergebnis = await abgleich({ datei: dateiOhne(), stand });
      assertExit(ergebnis, GLEICH, `ohne ${feld} in der Datei behält Render den bestehenden Wert`);
      assertKeinUnterschied(ergebnis, ziel, feld);
    }
  });
}

test("persistenceMode in der Datei, Render liefert das optionale Feld nicht: Exit 1, persistenceMode genannt", async () => {
  const datei = speicherInDatei("keyvalue", { persistenceMode: "journal-snapshot" });
  const ergebnis = await abgleich({ datei, stand: speicherMitPersistenz(undefined) });
  assertExit(ergebnis, UNTERSCHIEDE, "ein Wert der Datei, den Render nicht zeigt, ist ein Unterschied, kein Abbruch");
  assertUnterschied(ergebnis, HERMES_SPEICHER, "persistenceMode");
});

const ARCHIV_DATENBANK = "hermes-archiv";
const dateiMitDatenbanken = (...eintraege) => dateiMit((inhalt) => Object.assign(inhalt, {
  databases: eintraege.map(([name, ...kopien]) => ({ ...datenbankInDatei(name), readReplicas: kopien.map((kopie) => ({ name: kopie })) })),
}));

for (const [fall, name, datei] of [
  ["dieselbe Kopie unter zwei Hauptdatenbanken", LESEKOPIE, dateiMitDatenbanken([HAUPTDATENBANK, LESEKOPIE], [ARCHIV_DATENBANK, LESEKOPIE])],
  ["dieselbe Kopie zweimal unter einer Hauptdatenbank", LESEKOPIE, dateiMitDatenbanken([HAUPTDATENBANK, LESEKOPIE, LESEKOPIE])],
  ["eine Kopie mit dem Namen einer Hauptdatenbank", ARCHIV_DATENBANK, dateiMitDatenbanken([HAUPTDATENBANK, ARCHIV_DATENBANK], [ARCHIV_DATENBANK])],
  ["zwei Hauptdatenbanken gleichen Namens", HAUPTDATENBANK, dateiMitDatenbanken([HAUPTDATENBANK], [HAUPTDATENBANK])],
]) {
  test(`1e: ${fall} in der Datei: Exit 2, „${name}: ${DOPPELT_IN_DATEI}“`, async () => {
    const haupt = datenbankAmRender(HAUPTDATENBANK);
    const kopie = lesekopieAmRender(LESEKOPIE, haupt);
    const stand = datenbankenBeiRender(haupt, kopie, datenbankAmRender(ARCHIV_DATENBANK));
    const ergebnis = await abgleich({ datei, stand });
    assertExit(ergebnis, UNVOLLSTAENDIG, "ein doppelter Datenbankname in der Datei ist nicht eindeutig; Kopien und Hauptdatenbanken zählen zusammen");
    assert.ok(zeileMit(ergebnis, `${name}: ${DOPPELT_IN_DATEI}`), `die Ausgabe nennt „${name}: ${DOPPELT_IN_DATEI}“:\n${ergebnis.text}`);
  });
}

const ROUTE_ZUERST = { ...SEITEN_WEITERLEITUNG, priority: 1 };
const ROUTE_DANACH = { ...ROUTE_ALLES, priority: 2 };
const routenGegenListenfolge = () => seitenStand((seite, inhalt) => Object.assign(inhalt.routen, { [seite.id]: [{ ...ROUTE_DANACH }, { ...ROUTE_ZUERST }] }));

test("S14/2a: Render liefert Routen in anderer Listenreihenfolge als priority, die Datei folgt priority: Exit 0", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: [{ ...SEITEN_WEITERLEITUNG }, { ...ROUTE_ALLES }] }));
  const ergebnis = await abgleich({ datei, stand: routenGegenListenfolge() });
  assertExit(ergebnis, GLEICH, "bei Render zählt priority, nicht die Stelle in der Antwort");
  assertKeinUnterschied(ergebnis, WEB, "routes");
});

test("S14/2a: Render liefert Routen in anderer Listenreihenfolge als priority, die Datei folgt der Listenreihenfolge: Exit 1, routes genannt", async () => {
  const datei = seitenDatei((seite) => Object.assign(seite, { routes: [{ ...ROUTE_ALLES }, { ...SEITEN_WEITERLEITUNG }] }));
  const ergebnis = await abgleich({ datei, stand: routenGegenListenfolge() });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Datei, die nur zur Stelle in der Antwort passt, ändert beim Verknüpfen die Reihenfolge der Routen");
  assertUnterschied(ergebnis, WEB, "routes");
});

test(`envVarGroups in der Datei: Exit 1, „envVarGroups: ${GRUPPE}: in der Datei“, kein Wert im Text`, async () => {
  const envVarGroups = [{ name: GRUPPE, envVars: [{ key: "ANTHROPIC_API_KEY", value: RENDER_ABGLEICH_GEHEIMER_WERT }] }];
  const ergebnis = await abgleich({ datei: dateiMit((inhalt) => Object.assign(inhalt, { envVarGroups })) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Umgebungsgruppe mit eigenen Werten in der Datei ist ein Unterschied");
  assert.ok(zeileMit(ergebnis, `envVarGroups: ${GRUPPE}: in der Datei`), `die Ausgabe nennt „envVarGroups: ${GRUPPE}: in der Datei“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis);
});

const SEITEN_DOMAIN = "www.abgleich-seite.example";
const seiteMitDomainInDatei = () => seitenDatei((seite) => Object.assign(seite, { domains: [SEITEN_DOMAIN] }));
const seiteMitDomainBeiRender = () => seitenStand((seite, inhalt) => Object.assign(inhalt.domains, { [seite.id]: [SEITEN_DOMAIN] }));

test("2a: statische Seite mit gleicher eigener Domain in Datei und bei Render: Exit 0", async () => {
  const ergebnis = await abgleich({ datei: seiteMitDomainInDatei(), stand: seiteMitDomainBeiRender() });
  assertExit(ergebnis, GLEICH, "dieselbe eigene Domain auf beiden Seiten ist kein Unterschied");
  assertKeinUnterschied(ergebnis, WEB, "domains");
});

for (const [fall, datei, stand] of [
  ["nur bei Render", seitenDatei, seiteMitDomainBeiRender],
  ["nur in der Datei", seiteMitDomainInDatei, seitenStand],
]) {
  test(`2a: statische Seite mit eigener Domain ${fall}: Exit 1, domains genannt`, async () => {
    const ergebnis = await abgleich({ datei: datei(), stand: stand() });
    assertExit(ergebnis, UNTERSCHIEDE, `eine eigene Domain ${fall} ist auch bei einer statischen Seite ein Unterschied`);
    assertUnterschied(ergebnis, WEB, "domains");
    assertVerborgen(ergebnis, SEITEN_DOMAIN);
  });
}

const UEBERHOLT_IN_DATEI = "überholte Variable in der Datei";
const GEHEIMNIS_IN_DATEI = { key: "ANTHROPIC_API_KEY", value: RENDER_ABGLEICH_GEHEIMER_WERT };
const cronMitVariable = (eintrag) => dateiMit((inhalt) => inhalt.services.push({ ...cronInDatei(), envVars: [eintrag] }));

function assertZeilen(ergebnis, ...zeilen) {
  for (const zeile of zeilen) assert.ok(ergebnis.unterschiede.includes(zeile), `die Ausgabe nennt „${zeile}“:\n${ergebnis.text}`);
}

test("1c: Cron-Job in Datei und bei Render, Variable auf sync: false: Exit 0", async () => {
  const ergebnis = await abgleich({ datei: cronMitVariable({ key: "ANTHROPIC_API_KEY", sync: false }), stand: cronBeiRender(CRON) });
  assertExit(ergebnis, GLEICH, "ein Name ohne Wert ist auch bei einem Cron-Job erlaubt");
});

for (const [regel, eintrag, art] of [
  ["1c: Name außerhalb der Liste mit value", GEHEIMNIS_IN_DATEI, WERT_NICHT_OEFFENTLICH],
  ["1f: überholte Variable", { key: "MAX_BUDGET_EUR", sync: false }, UEBERHOLT_IN_DATEI],
]) {
  test(`${regel} bei einem Cron-Job in der Datei, Render hat den Cron-Job: Exit 1, „${art}“, kein Wert im Text`, async () => {
    const ergebnis = await abgleich({ datei: cronMitVariable(eintrag), stand: cronBeiRender(CRON) });
    assertExit(ergebnis, UNTERSCHIEDE, "die Regeln für Variablen der Datei gelten für jede Art von Dienst");
    assertZeilen(ergebnis, `${CRON}: ${eintrag.key}: ${art}`);
    assertVerborgen(ergebnis);
  });
}

test(`1g: Lesekopie mit einer Adresse in ipAllowList in der Datei: Exit 1, „${LESEKOPIE}: ${IP_LISTE_IN_DATEI}“, keine Adresse im Text`, async () => {
  const kopieInDatei = { name: LESEKOPIE, ipAllowList: [{ ...IP_FREIGABE_IN_DATEI }] };
  const datei = dateiMit((inhalt) => Object.assign(inhalt, { databases: [{ ...datenbankInDatei(HAUPTDATENBANK), readReplicas: [kopieInDatei] }] }));
  const haupt = datenbankAmRender(HAUPTDATENBANK);
  const kopie = lesekopieAmRender(LESEKOPIE, haupt);
  const ergebnis = await abgleich({ datei, stand: datenbankenBeiRender(haupt, kopie) });
  assertExit(ergebnis, UNTERSCHIEDE, "eine Adresse steht nie in der Datei, auch nicht an einer Lesekopie");
  assertZeilen(ergebnis, `${LESEKOPIE}: ${IP_LISTE_IN_DATEI}`);
  assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT);
});

const NEUER_DIENST = "hermes-neu";
const adresseInDatei = () => [{ ...IP_FREIGABE_IN_DATEI }];
const verboteneAngaben = () => ({ envVars: [{ ...GEHEIMNIS_IN_DATEI }], ipAllowList: adresseInDatei() });
const dateiMitDienst = (dienst) => dateiMit((inhalt) => inhalt.services.push(dienst));
const ZEILEN_VERBOTENER_ANGABEN = [`${GEHEIMNIS_IN_DATEI.key}: ${WERT_NICHT_OEFFENTLICH}`, IP_LISTE_IN_DATEI];

for (const [fall, name, datei, arten] of [
  [
    "Web-Dienst mit Geheimnis und Adresse",
    NEUER_DIENST,
    () => dateiMitDienst({ type: "web", name: NEUER_DIENST, runtime: "node", plan: "starter", buildCommand: "npm ci", startCommand: "npm start", ...verboteneAngaben() }),
    ZEILEN_VERBOTENER_ANGABEN,
  ],
  [
    "statische Seite mit Geheimnis und Adresse",
    WEB,
    () => dateiMitDienst({ ...statischeSeiteInDatei(), ...verboteneAngaben() }),
    ZEILEN_VERBOTENER_ANGABEN,
  ],
  ["Cron-Job mit Geheimnis", CRON, () => cronMitVariable({ ...GEHEIMNIS_IN_DATEI }), [`${GEHEIMNIS_IN_DATEI.key}: ${WERT_NICHT_OEFFENTLICH}`]],
  ["Datenbank mit Adresse", DATENBANK_OHNE_HERMES, () => datenbankMit({ ipAllowList: adresseInDatei() }), [IP_LISTE_IN_DATEI]],
  ["Key-Value-Speicher ohne ipAllowList", HERMES_SPEICHER, () => speicherInDatei("keyvalue", { ipAllowList: undefined }), [IP_LISTE_FEHLT_IN_DATEI]],
  ["Key-Value-Speicher mit Adresse", HERMES_SPEICHER, () => speicherInDatei("keyvalue", { ipAllowList: adresseInDatei() }), [IP_LISTE_EINGESCHRAENKT_IN_DATEI]],
]) {
  test(`${fall} in der Datei, Render hat den Eintrag nicht: Exit 1, „fehlt bei Render“ und „${arten.join("“ und „")}“, kein Wert und keine Adresse im Text`, async () => {
    const ergebnis = await abgleich({ datei: datei() });
    assertExit(ergebnis, UNTERSCHIEDE, "verbotene Angaben der Datei werden auch gemeldet, wenn Render den Eintrag nicht hat");
    assertZeilen(ergebnis, `${name}: fehlt bei Render`, ...arten.map((art) => `${name}: ${art}`));
    assertVerborgen(ergebnis, ...ADRESSEN_IM_TEXT);
  });
}
