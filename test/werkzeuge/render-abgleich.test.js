import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse, stringify } from "yaml";

import {
  KENNZAHLEN_PASSWORT,
  LANGE_TOKEN,
  PROBE_WERKZEUGFEHLER_EMAIL,
  PROBE_WERKZEUGFEHLER_SCHLUESSEL,
  PROBE_WERKZEUGFEHLER_TELEFON,
  RENDER_ABGLEICH_ADRESSE_MIT_ZUGANG,
  RENDER_ABGLEICH_GEHEIMER_WERT,
  RENDER_ABGLEICH_SCHLUESSEL,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { blaupause, datenbankAmRender, dienstAmRender, renderAttrappe, renderStand } from "../helpers/render-attrappe.mjs";

const WERKZEUG = fileURLToPath(new URL("../../tools/render-abgleich.mjs", import.meta.url));
const WORKFLOW = new URL("../../.github/workflows/render-abgleich.yml", import.meta.url);
const AGENT = "vodafone-agent";
const WEB = "hermes-web";
const DATENBANK = "hermes-db";
const GLEICH = 0;
const UNTERSCHIEDE = 1;
const UNVOLLSTAENDIG = 2;
const LAUF_FRIST_MS = 60_000;
const TEIL_HOECHSTENS_ZEICHEN = 3000;
const ANMERKUNGEN_HOECHSTENS = 10;
const UEBERHOLT_ABSCHNITT = "bei Render überholt";
const UEBERHOLTE_NAMEN = [
  "ELEVENLABS_INBOUND_ENABLED",
  "BUDGET_WATCHDOG_INTERVAL_MS",
  "MAX_BUDGET_EUR",
  "DEFAULT_TENANT_BUDGET_CENTS",
  "PLATFORM_SPEND_WARN_PERCENT",
  "BUDGET_MONTH_ENABLED",
  "COST_TRUING_REQUIRED_RECORD_TYPES",
];
const BEISPIEL_UMGEBUNG = [
  "RETENTION_DAYS=30",
  "STRIPE_SECRET_KEY=lokal-platzhalter",
  "SMTP_HOST=                 # z.B. smtp.zoho.eu",
  "OIDC_ISSUER=",
  "",
].join("\n");

const aufraeumen = [];
const setze = (ziel, werte) => Object.assign(ziel, werte);
const agentDetails = ({ dienste: [{ serviceDetails }] }) => serviceDetails;
const entferne = (ziel, name) => Reflect.deleteProperty(ziel, name);
const ersterDienst = (stand) => stand.dienste[0];
const zweiterDienst = (stand) => stand.dienste[1];
const ersteRoute = ({ routen }) => routen[WEB][0];
const ersteKopfzeile = ({ kopfzeilen }) => kopfzeilen[WEB][0];
const ersteDatenbank = ({ datenbanken }) => datenbanken[0];
const agentVariablen = ({ variablen }) => variablen[AGENT];
const agentDatei = ({ services }) => services[0];
const details = (aenderung) => (stand) => setze(agentDetails(stand), aenderung);
const befehle = (aenderung) => (stand) => setze(agentDetails(stand).envSpecificDetails, aenderung);
const dienst = (aenderung) => (stand) => setze(ersterDienst(stand), aenderung);
const datenbank = (aenderung) => (stand) => setze(ersteDatenbank(stand), aenderung);
const webDetails = (aenderung) => (stand) => setze(zweiterDienst(stand).serviceDetails, aenderung);
const route = (aenderung) => (stand) => setze(ersteRoute(stand), aenderung);
const kopfzeile = (aenderung) => (stand) => setze(ersteKopfzeile(stand), aenderung);

after(() => {
  for (const schritt of aufraeumen) schritt();
});

function arbeitsordner(datei) {
  const ordner = mkdtempSync(join(tmpdir(), "abgleich-"));
  aufraeumen.push(() => rmSync(ordner, { recursive: true, force: true }));
  writeFileSync(join(ordner, "render.yaml"), stringify(datei));
  writeFileSync(join(ordner, ".env.example"), BEISPIEL_UMGEBUNG);
  return ordner;
}

async function starten({ ordner, argumente = [], umgebung = {} }) {
  const lauf = spawn(process.execPath, [WERKZEUG, ...argumente], {
    cwd: ordner,
    env: { PATH: process.env.PATH, ...umgebung },
    timeout: LAUF_FRIST_MS,
  });
  const stuecke = { stdout: [], stderr: [] };
  for (const strom of ["stdout", "stderr"]) lauf[strom].on("data", (stueck) => stuecke[strom].push(stueck));
  const exit = await new Promise((fertig) => lauf.on("close", fertig));
  const text = ["stdout", "stderr"].map((strom) => Buffer.concat(stuecke[strom]).toString()).join("\n");
  return { exit, text, ...zerlegen(text) };
}

function zerlegen(text) {
  const zeilen = text.split("\n");
  const meldungen = zeilen.filter((zeile) => !zeile.startsWith("::notice") && !zeile.startsWith("::add-mask::"));
  const grenze = meldungen.findIndex((zeile) => zeile.includes(UEBERHOLT_ABSCHNITT));
  return {
    unterschiede: grenze === -1 ? meldungen : meldungen.slice(0, grenze),
    ueberholt: grenze === -1 ? [] : meldungen.slice(grenze),
  };
}

async function abgleich({ datei = blaupause(), stand = grundstand(), inActions = false, schluessel = RENDER_ABGLEICH_SCHLUESSEL, ...stoerend } = {}) {
  const render = await renderAttrappe(stand, { schluessel: RENDER_ABGLEICH_SCHLUESSEL, ...stoerend });
  aufraeumen.push(render.schliessen);
  const umgebung = { RENDER_API_URL: render.adresse };
  if (schluessel !== null) umgebung.RENDER_API_KEY = schluessel;
  if (inActions) umgebung.GITHUB_ACTIONS = "true";
  const ergebnis = await starten({ ordner: arbeitsordner(datei), umgebung });
  return { ...ergebnis, aufrufe: render.aufrufe };
}

function grundstand() {
  return renderStand(RENDER_ABGLEICH_GEHEIMER_WERT);
}

function standMit(aendern) {
  const stand = grundstand();
  aendern(stand);
  return stand;
}

function standMitVariablen(variablen) {
  return standMit((stand) => setze(agentVariablen(stand), variablen));
}

function dateiMit(aendern) {
  const datei = blaupause();
  aendern(datei);
  return datei;
}

function dateiMitVariablen(...variablen) {
  return dateiMit((datei) => agentDatei(datei).envVars.push(...variablen));
}

function nennt(zeilen, ziel, name) {
  const alsWort = new RegExp(String.raw`(?<![\w])${name}(?![\w])`);
  return zeilen.some((zeile) => zeile.includes(ziel) && alsWort.test(zeile));
}

function assertUnterschied(ergebnis, ziel, name) {
  assert.ok(
    nennt(ergebnis.unterschiede, ziel, name),
    `eine Zeile der Unterschiede nennt ${ziel} und ${name}:\n${ergebnis.text}`,
  );
}

function assertKeinUnterschied(ergebnis, ziel, name) {
  assert.ok(!nennt(ergebnis.unterschiede, ziel, name), `${name} bei ${ziel} gilt nicht als Unterschied:\n${ergebnis.text}`);
}

function assertVerborgen(ergebnis, wert) {
  assert.ok(!ergebnis.text.includes(wert), "der geheime Wert fehlt in stdout, stderr und Anmerkung");
}

function assertExit(ergebnis, erwartet, verhalten) {
  assert.equal(ergebnis.exit, erwartet, `${verhalten}:\n${ergebnis.text}`);
}

function datenEntschluesselt(text) {
  return text.replaceAll("%0D", "\r").replaceAll("%0A", "\n").replaceAll("%25", "%");
}

function entschluesselt(text) {
  return datenEntschluesselt(text.replaceAll("%3A", ":").replaceAll("%2C", ","));
}

function anmerkungenWieGithub(text) {
  return [...text.matchAll(/^::(notice|warning|error)(?: ([^\n]*?))?::([^\n]*)$/gm)].map(([, stufe, angaben = "", daten]) => {
    const felder = new Map(angaben.split(",").map((feld) => [feld.split("=")[0], entschluesselt(feld.slice(feld.indexOf("=") + 1))]));
    return {
      path: ".github",
      start_line: 1,
      end_line: 1,
      start_column: null,
      end_column: null,
      annotation_level: stufe === "error" ? "failure" : stufe,
      title: felder.get("title") ?? "",
      message: datenEntschluesselt(daten),
      raw_details: "",
      blob_href: "https://github.com/sundartha/hermes/blob/master/.github",
    };
  });
}

function hinweise(text) {
  return anmerkungenWieGithub(text).filter((anmerkung) => anmerkung.annotation_level === "notice");
}

function veroeffentlicht(text) {
  return hinweise(text)
    .map((anmerkung) => anmerkung.message)
    .join("");
}

async function gespeicherterVergleich(anmerkungen, datei = blaupause()) {
  const ordner = arbeitsordner(datei);
  const istDatei = join(ordner, "ist.json");
  writeFileSync(istDatei, JSON.stringify(anmerkungen));
  return starten({ ordner, argumente: ["--ist", istDatei] });
}

const langerName = (nummer) => `UNBEKANNTE_EINSTELLUNG_${String(nummer).padStart(4, "0")}_${"X".repeat(70)}`;

function vieleUnbekannte(anzahl) {
  return Object.fromEntries(Array.from({ length: anzahl }, (_leer, nummer) => [langerName(nummer), "belanglos"]));
}

const MEHR_ALS_EIN_TEIL = 60;
const MEHR_ALS_ZEHN_TEILE = 500;

test("S1 Datei und Render gleich: Exit 0, kein Unterschied, nur GET an Render", async () => {
  const ergebnis = await abgleich();
  assertExit(ergebnis, GLEICH, "ohne Unterschied ist der Exit 0");
  for (const { key } of agentDatei(blaupause()).envVars) assertKeinUnterschied(ergebnis, AGENT, key);
  assertVerborgen(ergebnis, RENDER_ABGLEICH_SCHLUESSEL);
  assert.ok(ergebnis.aufrufe.length > 0);
  assert.deepEqual([...new Set(ergebnis.aufrufe.map(({ methode }) => methode))], ["GET"]);
});

test("S2 der Plan von vodafone-agent weicht ab: Exit 1 mit Dienst und plan", async () => {
  const stand = standMit(details({ plan: "standard" }));
  const ergebnis = await abgleich({ stand });
  assertUnterschied(ergebnis, AGENT, "plan");
  assertKeinUnterschied(ergebnis, WEB, "plan");
  assertExit(ergebnis, UNTERSCHIEDE, "ein abweichender Plan ergibt Exit 1");
});

const ABWEICHUNGEN = [
  [AGENT, "type", dienst({ type: "private_service" })],
  [AGENT, "region", details({ region: "oregon" })],
  [AGENT, "numInstances", details({ numInstances: 2 })],
  [AGENT, "branch", dienst({ branch: "staging" })],
  [AGENT, "rootDir", dienst({ rootDir: "apps/gateway" })],
  [AGENT, "runtime", details({ runtime: "docker", env: "docker" })],
  [AGENT, "buildCommand", befehle({ buildCommand: "npm ci" })],
  [AGENT, "startCommand", befehle({ startCommand: "node server.js" })],
  [AGENT, "preDeployCommand", befehle({ preDeployCommand: "npm run vorher" })],
  [AGENT, "healthCheckPath", details({ healthCheckPath: "/gesund" })],
  [AGENT, "autoDeploy(?:Trigger)?", dienst({ autoDeploy: "yes", autoDeployTrigger: "commit" })],
  [AGENT, "autoDeploy(?:Trigger)?", dienst({ autoDeploy: "yes", autoDeployTrigger: "checksPass" })],
  [AGENT, "buildFilter", dienst({ buildFilter: { paths: [], ignoredPaths: ["docs/**"] } })],
  [AGENT, "maxShutdownDelaySeconds", details({ maxShutdownDelaySeconds: 120 })],
  [AGENT, "domains", (stand) => stand.domains[AGENT].push("telefon.sundartha.com")],
  [AGENT, "renderSubdomainPolicy", details({ renderSubdomainPolicy: "disabled" })],
  [AGENT, "previews", details({ previews: { generation: "automatic" }, pullRequestPreviewsEnabled: "yes" })],
  [AGENT, "disk", details({ disk: { id: "dsk-erfunden", name: "ablage", sizeGB: 10, mountPath: "/ablage" } })],
  [WEB, "staticPublishPath", webDetails({ publishPath: "build" })],
  [WEB, "routes", route({ destination: "/anders.html" })],
  [WEB, "headers", kopfzeile({ value: "SAMEORIGIN" })],
  [DATENBANK, "plan", datenbank({ plan: "basic_1gb" })],
  [DATENBANK, "region", datenbank({ region: "oregon" })],
  [DATENBANK, "postgresMajorVersion", datenbank({ version: "17" })],
  [DATENBANK, "databaseName", datenbank({ databaseName: "andere_daten" })],
  [DATENBANK, "user", datenbank({ databaseUser: "anderer_nutzer" })],
  [DATENBANK, "diskSizeGB", datenbank({ diskSizeGB: 100 })],
  [DATENBANK, "highAvailability", datenbank({ highAvailabilityEnabled: true })],
  [DATENBANK, "readReplicas", datenbank({ readReplicas: [{ id: "dpg-kopie", name: "lesekopie" }] })],
];

for (const [nummer, [ziel, feld, aendern]] of ABWEICHUNGEN.entries()) {
  test(`1a Abweichung ${nummer + 1} bei ${ziel} wird mit dem Blueprint-Feldnamen ${feld} genannt`, async () => {
    const ergebnis = await abgleich({ stand: standMit(aendern) });
    assertUnterschied(ergebnis, ziel, feld);
    assertExit(ergebnis, UNTERSCHIEDE, `${feld} weicht bei ${ziel} ab`);
  });
}

test("1a ein abweichendes Repo in der Datei ist ein Unterschied bei repo", async () => {
  const datei = dateiMit((blau) => setze(agentDatei(blau), { repo: "https://github.com/sundartha/hermes-alt" }));
  const ergebnis = await abgleich({ datei });
  assertUnterschied(ergebnis, AGENT, "repo");
  assertExit(ergebnis, UNTERSCHIEDE, "ein anderes Repo ist ein Unterschied");
});

test("1b fehlt der Plan einer Datenbank in der Datei und steht Render auf basic_1gb, ist das ein Unterschied", async () => {
  const datei = dateiMit(({ databases }) => entferne(databases[0], "plan"));
  const ergebnis = await abgleich({ datei, stand: standMit(datenbank({ plan: "basic_1gb" })) });
  assertUnterschied(ergebnis, DATENBANK, "plan");
  assertExit(ergebnis, UNTERSCHIEDE, "eine Datenbank ohne Plan in der Datei weicht ab");
});

const ZWEITE_ROUTE = { type: "redirect", source: "/alt", destination: "/neu" };
const ZWEITE_KOPFZEILE = { path: "/*", name: "X-Content-Type-Options", value: "nosniff" };

test("1a Routen in Reihenfolge ihrer priority und Header in anderer Reihenfolge sind kein Unterschied", async () => {
  const datei = dateiMit(({ services }) => {
    services[1].routes.push({ ...ZWEITE_ROUTE });
    services[1].headers.push({ ...ZWEITE_KOPFZEILE });
  });
  const stand = standMit(({ routen, kopfzeilen }) => {
    const [ersteRouteAmRender] = routen[WEB];
    setze(routen, { [WEB]: [{ ...ZWEITE_ROUTE, priority: 1 }, { ...ersteRouteAmRender, priority: 0 }] });
    kopfzeilen[WEB].unshift({ ...ZWEITE_KOPFZEILE });
  });
  const ergebnis = await abgleich({ datei, stand });
  assertKeinUnterschied(ergebnis, WEB, "routes");
  assertKeinUnterschied(ergebnis, WEB, "headers");
  assertExit(ergebnis, GLEICH, "nur die Reihenfolge der Antwort weicht ab");
});

const PFLICHTFELDER_AM_RENDER = [
  ["plan", (ist) => entferne(agentDetails(ist), "plan")],
  ["region", (ist) => entferne(agentDetails(ist), "region")],
  ["numInstances", (ist) => entferne(agentDetails(ist), "numInstances")],
  ["maxShutdownDelaySeconds", (ist) => entferne(agentDetails(ist), "maxShutdownDelaySeconds")],
  ["renderSubdomainPolicy", (ist) => entferne(agentDetails(ist), "renderSubdomainPolicy")],
  ["autoDeploy", (ist) => [entferne(ersterDienst(ist), "autoDeploy"), entferne(ersterDienst(ist), "autoDeployTrigger")]],
];
for (const [feld, aendern] of PFLICHTFELDER_AM_RENDER) {
  test(`S8 fehlt bei Render das Feld ${feld} von vodafone-agent, ist der Exit 2 statt Standard`, async () => {
    assertUnvollstaendig(await abgleich({ stand: standMit(aendern) }));
  });
}

const ZEHN_ZIFFERN = "3600000000";

test("1c ein gleicher Wert, der wegen seiner 10 Ziffern verborgen wird, ist kein Unterschied, auch im gespeicherten Stand", async () => {
  const datei = dateiMitVariablen({ key: "OUTAGE_ALERT_SELF_TEST_INTERVAL_MS", value: ZEHN_ZIFFERN });
  const stand = standMitVariablen({ OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: ZEHN_ZIFFERN });
  const ergebnis = await abgleich({ datei, stand, inActions: true });
  assertKeinUnterschied(ergebnis, AGENT, "OUTAGE_ALERT_SELF_TEST_INTERVAL_MS");
  assertExit(ergebnis, GLEICH, "ein gleicher, verborgener Wert ist kein Unterschied");
  assertVerborgen(ergebnis, ZEHN_ZIFFERN);
  assertExit(await gespeicherterVergleich(anmerkungenWieGithub(ergebnis.text), datei), GLEICH, "der gespeicherte Stand ist ebenso gleich");
});

test("1c ein anderer Wert mit 10 Ziffern bleibt ein Unterschied und erscheint nicht", async () => {
  const datei = dateiMitVariablen({ key: "OUTAGE_ALERT_SELF_TEST_INTERVAL_MS", value: ZEHN_ZIFFERN });
  const stand = standMitVariablen({ OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "3600000001" });
  const ergebnis = await abgleich({ datei, stand, inActions: true });
  assertUnterschied(ergebnis, AGENT, "OUTAGE_ALERT_SELF_TEST_INTERVAL_MS");
  assertVerborgen(ergebnis, "3600000001");
  assertExit(ergebnis, UNTERSCHIEDE, "ein abweichender verborgener Wert ist ein Unterschied");
});

test("1b fehlt die Region in der Datei und steht Render nicht auf dem Standard oregon, ist das ein Unterschied", async () => {
  const datei = dateiMit((blau) => entferne(agentDatei(blau), "region"));
  const ergebnis = await abgleich({ datei });
  assertUnterschied(ergebnis, AGENT, "region");
  assertExit(ergebnis, UNTERSCHIEDE, "ein fehlendes Feld fällt auf den Standard zurück");
});

test("S3 eine Variable mit sync false und Wert bei Render ist kein Unterschied und ihr Wert erscheint nirgends", async () => {
  const datei = dateiMitVariablen({ key: "STRIPE_SECRET_KEY", sync: false });
  const stand = standMitVariablen({ STRIPE_SECRET_KEY: "unscheinbarer-wert" });
  const ergebnis = await abgleich({ datei, stand, inActions: true });
  assertExit(ergebnis, GLEICH, "gesetzte geheime Variablen sind kein Unterschied");
  assert.ok(veroeffentlicht(ergebnis.text).includes("STRIPE_SECRET_KEY"), "der Name steht in der Anmerkung");
  assertVerborgen(ergebnis, RENDER_ABGLEICH_GEHEIMER_WERT);
  assertVerborgen(ergebnis, "unscheinbarer-wert");
});

test("S3 fehlt eine Variable mit sync false bei Render, steht ihr Name als Unterschied da", async () => {
  const ergebnis = await abgleich({ stand: standMit((ist) => entferne(agentVariablen(ist), "ANTHROPIC_API_KEY")) });
  assertUnterschied(ergebnis, AGENT, "ANTHROPIC_API_KEY");
  assertExit(ergebnis, UNTERSCHIEDE, "eine fehlende geheime Variable ist ein Unterschied");
});

test("fehlt eine Variable mit Wert bei Render, steht ihr Name als Unterschied da", async () => {
  const ergebnis = await abgleich({ stand: standMit((ist) => entferne(agentVariablen(ist), "CLAUDE_MODEL")) });
  assertUnterschied(ergebnis, AGENT, "CLAUDE_MODEL");
  assertExit(ergebnis, UNTERSCHIEDE, "eine bei Render fehlende Variable ist ein Unterschied");
});

for (const name of ["VOELLIG_UNBEKANNT", "OIDC_ISSUER", "SMTP_HOST"]) {
  test(`S4 ${name} steht nur bei Render und ohne Wert in .env.example: Exit 1, nur der Name erscheint`, async () => {
    const ergebnis = await abgleich({ stand: standMitVariablen({ [name]: "stiller-wert-4711" }), inActions: true });
    assertUnterschied(ergebnis, AGENT, name);
    assertVerborgen(ergebnis, "stiller-wert-4711");
    assertExit(ergebnis, UNTERSCHIEDE, "eine unbekannte Variable ist ein Unterschied");
  });
}

const OEFFENTLICHE_WERTE = [
  ["CALL_SUMMARY_TIMEOUT_MS", "23456"],
  ["RETENTION_DAYS", "4567"],
  ["ALLOWED_COUNTRY_CODES", "+49,+33"],
];
for (const [name, wert] of OEFFENTLICHE_WERTE) {
  test(`1c der öffentliche Wert von ${name} steht in der Anmerkung, damit er übernommen werden kann`, async () => {
    const ergebnis = await abgleich({ stand: standMitVariablen({ [name]: wert }), inActions: true });
    assertUnterschied(ergebnis, AGENT, name);
    assert.ok(veroeffentlicht(ergebnis.text).includes(`"${wert}"`), `die Anmerkung enthält ${wert}:\n${ergebnis.text}`);
    assertExit(ergebnis, UNTERSCHIEDE, "ein abweichender Wert ist ein Unterschied");
  });
}

const HEIKLE_WERTE = [
  ["ein Geheimnis", PROBE_WERKZEUGFEHLER_SCHLUESSEL],
  ["ein langer Schlüssel", LANGE_TOKEN.skAnt],
  ["eine Rufnummer", PROBE_WERKZEUGFEHLER_TELEFON],
  ["eine E-Mail-Adresse", PROBE_WERKZEUGFEHLER_EMAIL],
  ["eine Adresse mit Zugangsdaten", RENDER_ABGLEICH_ADRESSE_MIT_ZUGANG],
];
for (const [art, wert] of HEIKLE_WERTE) {
  test(`S5 sieht der Wert einer nicht geheimen Variable wie ${art} aus, erscheint nur der Name`, async () => {
    const ergebnis = await abgleich({ stand: standMitVariablen({ CLAUDE_MODEL: wert }), inActions: true });
    assertUnterschied(ergebnis, AGENT, "CLAUDE_MODEL");
    assertVerborgen(ergebnis, wert);
    assertVerborgen(ergebnis, KENNZAHLEN_PASSWORT);
    assertExit(ergebnis, UNTERSCHIEDE, "der abweichende Wert bleibt ein Unterschied");
  });
}

test("1c sieht der Name nach einem Geheimnis aus, erscheint der Wert nicht, auch wenn die Datei einen Wert nennt", async () => {
  const datei = dateiMitVariablen({ key: "WARTUNG_PASSWORD", value: "platzhalter" });
  const ergebnis = await abgleich({ datei, stand: standMitVariablen({ WARTUNG_PASSWORD: "sommerwiese" }), inActions: true });
  assertUnterschied(ergebnis, AGENT, "WARTUNG_PASSWORD");
  assertVerborgen(ergebnis, "sommerwiese");
});

test("1c steht eine Variable bei einem anderen Dienst auf sync false, erscheint ihr Wert nirgends", async () => {
  const datei = dateiMit(({ services }) => services[1].envVars.push({ key: "CLAUDE_MODEL", sync: false }));
  const stand = standMitVariablen({ CLAUDE_MODEL: "vertrauliches-modell" });
  stand.variablen[WEB].CLAUDE_MODEL = "vertrauliches-modell";
  const ergebnis = await abgleich({ datei, stand, inActions: true });
  assertUnterschied(ergebnis, AGENT, "CLAUDE_MODEL");
  assertVerborgen(ergebnis, "vertrauliches-modell");
});

const HEIKLE_FELDER = [
  [AGENT, "startCommand", (wert) => befehle({ startCommand: `ZUGANG=${wert} npm start` })],
  [WEB, "routes", (wert) => route({ destination: `https://ziel.example/?schluessel=${wert}` })],
  [WEB, "headers", (wert) => kopfzeile({ value: wert })],
];
for (const [ziel, feld, einsetzen] of HEIKLE_FELDER) {
  test(`1c ein Geheimnis in ${feld} erscheint nicht, der Unterschied schon`, async () => {
    const stand = standMit(einsetzen(PROBE_WERKZEUGFEHLER_SCHLUESSEL));
    const ergebnis = await abgleich({ stand, inActions: true });
    assertUnterschied(ergebnis, ziel, feld);
    assertVerborgen(ergebnis, PROBE_WERKZEUGFEHLER_SCHLUESSEL);
  });
}

test("1a die IP-Freigabeliste erscheint nur als gesetzt und ist kein Unterschied", async () => {
  const ergebnis = await abgleich({ inActions: true });
  assertExit(ergebnis, GLEICH, "eine Freigabeliste, die nie in der Datei steht, ist kein Unterschied");
  assert.ok(veroeffentlicht(ergebnis.text).includes("gesetzt"), "die Anmerkung nennt die Freigabeliste als gesetzt");
  assertVerborgen(ergebnis, "203.0.113.7");
});

test("S6 ein Hermes-Dienst, der in der Datei fehlt, wird genannt, sieben fremde nur als Anzahl", async () => {
  const fremde = ["hermes-alt", "shop", "shop", "shop", "shop", "shop", "shop"].map((repo, nummer) =>
    dienstAmRender(`fremdname-${nummer}`, { repo: `https://github.com/sundartha/${repo}` }),
  );
  const stand = standMit(({ dienste }) => dienste.push(dienstAmRender("nebendienst"), ...fremde));
  const ergebnis = await abgleich({ stand, inActions: true });
  assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes("nebendienst")), `nebendienst wird genannt:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, "fremdname");
  assert.ok(
    ergebnis.text.split("\n").some((zeile) => /fremd/i.test(zeile) && /(?<!\d)7(?!\d)/.test(zeile)),
    `eine Zeile nennt 7 fremde Dienste:\n${ergebnis.text}`,
  );
  assertExit(ergebnis, UNTERSCHIEDE, "ein fehlender Dienst ist ein Unterschied");
});

test("ein Dienst der Datei, den Render nicht hat, wird genannt", async () => {
  const ergebnis = await abgleich({ stand: standMit(({ dienste }) => dienste.pop()) });
  assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes(WEB)), `${WEB} wird genannt:\n${ergebnis.text}`);
  assertExit(ergebnis, UNTERSCHIEDE, "das Verknüpfen würde den Dienst neu anlegen");
});

test("1d eine Datenbank mit vodafone im Namen wird genannt, drei übrige werden gezählt", async () => {
  const uebrige = ["lager-a", "lager-b", "lager-c"].map((name) => datenbankAmRender(name));
  const stand = standMit(({ datenbanken }) => datenbanken.push(datenbankAmRender("vodafone-archiv"), ...uebrige));
  const ergebnis = await abgleich({ stand, inActions: true });
  assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes("vodafone-archiv")), `vodafone-archiv wird genannt:\n${ergebnis.text}`);
  assertVerborgen(ergebnis, "lager-");
  assert.ok(
    ergebnis.text.split("\n").some((zeile) => /datenbank/i.test(zeile) && /(?<!\d)3(?!\d)/.test(zeile)),
    `eine Zeile nennt 3 übrige Datenbanken:\n${ergebnis.text}`,
  );
  assertExit(ergebnis, UNTERSCHIEDE, "eine fehlende Datenbank ist ein Unterschied");
});

const GRUPPE = "hermes-gemeinsam";
const SPEICHER = "hermes-zwischenspeicher";
const ZEITPUNKTE = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };

function gruppeAmRender(name, verknuepfteDienste) {
  return {
    id: `evg-${name}`,
    name,
    ownerId: "tea-erfunden",
    ...ZEITPUNKTE,
    serviceLinks: verknuepfteDienste.map(({ id, name: dienstName }) => ({ id, name: dienstName, type: "web" })),
    envVars: [{ key: "GRUPPEN_WERT", value: RENDER_ABGLEICH_GEHEIMER_WERT }],
  };
}

function speicherAmRender(name) {
  return {
    id: `red-${name}`,
    name,
    ...ZEITPUNKTE,
    status: "available",
    region: "frankfurt",
    plan: "starter",
    version: "8",
    owner: { id: "tea-erfunden", name: "Erfunden", email: "erfunden@example.com", type: "team" },
    options: { maxmemoryPolicy: "noeviction", persistenceMode: "off" },
    ipAllowList: [],
    dashboardUrl: `https://dashboard.render.com/r/red-${name}`,
  };
}

const mitHermesGruppe = (ist) => ist.gruppen.push(gruppeAmRender(GRUPPE, [ersterDienst(ist)]));
const mitHermesSpeicher = (ist) => ist.speicher.push(speicherAmRender(SPEICHER));

function dateiMitGruppe(blau) {
  setze(blau, { envVarGroups: [{ name: GRUPPE, envVars: [] }] });
  agentDatei(blau).envVars.push({ fromGroup: GRUPPE });
}

function dateiMitSpeicher(blau) {
  blau.services.push({ type: "keyvalue", name: SPEICHER, plan: "starter", ipAllowList: [] });
}

test("1a verknüpfte Umgebungsgruppen und Key-Value-Speicher erscheinen mit Namen, ohne Werte der Gruppe", async () => {
  const stand = standMit((ist) => {
    mitHermesGruppe(ist);
    mitHermesSpeicher(ist);
  });
  const { text } = await abgleich({ stand, inActions: true });
  assert.ok(text.includes("hermes-gemeinsam"), `die Umgebungsgruppe wird genannt:\n${text}`);
  assert.ok(text.includes("hermes-zwischenspeicher"), `der Key-Value-Speicher wird genannt:\n${text}`);
  assertVerborgen({ text }, RENDER_ABGLEICH_GEHEIMER_WERT);
});

test("1d fremde Umgebungsgruppen und Key-Value-Speicher erscheinen nur als Anzahl", async () => {
  const stand = standMit((ist) => {
    ist.gruppen.push(gruppeAmRender("fremdgruppe-a", []), gruppeAmRender("fremdgruppe-b", []));
    ist.speicher.push(...["fremdlager-a", "fremdlager-b", "fremdlager-c"].map(speicherAmRender));
  });
  const ergebnis = await abgleich({ stand, inActions: true });
  assertExit(ergebnis, GLEICH, "fremde Gruppen und Speicher sind kein Unterschied");
  assertVerborgen(ergebnis, "fremdgruppe-");
  assertVerborgen(ergebnis, "fremdlager-");
  const zeilen = ergebnis.text.split("\n");
  assert.ok(
    zeilen.some((zeile) => /umgebungsgruppe/i.test(zeile) && /(?<!\d)2(?!\d)/.test(zeile)),
    `eine Zeile nennt 2 fremde Umgebungsgruppen:\n${ergebnis.text}`,
  );
  assert.ok(
    zeilen.some((zeile) => /key-value/i.test(zeile) && /(?<!\d)3(?!\d)/.test(zeile)),
    `eine Zeile nennt 3 fremde Key-Value-Speicher:\n${ergebnis.text}`,
  );
});

const GRUPPEN_UND_SPEICHER = [
  ["eine Hermes-Umgebungsgruppe nur bei Render", GRUPPE, (blau) => blau, mitHermesGruppe],
  ["eine Hermes-Umgebungsgruppe nur in der Datei", GRUPPE, dateiMitGruppe, () => undefined],
  ["ein Hermes-Key-Value-Speicher nur bei Render", SPEICHER, (blau) => blau, mitHermesSpeicher],
  ["ein Hermes-Key-Value-Speicher nur in der Datei", SPEICHER, dateiMitSpeicher, () => undefined],
];
for (const [lage, name, dateiAendern, standAendern] of GRUPPEN_UND_SPEICHER) {
  test(`1a ${lage} ist ein Unterschied mit ihrem Namen`, async () => {
    const ergebnis = await abgleich({ datei: dateiMit(dateiAendern), stand: standMit(standAendern) });
    assert.ok(ergebnis.unterschiede.some((zeile) => zeile.includes(name)), `${name} wird als Unterschied genannt:\n${ergebnis.text}`);
    assertExit(ergebnis, UNTERSCHIEDE, `${lage} ist ein Unterschied`);
  });
}

test("1a stehen Umgebungsgruppe und Key-Value-Speicher auf beiden Seiten gleich, ist das kein Unterschied", async () => {
  const datei = dateiMit((blau) => {
    dateiMitGruppe(blau);
    dateiMitSpeicher(blau);
  });
  const stand = standMit((ist) => {
    mitHermesGruppe(ist);
    mitHermesSpeicher(ist);
  });
  assertExit(await abgleich({ datei, stand }), GLEICH, "gleiche Gruppen und Speicher sind kein Unterschied");
});

const UEBER_EINE_SEITE = 105;

function nummerierteVariablen() {
  return Array.from({ length: UEBER_EINE_SEITE }, (_leer, nummer) => [`STUFE_${nummer}`, `stufe${nummer}`]);
}

test("S7 eine Abweichung auf der zweiten Seite der Variablen wird gefunden, sonst keine", async () => {
  const datei = dateiMitVariablen(...nummerierteVariablen().map(([key, value]) => ({ key, value })));
  const stand = standMitVariablen({ ...Object.fromEntries(nummerierteVariablen()), STUFE_104: "anders" });
  const ergebnis = await abgleich({ datei, stand });
  assertUnterschied(ergebnis, AGENT, "STUFE_104");
  assertKeinUnterschied(ergebnis, AGENT, "STUFE_103");
  assertExit(ergebnis, UNTERSCHIEDE, "die zweite Seite zählt mit");
});

const STELLEN = [
  ["Dienste", (url) => url.pathname === "/services"],
  ["Variablen", (url) => url.pathname.endsWith("hermesweb/env-vars")],
  ["Domains", (url) => url.pathname.endsWith("/custom-domains")],
  ["Routen", (url) => url.pathname.endsWith("hermesweb/routes")],
  ["Header", (url) => url.pathname.endsWith("hermesweb/headers")],
  ["Datenbanken", (url) => url.pathname.startsWith("/postgres")],
  ["Umgebungsgruppen", (url) => url.pathname.startsWith("/env-groups")],
  ["Key-Value-Speicher", (url) => url.pathname.startsWith("/key-value")],
];
const ANTWORTEN = [
  ["HTTP 401", 401, JSON.stringify({ message: RENDER_ABGLEICH_GEHEIMER_WERT })],
  ["HTTP 500", 500, JSON.stringify({ message: RENDER_ABGLEICH_GEHEIMER_WERT })],
  ["unlesbarem Inhalt", 200, `<html>${RENDER_ABGLEICH_GEHEIMER_WERT}</html>`],
  ["unbekanntem Aufbau", 200, JSON.stringify([{ unbekannt: { wert: RENDER_ABGLEICH_GEHEIMER_WERT }, cursor: "c" }])],
];

function assertUnvollstaendig(ergebnis) {
  assertExit(ergebnis, UNVOLLSTAENDIG, "ein unvollständig gelesener Stand ergibt Exit 2");
  assert.doesNotMatch(ergebnis.text, /keine?n? Unterschied/i);
}

for (const [stelle, trifft] of STELLEN) {
  for (const [art, status, text] of ANTWORTEN) {
    test(`S8 Render antwortet bei ${stelle} mit ${art}: Exit 2, nie kein Unterschied`, async () => {
      const ergebnis = await abgleich({ stoerung: { trifft, status, text }, inActions: true });
      assertUnvollstaendig(ergebnis);
      assertVerborgen(ergebnis, RENDER_ABGLEICH_GEHEIMER_WERT);
    });
  }
}

test("S8 scheitert erst die zweite Seite der Variablen, ist der Exit 2", async () => {
  const stand = standMitVariablen(Object.fromEntries(nummerierteVariablen()));
  const trifft = (url) => url.pathname.endsWith("/env-vars") && url.searchParams.has("cursor");
  assertUnvollstaendig(await abgleich({ stand, stoerung: { trifft, status: 500, text: "{}" } }));
});

test("S8 liefert Render zu einer vollen Seite keinen Cursor, ist der Exit 2", async () => {
  const stand = standMitVariablen(Object.fromEntries(nummerierteVariablen()));
  assertUnvollstaendig(await abgleich({ stand, ohneCursor: true }));
});

test("S8 fehlen einem Dienst die Einzelheiten, ist der Exit 2", async () => {
  assertUnvollstaendig(await abgleich({ stand: standMit((ist) => entferne(ersterDienst(ist), "serviceDetails")) }));
});

test("S8 ohne Schlüssel ist der Exit 2 und Render wird nicht gefragt", async () => {
  const ergebnis = await abgleich({ schluessel: null });
  assertUnvollstaendig(ergebnis);
  assert.deepEqual(ergebnis.aufrufe, []);
});

function standFuerAnmerkung() {
  return standMit((stand) => {
    setze(agentVariablen(stand), {
      ...vieleUnbekannte(MEHR_ALS_EIN_TEIL),
      CLAUDE_MODEL: PROBE_WERKZEUGFEHLER_SCHLUESSEL,
      CALL_SUMMARY_TIMEOUT_MS: "23456",
      MAX_BUDGET_EUR: "98765",
    });
    details({ plan: "standard" })(stand);
    kopfzeile({ value: "100% anders\nzweite Zeile" })(stand);
    datenbank({ version: "17" })(stand);
  });
}

function benannt(zeilen) {
  return zeilen.filter((zeile) => [AGENT, WEB, DATENBANK].some((ziel) => zeile.includes(ziel))).sort();
}

test("S9 der Ist-Stand aus der Anmerkung ergibt ohne Netz und Schlüssel dieselben Unterschiede und überholten Namen", async () => {
  const live = await abgleich({ stand: standFuerAnmerkung() });
  const inActions = await abgleich({ stand: standFuerAnmerkung(), inActions: true });
  assertExit(live, UNTERSCHIEDE, "der Live-Lauf findet Unterschiede");
  assertUnterschied(live, AGENT, "plan");
  const gespeichert = await gespeicherterVergleich(anmerkungenWieGithub(inActions.text).reverse());
  assertExit(gespeichert, UNTERSCHIEDE, "der gespeicherte Stand ergibt denselben Exit");
  assert.deepEqual(benannt(gespeichert.unterschiede), benannt(live.unterschiede));
  assert.deepEqual(benannt(gespeichert.ueberholt), benannt(live.ueberholt));
  assert.ok(nennt(gespeichert.ueberholt, AGENT, "MAX_BUDGET_EUR"));
});

test("die Anmerkung besteht aus höchstens zehn Teilen mit höchstens 3000 Zeichen", async () => {
  const { text } = await abgleich({ stand: standFuerAnmerkung(), inActions: true });
  const teile = hinweise(text);
  assert.ok(teile.length > 1 && teile.length <= ANMERKUNGEN_HOECHSTENS, `der Ist-Stand liegt in mehreren Teilen: ${teile.length}`);
  for (const { message } of teile) assert.ok(message.length <= TEIL_HOECHSTENS_ZEICHEN);
  assert.ok(veroeffentlicht(text).includes(langerName(MEHR_ALS_EIN_TEIL - 1)));
});

test("braucht der Ist-Stand mehr als zehn Teile, endet der Lauf mit Exit 2 statt zu kürzen", async () => {
  assertUnvollstaendig(await abgleich({ stand: standMitVariablen(vieleUnbekannte(MEHR_ALS_ZEHN_TEILE)), inActions: true }));
});

test("fehlt dem gespeicherten Ist-Stand ein Teil, ist der Exit 2", async () => {
  const { text } = await abgleich({ stand: standFuerAnmerkung(), inActions: true });
  const teile = hinweise(text);
  assert.ok(teile.length > 1, `der Ist-Stand liegt in mehreren Teilen: ${teile.length}`);
  for (const fehlend of teile.keys()) {
    assertUnvollstaendig(await gespeicherterVergleich(teile.filter((_teil, nummer) => nummer !== fehlend)));
  }
});

test("ein gespeicherter Ist-Stand ohne jeden Teil ergibt Exit 2", async () => {
  assertUnvollstaendig(await gespeicherterVergleich([]));
});

test("nach dem Angleichen der Datei nennt der gespeicherte Ist-Stand keinen Unterschied mehr", async () => {
  const stand = standMitVariablen({ VOELLIG_UNBEKANNT: "stiller-wert", CALL_SUMMARY_TIMEOUT_MS: "23456" });
  const { text } = await abgleich({ stand, inActions: true });
  const datei = dateiMit((blau) => {
    const { envVars } = agentDatei(blau);
    setze(envVars.find(({ key }) => key === "CALL_SUMMARY_TIMEOUT_MS"), { value: "23456" });
    envVars.push({ key: "VOELLIG_UNBEKANNT", sync: false });
  });
  assertExit(await gespeicherterVergleich(anmerkungenWieGithub(text), datei), GLEICH, "die angeglichene Datei passt zum Ist-Stand");
});

test("S11 überholte Variablen bei Render ändern den Exit nicht und stehen ohne Wert im eigenen Abschnitt", async () => {
  const variablen = Object.fromEntries(UEBERHOLTE_NAMEN.map((name) => [name, "98765"]));
  const ergebnis = await abgleich({ stand: standMitVariablen(variablen), inActions: true });
  assertExit(ergebnis, GLEICH, "überholte Variablen sind kein Unterschied");
  for (const name of UEBERHOLTE_NAMEN) {
    assert.ok(nennt(ergebnis.ueberholt, AGENT, name), `${name} steht unter „${UEBERHOLT_ABSCHNITT}“:\n${ergebnis.text}`);
    assertKeinUnterschied(ergebnis, AGENT, name);
  }
  assertVerborgen(ergebnis, "98765");
});

test("S11 neben einer überholten gilt nur die unbekannte Variable als Unterschied, auch bei ähnlichem Namen", async () => {
  const ergebnis = await abgleich({ stand: standMitVariablen({ MAX_BUDGET_EUR: "98765", MAX_BUDGET_EUR_NEU: "98765" }) });
  assertUnterschied(ergebnis, AGENT, "MAX_BUDGET_EUR_NEU");
  assertKeinUnterschied(ergebnis, AGENT, "MAX_BUDGET_EUR");
  assert.ok(nennt(ergebnis.ueberholt, AGENT, "MAX_BUDGET_EUR"));
  assert.ok(!nennt(ergebnis.ueberholt, AGENT, "MAX_BUDGET_EUR_NEU"));
  assertExit(ergebnis, UNTERSCHIEDE, "die unbekannte Variable ist ein Unterschied");
});

for (const [lage, variablen] of [["mit", { MAX_BUDGET_EUR: "5" }], ["ohne", {}]]) {
  test(`S12 eine überholte Variable in render.yaml ist ein Unterschied, ${lage} Gegenstück bei Render`, async () => {
    const datei = dateiMitVariablen({ key: "MAX_BUDGET_EUR", value: "5" });
    const ergebnis = await abgleich({ datei, stand: standMitVariablen(variablen) });
    assertUnterschied(ergebnis, AGENT, "MAX_BUDGET_EUR");
    assertExit(ergebnis, UNTERSCHIEDE, "überholte Variablen gehören nicht in die Datei");
  });
}

function workflow() {
  assert.ok(existsSync(WORKFLOW), "der Workflow render-abgleich.yml liegt vor");
  return parse(readFileSync(WORKFLOW, "utf8"));
}

test("1e der Workflow startet nur bei Push auf master mit den Pfaden des Abgleichs und seiner Eingaben und von Hand, nur mit Leserecht", () => {
  const { on: ausloeser, permissions, jobs } = workflow();
  assert.deepEqual(Object.keys(ausloeser).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(ausloeser.push.branches, ["master"]);
  assert.deepEqual([...ausloeser.push.paths].sort(), [
    ".env.example",
    ".github/workflows/render-abgleich.yml",
    "render.yaml",
    "tools/deploy-weg/einstellungen.mjs",
    "tools/deploy-weg/netz.mjs",
    "tools/render-abgleich.mjs",
  ]);
  assert.deepEqual(permissions, { contents: "read" });
  for (const job of Object.values(jobs)) assert.deepEqual(job.permissions ?? permissions, { contents: "read" });
});

const SCHRITT_AUSGANG = [
  [GLEICH, true],
  [UNTERSCHIEDE, true],
  [UNVOLLSTAENDIG, false],
];
for (const [exit, gruen] of SCHRITT_AUSGANG) {
  test(`1e endet der Abgleich mit Exit ${exit}, ist der Schritt im Workflow ${gruen ? "grün" : "rot"}`, async () => {
    const schritte = Object.values(workflow().jobs).flatMap((job) => job.steps);
    const schritt = schritte.find(({ run = "" }) => run.includes("tools/render-abgleich.mjs"));
    assert.ok(schritt, "ein Schritt ruft tools/render-abgleich.mjs auf");
    assert.ok(!schritt["continue-on-error"], "ein roter Abgleich wird nicht übergangen");
    const ordner = arbeitsordner(blaupause());
    writeFileSync(join(ordner, "node"), `#!/bin/sh\nexit ${exit}\n`, { mode: 0o755 });
    const lauf = spawn("bash", ["-e", "-c", schritt.run], {
      cwd: ordner,
      env: { PATH: `${ordner}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: join(ordner, "zusammenfassung"), GITHUB_OUTPUT: join(ordner, "ausgabe") },
      stdio: "ignore",
      timeout: LAUF_FRIST_MS,
    });
    const ende = await new Promise((fertig) => lauf.on("close", fertig));
    assert.equal(ende === 0, gruen, `Exit ${exit} des Abgleichs ergibt Schritt-Exit ${ende}`);
  });
}
