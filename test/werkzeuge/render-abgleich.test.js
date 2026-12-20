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
  WEB,
  blaupause,
  dienstAmRender,
  renderAttrappe,
  renderStand,
  webAmRender,
  webInDatei,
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
  const stand = standMit((inhalt) => Object.assign(inhalt.dienste.find((dienst) => dienst.name === ARBEITER), { type: "private_service" }));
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

test("S13: Datei ohne repo und branch, Render zeigt das Hermes-Repo auf master: Exit 0", async () => {
  const datei = blaupause();
  for (const dienst of datei.services) assert.ok(!("repo" in dienst) && !("branch" in dienst), `${dienst.name} lässt repo und branch weg wie render.yaml`);
  const ergebnis = await abgleich({ datei });
  assertExit(ergebnis, GLEICH, "fehlendes repo gilt als Hermes-Repo, fehlender branch als master");
});

test("Statische Seite mit abweichendem Header: kein Unterschied, Ausgabe nennt sie als noch nicht verglichen", async () => {
  const HEADER_IN_DATEI = "DENY";
  const HEADER_BEI_RENDER = "SAMEORIGIN";
  const datei = dateiMit((inhalt) => inhalt.services.push(webInDatei(HEADER_IN_DATEI)));
  const { dienst, header } = webAmRender(HEADER_BEI_RENDER);
  const stand = standMit((inhalt) => {
    inhalt.dienste.push(dienst);
    Object.assign(inhalt, { header: { [dienst.id]: header } });
  });
  const ergebnis = await abgleich({ datei, stand });
  assertExit(ergebnis, GLEICH, "statische Seiten werden in diesem Häppchen nicht verglichen");
  assert.ok(!nennt(ergebnis.unterschiede.filter((zeile) => !zeile.includes("noch nicht verglichen")), WEB, ["headers", "header", WEB]), `${WEB} erscheint nicht als Unterschied:\n${ergebnis.text}`);
  assert.ok(ergebnis.text.split("\n").some((zeile) => zeile.includes("noch nicht verglichen")), `die Ausgabe nennt die Zeile „noch nicht verglichen“:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, HEADER_IN_DATEI, HEADER_BEI_RENDER);
});
