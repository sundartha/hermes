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
const HERMES_DATENBANK = /hermes|vodafone/i;
const BEISPIEL_ZEILE = /^\s*([A-Za-z][A-Za-z0-9_]*)=(.*)$/;
const NACH_KOMMENTAR = /\s+#.*$/;
const TEIL_TITEL = /Ist-Stand (\d+) von (\d+)$/;
const NAME_GEHEIM = /secret|passw|private|credential|api_?key|salt|signing|dsn|_key$|_token$|^token(?:_|$)/i;
const WERT_GEHEIM = [
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk|ghp|gho|ghs|whsec)[-_][A-Za-z0-9_-]{8,}/,
  /[A-Za-z0-9_-]{24,}/,
  /(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{16,}/,
  /\+?\d(?:[\s().-]?\d){8,}/,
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
  return { feld, datei, render, standard, maskiert: false };
}

function befehl(feld, pfade) {
  return { ...spalte(feld, pfade, ""), maskiert: true };
}

const SERVER_FELDER = [
  spalte("branch", ["branch", "branch"], "master"),
  spalte("rootDir", ["rootDir", "rootDir"], ""),
  spalte("region", ["region", "serviceDetails.region"], "oregon"),
  spalte("plan", ["plan", "serviceDetails.plan"], "starter"),
  spalte("numInstances", ["numInstances", "serviceDetails.numInstances"], 1),
  spalte("runtime", ["runtime|env", "serviceDetails.runtime|serviceDetails.env"], undefined),
  befehl("buildCommand", ["buildCommand", "serviceDetails.envSpecificDetails.buildCommand"]),
  befehl("startCommand", ["startCommand", "serviceDetails.envSpecificDetails.startCommand"]),
  befehl("preDeployCommand", ["preDeployCommand", "serviceDetails.envSpecificDetails.preDeployCommand"]),
  spalte("healthCheckPath", ["healthCheckPath", "serviceDetails.healthCheckPath"], ""),
  spalte("maxShutdownDelaySeconds", ["maxShutdownDelaySeconds", "serviceDetails.maxShutdownDelaySeconds"], ABSCHALT_FRIST),
  spalte("renderSubdomainPolicy", ["renderSubdomainPolicy", "serviceDetails.renderSubdomainPolicy"], "enabled"),
];
const STATISCHE_FELDER = [
  spalte("branch", ["branch", "branch"], "master"),
  spalte("rootDir", ["rootDir", "rootDir"], ""),
  befehl("buildCommand", ["buildCommand", "serviceDetails.buildCommand"]),
  spalte("staticPublishPath", ["staticPublishPath", "serviceDetails.publishPath"], ""),
  spalte("renderSubdomainPolicy", ["renderSubdomainPolicy", "serviceDetails.renderSubdomainPolicy"], "enabled"),
];
const DATENBANK_FELDER = [
  spalte("plan", ["plan", "plan"], undefined),
  spalte("region", ["region", "region"], "oregon"),
  spalte("databaseName", ["databaseName", "databaseName"], undefined),
  spalte("user", ["user", "databaseUser"], undefined),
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
  return WERT_GEHEIM.some((muster) => muster.test(wert));
}

function oeffentlich(wert) {
  return typeof wert !== "string" || wert === "" || !geheimartig(wert);
}

function maskiere(wert) {
  return oeffentlich(wert) ? wert : null;
}

function tabelle(quelle, felder, seite) {
  const maske = seite === "render" ? maskiere : (wert) => wert;
  const zeilen = felder.map((eintrag) => {
    const wert = lies(quelle, eintrag[seite]) ?? eintrag.standard;
    return [eintrag.feld, eintrag.maskiert ? maske(wert) : wert];
  });
  return Object.fromEntries(zeilen);
}

function filterFelder(filter) {
  return { paths: sortiert(filter?.paths), ignoredPaths: sortiert(filter?.ignoredPaths) };
}

function scheibe(platte) {
  return platte ? { name: platte.name, mountPath: platte.mountPath, sizeGB: platte.sizeGB } : null;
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
  const gleich = (wert) => wert;
  return {
    ...tabelle(dienst, felder, "datei"),
    type: typ,
    autoDeployTrigger: dateiAuslieferung(dienst),
    buildFilter: filterFelder(dienst.buildFilter),
    domains: sortiert(dienst.domains),
    previews: dienst.previews?.generation ?? "off",
    ...(istStatisch(typ)
      ? { routes: routenListe(dienst.routes, gleich), headers: kopfzeilenListe(dienst.headers, gleich) }
      : { disk: scheibe(dienst.disk) }),
  };
}

function renderAuslieferung(dienst) {
  return dienst.autoDeployTrigger ?? (dienst.autoDeploy === "yes" ? "commit" : "off");
}

function renderVorschau({ serviceDetails: details }) {
  const alt = details.pullRequestPreviewsEnabled === "yes" ? "automatic" : "off";
  return details.previews?.generation ?? alt;
}

function renderDienstFelder(dienst, anhang) {
  const felder = istStatisch(dienst.type) ? STATISCHE_FELDER : SERVER_FELDER;
  return {
    ...tabelle(dienst, felder, "render"),
    type: dienst.type,
    autoDeployTrigger: renderAuslieferung(dienst),
    buildFilter: filterFelder(dienst.buildFilter),
    domains: sortiert(anhang.domains),
    previews: renderVorschau(dienst),
    ...(istStatisch(dienst.type)
      ? { routes: routenListe(anhang.routen, maskiere), headers: kopfzeilenListe(anhang.kopfzeilen, maskiere) }
      : { disk: scheibe(dienst.serviceDetails.disk) }),
  };
}

function dateiDatenbankFelder(datenbank) {
  return {
    ...tabelle(datenbank, DATENBANK_FELDER, "datei"),
    postgresMajorVersion: text(datenbank.postgresMajorVersion),
    readReplicas: (datenbank.readReplicas ?? []).map(({ name }) => name).sort(),
  };
}

function renderDatenbankFelder(datenbank) {
  return {
    ...tabelle(datenbank, DATENBANK_FELDER, "render"),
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

function dateiInfo(yaml, beispiel) {
  const dienste = (yaml?.services ?? []).filter((dienst) => dienst.type !== "keyvalue");
  const eintraege = dienste.flatMap(dateiVariablen);
  const mitWert = eintraege.filter(({ value }) => hatWert(value)).map(({ key }) => key);
  return {
    dienste,
    datenbanken: yaml?.databases ?? [],
    geheim: new Set(eintraege.filter(({ sync }) => sync === false).map(({ key }) => key)),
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

function bereinigeVariablen(roh, info) {
  const zeilen = roh.map(({ key, value }) => {
    if (typeof key !== "string") throw new Unvollstaendig("Umgebungsvariablen");
    const wert = hatWert(value) ? String(value) : "";
    return [key, zeigbar(key, wert, info) ? wert : null];
  });
  return Object.fromEntries(zeilen);
}

function bereinigeDienst(roh, info) {
  const { dienst, variablen, domains, routen, kopfzeilen } = roh;
  const eigene = domains.filter((domain) => !domain.redirectForName).map((domain) => domain.name);
  return {
    name: dienst.name,
    felder: renderDienstFelder(dienst, { domains: eigene, routen, kopfzeilen }),
    variablen: bereinigeVariablen(variablen, info),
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

function bereinigen(roh, info) {
  const hermesDatenbanken = roh.datenbanken.filter(({ name }) => HERMES_DATENBANK.test(name));
  return {
    version: STAND_VERSION,
    dienste: roh.dienste.map((dienst) => bereinigeDienst(dienst, info)),
    fremdeDienste: roh.fremdeDienste,
    datenbanken: hermesDatenbanken.map(bereinigeDatenbank),
    uebrigeDatenbanken: roh.datenbanken.length - hermesDatenbanken.length,
    gruppen: roh.gruppen.map(({ name, serviceLinks }) => ({ name, dienste: (serviceLinks ?? []).map((link) => link.name) })),
    speicher: roh.speicher.map(({ name }) => ({ name })),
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
  const dienste = [];
  for (const dienst of hermes) {
    if (typeof dienst.id !== "string" || typeof dienst.name !== "string" || !dienst.serviceDetails) {
      throw new Unvollstaendig("Einzelheiten eines Dienstes");
    }
    const pfad = "/services/" + encodeURIComponent(dienst.id);
    const statisch = istStatisch(dienst.type);
    dienste.push({
      dienst,
      variablen: await holen(pfad + "/env-vars", "envVar", "Variablen von " + dienst.name),
      domains: await holen(pfad + "/custom-domains", "customDomain", "Domains von " + dienst.name),
      routen: statisch ? await holen(pfad + "/routes", "route", "Routen von " + dienst.name) : [],
      kopfzeilen: statisch ? await holen(pfad + "/headers", "header", "Header von " + dienst.name) : [],
    });
  }
  return {
    dienste,
    fremdeDienste: alle.length - hermes.length,
    datenbanken: await holen("/postgres", "postgres", "Datenbanken"),
    gruppen: await holen("/env-groups", "envGroup", "Umgebungsgruppen"),
    speicher: await holen("/key-value", "keyValue", "Key-Value-Speicher"),
  };
}

function variablenUnterschiede(eintraege, ist) {
  const dateiNamen = new Set(eintraege.map(({ key }) => key));
  const weicht = ({ key, value }) =>
    UEBERHOLT.has(key) || !Object.hasOwn(ist, key) || (value !== undefined && String(value) !== ist[key]);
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
  const felder = felderUnterschiede(dateiDatenbankFelder(datenbank), ist.felder);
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

function hinweisZeilen(stand) {
  return [
    ...(stand.fremdeDienste > 0 ? [`${stand.fremdeDienste} fremde Dienste gehören nicht zu Hermes (nur gezählt)`] : []),
    ...(stand.uebrigeDatenbanken > 0 ? [`${stand.uebrigeDatenbanken} übrige Datenbanken gehören nicht zu Hermes (nur gezählt)`] : []),
    ...stand.gruppen.map(({ name }) => `Hinweis: Umgebungsgruppe ${name} ist verknüpft`),
    ...stand.speicher.map(({ name }) => `Hinweis: Key-Value-Speicher ${name} ist vorhanden`),
  ];
}

function vergleichen(info, stand) {
  const dienste = dienstZeilen(info, stand);
  return {
    unterschiede: [...dienste.zeilen, ...datenbankZeilen(info, stand)],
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

function anmerkungenSchreiben(stand) {
  const json = nurAscii(JSON.stringify(stand));
  const anzahl = Math.ceil(json.length / TEIL_ZEICHEN);
  if (anzahl > TEILE_HOECHSTENS) throw new Unvollstaendig("der Ist-Stand braucht mehr als zehn Anmerkungen");
  for (let nummer = 1; nummer <= anzahl; nummer += 1) {
    const teil = json.slice((nummer - 1) * TEIL_ZEICHEN, nummer * TEIL_ZEICHEN);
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
