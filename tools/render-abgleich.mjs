import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import process, { argv, env } from "node:process";

import { parse } from "yaml";

import { Abbruch } from "./deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "./deploy-weg/einstellungen.mjs";
import { renderListe } from "./deploy-weg/netz.mjs";

const EXIT_GLEICH = 0;
const EXIT_UNTERSCHIEDE = 1;
const EXIT_UNVOLLSTAENDIG = 2;
const TEIL_ZEICHEN = 3000;
const TEILE_HOECHSTENS = 10;
const STAND_VERSION = 1;
const ABSCHALT_FRIST = 30;
const HEX = 16;
const MARKE_STELLEN = 16;
const DATUM_STELLEN = 8;
const HEX_STELLEN = 4;
const ERSTES_ARGUMENT = 2;
const UEBERHOLT = new Set([
  "ELEVENLABS_INBOUND_ENABLED",
  "BUDGET_WATCHDOG_INTERVAL_MS",
  "MAX_BUDGET_EUR",
  "DEFAULT_TENANT_BUDGET_CENTS",
  "PLATFORM_SPEND_WARN_PERCENT",
  "BUDGET_MONTH_ENABLED",
  "COST_TRUING_REQUIRED_RECORD_TYPES",
]);
const HERMES_REPO = /^https:\/\/github\.com\/sundartha\/hermes(?:\.git)?\/?$/i;
const HERMES_STANDARD_REPO = "https://github.com/sundartha/hermes";
const VERBORGEN_GLEICH = "(verborgen, gleich wie in der Datei)";
const FEHLT_IN_DATEI = "(fehlt in der Datei)";
const HERMES_DATENBANK = /hermes|vodafone/i;
const BEISPIEL_ZEILE = /^\s*([A-Za-z][A-Za-z0-9_]*)=(.*)$/;
const NACH_KOMMENTAR = /\s+#.*$/;
const TEIL_TITEL = /Ist-Stand (\d+) von (\d+)$/;
const NAME_GEHEIM = /secret|passw|private|credential|api_?key|salt|signing|dsn|_key$|_token$|^token(?:_|$)/i;
const BEZEICHNER = new RegExp(`[a-z]+(?:-(?:[a-z]+|\\d{1,${DATUM_STELLEN}}))+`, "g");
const BEZEICHNER_TEILE_HOECHSTENS = 4;
const WERT_GEHEIM_OHNE_BEZEICHNER = [/[A-Za-z0-9_-]{24,}/, /\+?\d(?:[\s().\/-]{0,4}\d){8,}/];
const WERT_GEHEIM = [
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /(?:^|[^0-9])\d{1,3}(?:\.\d{1,3}){3}(?![0-9])/,
  /[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}\/\d|(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}/i,
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk|ghp|gho|ghs|whsec)[-_][A-Za-z0-9_-]{8,}/,
  /(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{16,}/,
  /[^\s@/]+@[^\s@]+\.[A-Za-z]{2,}/,
  /:\/\/[^\s/@]*@/,
  /[?&;](?:key|token|secret|pass(?:word)?|pwd|auth|sig(?:nature)?|schluessel)=/i,
];
const DATEI_TYPEN = new Map([
  ["web", "web_service"],
  ["pserv", "private_service"],
  ["worker", "background_worker"],
  ["cron", "cron_job"],
]);

class Unvollstaendig extends Error {
  constructor(stelle) {
    super("Der Stand bei Render ist nicht vollständig lesbar: " + stelle);
    this.name = "Unvollstaendig";
  }
}

function spalte(feld, [datei, render], standard) {
  return { feld, datei, render, standard, maskiert: false, pflicht: false };
}

function pflicht(eintrag, typen = true) {
  return { ...eintrag, pflicht: typen };
}

const MIT_INSTANZEN = ["web_service", "private_service", "background_worker"];
const MIT_ADRESSE = ["web_service"];
const OHNE_BEFEHLE = ["docker", "image"];

function mitBefehlen(dienst) {
  return MIT_INSTANZEN.includes(dienst.type) && !OHNE_BEFEHLE.includes(dienst.serviceDetails?.runtime);
}

function befehl(feld, pfade) {
  return { ...spalte(feld, pfade, ""), maskiert: true };
}

const SERVER_FELDER = [
  spalte("repo", ["repo", "repo"], HERMES_STANDARD_REPO),
  pflicht(spalte("branch", ["branch", "branch"], "master")),
  pflicht(spalte("rootDir", ["rootDir", "rootDir"], "")),
  pflicht(spalte("region", ["region", "serviceDetails.region"], "oregon")),
  pflicht(spalte("plan", ["plan", "serviceDetails.plan"], "starter")),
  pflicht(spalte("numInstances", ["numInstances", "serviceDetails.numInstances"], 1), MIT_INSTANZEN),
  pflicht(spalte("runtime", ["runtime|env", "serviceDetails.runtime|serviceDetails.env"], undefined), MIT_INSTANZEN),
  pflicht(befehl("buildCommand", ["buildCommand", "serviceDetails.envSpecificDetails.buildCommand"]), mitBefehlen),
  pflicht(befehl("startCommand", ["startCommand", "serviceDetails.envSpecificDetails.startCommand"]), mitBefehlen),
  befehl("preDeployCommand", ["preDeployCommand", "serviceDetails.envSpecificDetails.preDeployCommand"]),
  pflicht(spalte("healthCheckPath", ["healthCheckPath", "serviceDetails.healthCheckPath"], ""), MIT_ADRESSE),
  pflicht(spalte("maxShutdownDelaySeconds", ["maxShutdownDelaySeconds", "serviceDetails.maxShutdownDelaySeconds"], ABSCHALT_FRIST), MIT_INSTANZEN),
  pflicht(spalte("renderSubdomainPolicy", ["renderSubdomainPolicy", "serviceDetails.renderSubdomainPolicy"], "enabled"), MIT_ADRESSE),
];
const STATISCHE_FELDER = [
  spalte("repo", ["repo", "repo"], HERMES_STANDARD_REPO),
  pflicht(spalte("branch", ["branch", "branch"], "master")),
  pflicht(spalte("rootDir", ["rootDir", "rootDir"], "")),
  pflicht(befehl("buildCommand", ["buildCommand", "serviceDetails.buildCommand"])),
  pflicht(spalte("staticPublishPath", ["staticPublishPath", "serviceDetails.publishPath"], "")),
  pflicht(spalte("renderSubdomainPolicy", ["renderSubdomainPolicy", "serviceDetails.renderSubdomainPolicy"], "enabled")),
];
const DATENBANK_FELDER = [
  pflicht(spalte("plan", ["plan", "plan"], undefined)),
  pflicht(spalte("region", ["region", "region"], "oregon")),
  pflicht(spalte("databaseName", ["databaseName", "databaseName"], undefined)),
  pflicht(spalte("user", ["user", "databaseUser"], undefined)),
  spalte("diskSizeGB", ["diskSizeGB", "diskSizeGB"], undefined),
  spalte("highAvailability", ["highAvailability.enabled|highAvailability", "highAvailabilityEnabled"], false),
];

function lies(quelle, pfade) {
  const wert = (pfad) => pfad.split(".").reduce((innen, teil) => innen?.[teil], quelle);
  return pfade
    .split("|")
    .map(wert)
    .find((gefunden) => gefunden !== undefined && gefunden !== null);
}

function sortiert(liste) {
  return [...(liste ?? [])].sort();
}

function text(wert) {
  return wert === undefined || wert === null ? undefined : String(wert);
}

function geheimartig(wert) {
  const ohneBezeichner = wert.replace(BEZEICHNER, (treffer) => (treffer.split("-").length > BEZEICHNER_TEILE_HOECHSTENS ? treffer : " "));
  return WERT_GEHEIM.some((muster) => muster.test(wert)) || WERT_GEHEIM_OHNE_BEZEICHNER.some((muster) => muster.test(ohneBezeichner));
}

function verborgenMarke(wert) {
  return `${VERBORGEN_GLEICH}#${createHash("sha256").update(String(wert)).digest("hex").slice(0, MARKE_STELLEN)}`;
}

function oeffentlich(wert) {
  return typeof wert !== "string" || wert === "" || !geheimartig(wert);
}

function feldWert(quelle, eintrag, seite) {
  const gelesen = lies(quelle, eintrag[seite]);
  if (seite === "datei") return gelesen ?? eintrag.standard;
  const regel = eintrag.pflicht;
  const verlangt = typeof regel === "function" ? regel(quelle) : Array.isArray(regel) ? regel.includes(quelle.type) : regel;
  if (gelesen === undefined && verlangt) throw new Unvollstaendig("Feld " + eintrag.feld);
  return gelesen ?? eintrag.standard;
}

function verborgenOder(wert, dateiWert) {
  if (oeffentlich(wert)) return wert;
  return dateiWert !== undefined && String(dateiWert) === wert ? verborgenMarke(wert) : null;
}

function dateiMaske(wert) {
  return typeof wert === "string" && geheimartig(wert) ? verborgenMarke(wert) : wert;
}

function tabelle(quelle, felder, gegenueber) {
  const seite = gegenueber ? "render" : "datei";
  const zeilen = felder.map((eintrag) => {
    const wert = feldWert(quelle, eintrag, seite);
    if (!eintrag.maskiert) return [eintrag.feld, wert];
    if (seite === "datei") return [eintrag.feld, dateiMaske(wert)];
    const dateiWert = gegenueber.datei ? lies(gegenueber.datei, eintrag.datei) : undefined;
    return [eintrag.feld, verborgenOder(wert, dateiWert)];
  });
  return Object.fromEntries(zeilen);
}

function repoName(adresse) {
  return typeof adresse === "string" ? adresse.toLowerCase().replace(/\/$/, "").replace(/\.git$/, "") : adresse;
}

function mitRepo(felder) {
  return { ...felder, repo: repoName(felder.repo) };
}

function filterFelder(filter) {
  return { paths: sortiert(filter?.paths), ignoredPaths: sortiert(filter?.ignoredPaths) };
}

function scheibe(platte) {
  return platte ? { name: platte.name, mountPath: platte.mountPath, sizeGB: platte.sizeGB } : null;
}

function nachRang(liste) {
  return [...(liste ?? [])].sort((links, rechts) => (links.priority ?? 0) - (rechts.priority ?? 0));
}

function sortiertJson(liste) {
  return [...liste].sort((links, rechts) => JSON.stringify(links).localeCompare(JSON.stringify(rechts)));
}

function zeichenketten(liste) {
  return new Set((liste ?? []).flatMap((eintrag) => Object.values(eintrag ?? {})).map(String));
}

function renderMaske(dateiListe) {
  const bekannt = zeichenketten(dateiListe);
  return (wert) => (oeffentlich(wert) ? wert : bekannt.has(wert) ? verborgenMarke(wert) : null);
}

function routenListe(liste, maske) {
  return (liste ?? []).map(({ type, source, destination }) => ({
    type: maske(type),
    source: maske(source),
    destination: maske(destination),
  }));
}

function kopfzeilenListe(liste, maske) {
  return (liste ?? []).map(({ path, name, value }) => ({ path: maske(path), name: maske(name), value: maske(value) }));
}

function istStatisch(typ) {
  return typ === "static_site";
}

function dateiTyp(dienst) {
  return dienst.runtime === "static" ? "static_site" : (DATEI_TYPEN.get(dienst.type) ?? dienst.type);
}

function dateiAuslieferung(dienst) {
  const stufe = dienst.autoDeploy === false ? "off" : "commit";
  return dienst.autoDeployTrigger ?? stufe;
}

function dateiDienstFelder(dienst) {
  const typ = dateiTyp(dienst);
  const felder = istStatisch(typ) ? STATISCHE_FELDER : SERVER_FELDER;
  const gleich = dateiMaske;
  return {
    ...mitRepo(tabelle(dienst, felder)),
    type: typ,
    autoDeployTrigger: dateiAuslieferung(dienst),
    buildFilter: filterFelder(dienst.buildFilter),
    domains: sortiert(dienst.domains),
    previews: dienst.previews?.generation ?? "off",
    ...(istStatisch(typ)
      ? { routes: routenListe(dienst.routes, gleich), headers: sortiertJson(kopfzeilenListe(dienst.headers, gleich)) }
      : { disk: scheibe(dienst.disk) }),
  };
}

function renderAuslieferung(dienst) {
  if (dienst.autoDeployTrigger === undefined && dienst.autoDeploy === undefined) throw new Unvollstaendig("Auto-Deploy");
  return dienst.autoDeployTrigger ?? (dienst.autoDeploy === "yes" ? "commit" : "off");
}

function renderVorschau({ serviceDetails: details }) {
  const alt = details.pullRequestPreviewsEnabled === "yes" ? "automatic" : "off";
  return details.previews?.generation ?? alt;
}

function renderDienstFelder(dienst, anhang) {
  const felder = istStatisch(dienst.type) ? STATISCHE_FELDER : SERVER_FELDER;
  const datei = anhang.datei;
  return {
    ...mitRepo(tabelle(dienst, felder, { datei })),
    type: dienst.type,
    autoDeployTrigger: renderAuslieferung(dienst),
    buildFilter: filterFelder(dienst.buildFilter),
    domains: sortiert(anhang.domains),
    previews: renderVorschau(dienst),
    ...(istStatisch(dienst.type)
      ? { routes: routenListe(nachRang(anhang.routen), renderMaske(datei?.routes)), headers: sortiertJson(kopfzeilenListe(anhang.kopfzeilen, renderMaske(datei?.headers))) }
      : { disk: scheibe(dienst.serviceDetails.disk) }),
  };
}

function dateiDatenbankFelder(datenbank) {
  const felder = tabelle(datenbank, DATENBANK_FELDER);
  const gesetzt = Object.entries(felder).map(([feld, wert]) => [feld, wert ?? FEHLT_IN_DATEI]);
  return {
    ...Object.fromEntries(gesetzt),
    postgresMajorVersion: text(datenbank.postgresMajorVersion) ?? FEHLT_IN_DATEI,
    readReplicas: (datenbank.readReplicas ?? []).map(({ name }) => name).sort(),
  };
}

function renderDatenbankFelder(datenbank) {
  if (datenbank.version === undefined || datenbank.version === null) throw new Unvollstaendig("Version von " + datenbank.name);
  return {
    ...tabelle(datenbank, DATENBANK_FELDER, {}),
    diskSizeGB: datenbank.diskSizeGB ?? FEHLT_IN_DATEI,
    postgresMajorVersion: text(datenbank.version),
    readReplicas: (datenbank.readReplicas ?? []).map(({ name }) => name).sort(),
  };
}

function hatWert(wert) {
  return wert !== undefined && wert !== null && String(wert) !== "";
}

function ohneKommentar(wert) {
  return wert.replace(NACH_KOMMENTAR, "").trim();
}

function beispielNamen(inhalt) {
  const treffer = inhalt.split("\n").map((zeile) => BEISPIEL_ZEILE.exec(zeile));
  return treffer
    .filter((zeile) => zeile !== null && ohneKommentar(zeile[2]) !== "")
    .map(([, name]) => name);
}

function dateiVariablen(dienst) {
  return (dienst.envVars ?? []).filter((eintrag) => typeof eintrag?.key === "string");
}

function dateiGruppen(yaml) {
  const links = (yaml?.services ?? []).flatMap((dienst) =>
    (dienst.envVars ?? []).filter((eintrag) => typeof eintrag?.fromGroup === "string").map((eintrag) => [eintrag.fromGroup, dienst.name]),
  );
  const namen = new Set([...(yaml?.envVarGroups ?? []).map(({ name }) => name), ...links.map(([gruppe]) => gruppe)]);
  return [...namen].map((name) => ({ name, dienste: links.filter(([gruppe]) => gruppe === name).map(([, dienst]) => dienst).sort() }));
}

function dateiInfo(yaml, beispiel) {
  const dienste = (yaml?.services ?? []).filter((dienst) => dienst.type !== "keyvalue");
  const eintraege = dienste.flatMap(dateiVariablen);
  const mitWert = eintraege.filter(({ value }) => hatWert(value)).map(({ key }) => key);
  return {
    dienste,
    datenbanken: yaml?.databases ?? [],
    speicher: (yaml?.services ?? []).filter((dienst) => dienst.type === "keyvalue").map(({ name }) => name),
    gruppen: dateiGruppen(yaml),
    geheim: new Set(eintraege.filter(({ sync, value }) => sync === false || value === undefined || value === null).map(({ key }) => key)),
    oeffentlich: new Set([...mitWert, ...beispielNamen(beispiel)]),
  };
}

function dateiEinlesen() {
  let yaml;
  let beispiel;
  try {
    yaml = parse(readFileSync("render.yaml", "utf8"));
    beispiel = readFileSync(".env.example", "utf8");
  } catch {
    throw new Unvollstaendig("render.yaml oder .env.example nicht lesbar");
  }
  return dateiInfo(yaml, beispiel);
}

function zeigbar(name, wert, info) {
  if (wert === "") return true;
  const frei = info.oeffentlich.has(name) && !info.geheim.has(name) && !UEBERHOLT.has(name);
  return frei && !NAME_GEHEIM.test(name) && !geheimartig(wert);
}

function bereinigeVariablen(roh, info, name) {
  const dateiWerte = new Map(dateiVariablen(info.dienste.find((dienst) => dienst.name === name) ?? {}).map(({ key, value }) => [key, value]));
  const verborgen = (key, wert) => (dateiWerte.has(key) && dateiWerte.get(key) !== undefined && String(dateiWerte.get(key)) === wert ? verborgenMarke(wert) : null);
  const zeilen = roh.map(({ key, value }) => {
    if (typeof key !== "string") throw new Unvollstaendig("Umgebungsvariablen");
    const wert = hatWert(value) ? String(value) : "";
    return [key, zeigbar(key, wert, info) ? wert : verborgen(key, wert)];
  });
  return Object.fromEntries(zeilen);
}

function bereinigeDienst(roh, info) {
  const { dienst, variablen, domains, routen, kopfzeilen } = roh;
  const eigene = domains.filter((domain) => !domain.redirectForName).map((domain) => domain.name);
  return {
    name: dienst.name,
    felder: renderDienstFelder(dienst, { domains: eigene, routen, kopfzeilen, datei: info.dienste.find(({ name }) => name === dienst.name) }),
    variablen: bereinigeVariablen(variablen, info, dienst.name),
  };
}

function bereinigeDatenbank(datenbank) {
  const liste = datenbank.ipAllowList;
  return {
    name: datenbank.name,
    felder: renderDatenbankFelder(datenbank),
    freigabeliste: Array.isArray(liste) && liste.length > 0 ? "gesetzt" : "nicht gesetzt",
  };
}

function gruppenUndSpeicher(roh) {
  const namen = new Set(roh.dienste.map(({ dienst }) => dienst.name));
  const verknuepft = (serviceLinks) => (serviceLinks ?? []).map((link) => link?.name).filter((name) => namen.has(name));
  const gruppen = roh.gruppen.map(({ name, serviceLinks }) => ({ name, dienste: verknuepft(serviceLinks).sort() }));
  const hermesGruppen = gruppen.filter(({ dienste }) => dienste.length > 0);
  const speicher = roh.speicher.filter(({ name }) => HERMES_DATENBANK.test(name)).map(({ name }) => ({ name }));
  return {
    gruppen: hermesGruppen,
    fremdeGruppen: gruppen.length - hermesGruppen.length,
    speicher,
    fremderSpeicher: roh.speicher.length - speicher.length,
  };
}

function bereinigen(roh, info) {
  const hermesDatenbanken = roh.datenbanken.filter(({ name }) => HERMES_DATENBANK.test(name));
  return {
    version: STAND_VERSION,
    dienste: roh.dienste.map((dienst) => bereinigeDienst(dienst, info)),
    fremdeDienste: roh.fremdeDienste,
    datenbanken: hermesDatenbanken.map(bereinigeDatenbank),
    uebrigeDatenbanken: roh.datenbanken.length - hermesDatenbanken.length,
    ...gruppenUndSpeicher(roh),
  };
}

function istHermes(dienst) {
  return typeof dienst.repo === "string" && HERMES_REPO.test(dienst.repo);
}

async function renderLesen({ renderUrl, renderSchluessel }) {
  const kopf = { authorization: "Bearer " + renderSchluessel };
  const holen = async (pfad, huelle, stelle) => {
    const eintraege = await renderListe(renderUrl + pfad, kopf, huelle);
    if (eintraege === null) throw new Unvollstaendig(stelle);
    return eintraege;
  };
  const alle = await holen("/services", "service", "Dienste");
  const hermes = alle.filter(istHermes);
  const einzeln = async (dienst) => {
    if (typeof dienst.id !== "string" || typeof dienst.name !== "string" || !dienst.serviceDetails) {
      throw new Unvollstaendig("Einzelheiten eines Dienstes");
    }
    const pfad = "/services/" + encodeURIComponent(dienst.id);
    const statisch = istStatisch(dienst.type);
    const [variablen, domains, routen, kopfzeilen] = await Promise.all([
      holen(pfad + "/env-vars", "envVar", "Variablen von " + dienst.name),
      holen(pfad + "/custom-domains", "customDomain", "Domains von " + dienst.name),
      statisch ? holen(pfad + "/routes", "route", "Routen von " + dienst.name) : [],
      statisch ? holen(pfad + "/headers", "header", "Header von " + dienst.name) : [],
    ]);
    return { dienst, variablen, domains, routen, kopfzeilen };
  };
  const [dienste, datenbanken, gruppen, speicher] = await Promise.all([
    Promise.all(hermes.map(einzeln)),
    holen("/postgres", "postgres", "Datenbanken"),
    holen("/env-groups", "envGroup", "Umgebungsgruppen"),
    holen("/key-value", "keyValue", "Key-Value-Speicher"),
  ]);
  return { dienste, fremdeDienste: alle.length - hermes.length, datenbanken, gruppen, speicher };
}

function variablenUnterschiede(eintraege, ist) {
  const dateiNamen = new Set(eintraege.map(({ key }) => key));
  const anders = (key, wert) => ist[key] === null || (ist[key] !== verborgenMarke(wert) && String(wert) !== ist[key]);
  const weicht = ({ key, value }) =>
    UEBERHOLT.has(key) || !Object.hasOwn(ist, key) || (value !== undefined && anders(key, value));
  const nurRender = Object.keys(ist).filter((name) => !dateiNamen.has(name));
  return {
    unterschiede: [
      ...eintraege.filter(weicht).map(({ key }) => key),
      ...nurRender.filter((name) => !UEBERHOLT.has(name)),
    ],
    ueberholt: nurRender.filter((name) => UEBERHOLT.has(name)),
  };
}

function felderUnterschiede(datei, ist) {
  return Object.keys(datei).filter(
    (feld) => datei[feld] !== undefined && JSON.stringify(datei[feld]) !== JSON.stringify(ist[feld]),
  );
}

function dienstVergleich(dienst, ist) {
  const felder = felderUnterschiede(dateiDienstFelder(dienst), ist.felder);
  const variablen = variablenUnterschiede(dateiVariablen(dienst), ist.variablen);
  return { namen: [...felder, ...variablen.unterschiede], ueberholt: variablen.ueberholt };
}

function datenbankVergleich(datenbank, ist) {
  const planGleich = (felder) => ({ ...felder, plan: typeof felder.plan === "string" ? felder.plan.replaceAll("_", "-") : felder.plan });
  const felder = felderUnterschiede(planGleich(dateiDatenbankFelder(datenbank)), planGleich(ist.felder));
  return datenbank.ipAllowList === undefined ? felder : [...felder, "ipAllowList"];
}

function zielZeilen(ziel, namen) {
  return namen.map((name) => `${ziel}: ${name}`);
}

function fehlend(dateiNamen, istNamen) {
  return [
    ...dateiNamen.filter((name) => !istNamen.includes(name)).map((name) => `${name}: fehlt bei Render`),
    ...istNamen.filter((name) => !dateiNamen.includes(name)).map((name) => `${name}: fehlt in render.yaml`),
  ];
}

function dienstZeilen(info, stand) {
  const gemeinsam = info.dienste.filter(({ name }) => stand.dienste.some((ist) => ist.name === name));
  const ergebnisse = gemeinsam.map((dienst) => ({
    ziel: dienst.name,
    ...dienstVergleich(dienst, stand.dienste.find((ist) => ist.name === dienst.name)),
  }));
  return {
    zeilen: [
      ...fehlend(
        info.dienste.map(({ name }) => name),
        stand.dienste.map(({ name }) => name),
      ),
      ...ergebnisse.flatMap(({ ziel, namen }) => zielZeilen(ziel, namen)),
    ],
    ueberholt: ergebnisse.flatMap(({ ziel, ueberholt }) => zielZeilen(ziel, ueberholt)),
  };
}

function datenbankZeilen(info, stand) {
  const hermes = info.datenbanken.filter(({ name }) => HERMES_DATENBANK.test(name));
  const gemeinsam = hermes.filter(({ name }) => stand.datenbanken.some((ist) => ist.name === name));
  return [
    ...fehlend(
      hermes.map(({ name }) => name),
      stand.datenbanken.map(({ name }) => name),
    ),
    ...gemeinsam.flatMap((datenbank) =>
      zielZeilen(datenbank.name, datenbankVergleich(datenbank, stand.datenbanken.find((ist) => ist.name === datenbank.name))),
    ),
  ];
}

function gruppenZeilen(info, stand) {
  const gemeinsam = info.gruppen.filter(({ name }) => stand.gruppen.some((ist) => ist.name === name));
  const verknuepfung = gemeinsam
    .filter((gruppe) => {
      const ist = stand.gruppen.find(({ name }) => name === gruppe.name);
      return JSON.stringify(gruppe.dienste) !== JSON.stringify(ist.dienste);
    })
    .map(({ name }) => `Umgebungsgruppe ${name}: Verknüpfung`);
  const namen = (liste) => liste.map(({ name }) => name);
  return [
    ...fehlend(namen(info.gruppen), namen(stand.gruppen)).map((zeile) => "Umgebungsgruppe " + zeile),
    ...verknuepfung,
    ...fehlend(info.speicher, namen(stand.speicher)).map((zeile) => "Key-Value-Speicher " + zeile),
  ];
}

function hinweisZeilen(stand) {
  return [
    ...(stand.fremdeGruppen > 0 ? [`${stand.fremdeGruppen} fremde Umgebungsgruppen (nur gezählt)`] : []),
    ...(stand.fremderSpeicher > 0 ? [`${stand.fremderSpeicher} fremde Key-Value-Speicher (nur gezählt)`] : []),
    ...(stand.fremdeDienste > 0 ? [`${stand.fremdeDienste} fremde Dienste gehören nicht zu Hermes (nur gezählt)`] : []),
    ...(stand.uebrigeDatenbanken > 0 ? [`${stand.uebrigeDatenbanken} übrige Datenbanken gehören nicht zu Hermes (nur gezählt)`] : []),
    ...stand.gruppen.map(({ name }) => `Hinweis: Umgebungsgruppe ${name} ist verknüpft`),
    ...stand.speicher.map(({ name }) => `Hinweis: Key-Value-Speicher ${name} ist vorhanden`),
  ];
}

function vergleichen(info, stand) {
  const dienste = dienstZeilen(info, stand);
  return {
    unterschiede: [...dienste.zeilen, ...datenbankZeilen(info, stand), ...gruppenZeilen(info, stand)],
    hinweise: hinweisZeilen(stand),
    ueberholt: dienste.ueberholt,
  };
}

function maskieren(wert, alsEigenschaft) {
  const daten = wert.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return alsEigenschaft ? daten.replaceAll(":", "%3A").replaceAll(",", "%2C") : daten;
}

function unicodeEinheit(zeichen, stelle) {
  return "\\u" + zeichen.charCodeAt(stelle).toString(HEX).padStart(HEX_STELLEN, "0");
}

function nurAscii(json) {
  const alsEinheiten = (zeichen) => Array.from({ length: zeichen.length }, (_leer, stelle) => unicodeEinheit(zeichen, stelle)).join("");
  return json.replace(/\P{ASCII}/gu, alsEinheiten);
}

function randLeerzeichen(teil) {
  return teil.replace(/^ +| +$/g, (leer) => "\\u0020".repeat(leer.length));
}

function anmerkungenSchreiben(stand) {
  const json = nurAscii(JSON.stringify(stand));
  const anzahl = Math.ceil(json.length / TEIL_ZEICHEN);
  if (anzahl > TEILE_HOECHSTENS) throw new Unvollstaendig("der Ist-Stand braucht mehr als zehn Anmerkungen");
  for (let nummer = 1; nummer <= anzahl; nummer += 1) {
    const teil = randLeerzeichen(json.slice((nummer - 1) * TEIL_ZEICHEN, nummer * TEIL_ZEICHEN));
    const titel = maskieren(`render-abgleich Ist-Stand ${nummer} von ${anzahl}`, true);
    console.log(`::notice title=${titel}::${maskieren(teil, false)}`);
  }
}

function teilLesen(anmerkung) {
  const treffer = TEIL_TITEL.exec(anmerkung?.title ?? "");
  const gueltig = anmerkung?.annotation_level === "notice" && treffer !== null && typeof anmerkung.message === "string";
  return gueltig ? { nummer: Number(treffer[1]), von: Number(treffer[2]), text: anmerkung.message } : null;
}

function standAusAnmerkungen(anmerkungen) {
  const teile = (Array.isArray(anmerkungen) ? anmerkungen : []).map(teilLesen).filter(Boolean);
  const von = teile[0]?.von;
  const vollstaendig = von > 0 && teile.length === von && teile.every((teil) => teil.von === von);
  const nummern = new Set(teile.map(({ nummer }) => nummer));
  if (!vollstaendig || nummern.size !== von || teile.some(({ nummer }) => nummer < 1 || nummer > von)) {
    throw new Unvollstaendig("dem gespeicherten Ist-Stand fehlen Teile");
  }
  const json = teile.sort((links, rechts) => links.nummer - rechts.nummer).map(({ text: stueck }) => stueck).join("");
  return standPruefen(json);
}

function standPruefen(json) {
  let stand;
  try {
    stand = JSON.parse(json);
  } catch {
    throw new Unvollstaendig("der gespeicherte Ist-Stand ist unlesbar");
  }
  const aufbau = [stand?.dienste, stand?.datenbanken, stand?.gruppen, stand?.speicher].every(Array.isArray);
  if (stand?.version !== STAND_VERSION || !aufbau) throw new Unvollstaendig("der gespeicherte Ist-Stand hat einen unbekannten Aufbau");
  return stand;
}

function einstellungen() {
  const ausgabe = {
    melde: (_art, daten) => console.error("Einstellung ungültig oder fehlt: " + daten.name),
    maskiere: () => undefined,
  };
  try {
    return einstellungenLesen("render-abgleich", env, ausgabe);
  } catch (fehler) {
    if (fehler instanceof Abbruch) throw new Unvollstaendig("Einstellungen");
    throw fehler;
  }
}

async function liveStand(info) {
  const werte = einstellungen();
  const stand = JSON.parse(JSON.stringify(bereinigen(await renderLesen(werte), info)));
  if (werte.inActions) anmerkungenSchreiben(stand);
  return stand;
}

function gespeicherterStand(argumente) {
  const [flag, pfad, ...rest] = argumente;
  if (flag !== "--ist" || pfad === undefined || rest.length > 0) throw new Unvollstaendig("Aufruf: --ist <datei>");
  try {
    return JSON.parse(readFileSync(pfad, "utf8"));
  } catch {
    throw new Unvollstaendig("die Datei mit dem Ist-Stand ist unlesbar");
  }
}

function berichten({ unterschiede, hinweise, ueberholt }) {
  for (const zeile of unterschiede) console.log(zeile);
  for (const zeile of hinweise) console.log(zeile);
  if (unterschiede.length === 0) console.log("Keine Unterschiede zwischen Render und render.yaml.");
  if (ueberholt.length === 0) return;
  console.log("Variablen, die bei Render überholt sind (kein Unterschied, nur Name):");
  for (const zeile of ueberholt) console.log(zeile);
}

async function ausfuehren(argumente) {
  const info = dateiEinlesen();
  const stand = argumente.length === 0 ? await liveStand(info) : standAusAnmerkungen(gespeicherterStand(argumente));
  const ergebnis = vergleichen(info, stand);
  berichten(ergebnis);
  return ergebnis.unterschiede.length === 0 ? EXIT_GLEICH : EXIT_UNTERSCHIEDE;
}

async function haupt() {
  try {
    process.exitCode = await ausfuehren(argv.slice(ERSTES_ARGUMENT));
  } catch (fehler) {
    console.error(fehler instanceof Unvollstaendig ? fehler.message : "Der Abgleich ist unerwartet abgebrochen.");
    process.exitCode = EXIT_UNVOLLSTAENDIG;
  }
}

await haupt();
