import { readFileSync } from "node:fs";
import process, { env } from "node:process";

import { parse } from "yaml";

import { Abbruch } from "./deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "./deploy-weg/einstellungen.mjs";
import { renderListe } from "./deploy-weg/netz.mjs";

const EXIT_GLEICH = 0;
const EXIT_UNTERSCHIEDE = 1;
const EXIT_UNVOLLSTAENDIG = 2;
const HERMES_REPO = "https://github.com/sundartha/hermes";
const SERVER_ARTEN = ["web_service", "private_service", "background_worker"];
const DATEI_ARTEN = new Map([
  ["web", "web_service"],
  ["pserv", "private_service"],
  ["worker", "background_worker"],
  ["cron", "cron_job"],
  ["static", "static_site"],
]);
const NICHT_VERGLICHEN = "Hermes-Dienste anderer Art (Cron-Jobs; noch nicht verglichen, fehlende werden genannt): ";
const FREMD_DATENBANKEN = "Fremde Datenbanken bei Render (nicht verglichen): ";
const SPEICHER_ZEILE = "Key-Value-Speicher bei Render: ";
const SPEICHER_ARTEN = ["keyvalue", "redis"];
const SPEICHER_STANDARDS = { plan: "starter", maxmemoryPolicy: "allkeys_lru" };
const HERMES_NAME = /hermes|vodafone/i;
const ALLE_ADRESSEN = "0.0.0.0/0";
const IP_EINGESCHRAENKT = "eingeschränkt";
const SCHEMA_DATEI = new URL("./render-api/render-public-api-1.json", import.meta.url);
const SCHEMA_QUELLE = "https://api-docs.render.com/openapi/render-public-api-1.json";
const SCHEMA_ABGERUFEN = "2026-12-21";
const SCHEMA_KOPF = `Die Antwort von Render widerspricht dem Schema (${SCHEMA_QUELLE}, Stand ${SCHEMA_ABGERUFEN}): `;
const DETAIL_SCHEMAS = new Map([
  ["static_site", "staticSiteDetails"],
  ["web_service", "webServiceDetails"],
  ["private_service", "privateServiceDetails"],
  ["background_worker", "backgroundWorkerDetails"],
  ["cron_job", "cronJobDetails"],
]);
const SCHEMA_WOERTER = new Set([
  "$ref", "type", "nullable", "required", "properties", "items", "allOf", "oneOf", "enum", "format",
  "pattern", "minimum", "maximum", "default", "description", "example", "deprecated", "title", "readOnly",
]);
const TYPEN = new Map([
  ["object", (wert) => wert !== null && typeof wert === "object" && !Array.isArray(wert)],
  ["array", Array.isArray],
  ["string", (wert) => typeof wert === "string"],
  ["boolean", (wert) => typeof wert === "boolean"],
  ["integer", Number.isInteger],
  ["number", (wert) => typeof wert === "number"],
]);
const MIT_DOMAINS = new Set(["web_service", "static_site"]);
const ROUTEN = ["type", "source", "destination"];
const KOPFZEILEN = ["path", "name", "value"];
const FREMD_ZEIT = "Fremde Dienste bei Render (nicht verglichen): ";
const UEBERHOLT_KOPF = "Variablen, die bei Render überholt sind (kein Unterschied):";
const UEBERHOLT = new Set([
  "ELEVENLABS_INBOUND_ENABLED",
  "BUDGET_WATCHDOG_INTERVAL_MS",
  "MAX_BUDGET_EUR",
  "DEFAULT_TENANT_BUDGET_CENTS",
  "PLATFORM_SPEND_WARN_PERCENT",
  "BUDGET_MONTH_ENABLED",
  "COST_TRUING_REQUIRED_RECORD_TYPES",
]);
const OEFFENTLICH = new Set([
  "TELNYX_API_BASE", "ELEVENLABS_PLAY_TTS_ENABLED", "ELEVENLABS_MODEL", "ELEVENLABS_API_BASE",
  "ELEVENLABS_OUTPUT_FORMAT", "ELEVENLABS_SYNTH_TIMEOUT_MS", "ELEVENLABS_SYNTH_TOTAL_TIMEOUT_MS",
  "ELEVENLABS_TTS_TOKEN_TTL_MS", "ELEVENLABS_TENANT_TOKEN_REQUIRED", "ELEVENLABS_RESULT_POLL_MS",
  "ELEVENLABS_ENVIRONMENT", "ELEVENLABS_INBOUND_BEGRUESSUNGSLAUT_ENABLED", "BOOTSTRAP_PROVIDER",
  "OUTBOUND_FROZEN", "ALLOWED_COUNTRY_CODES", "MAX_CALLS_PER_HOUR", "PER_TARGET_CALL_CAP",
  "PER_TARGET_WINDOW_MS", "MAX_NUMBERS", "MAX_NUMBERS_PER_TENANT", "PROVISIONING_ENABLED",
  "PROVISIONING_COUNTRY", "PROVISIONING_REDRIVE_MAX_AGE_MS", "STRIPE_API_BASE", "PAYMENT_CURRENCY",
  "PROVIDER_CURRENCY", "PROVIDER_TO_BUCKET_RATE_MICRO", "COST_TRUING_SWEEP_INTERVAL_MS",
  "MINUTEN_STARTER", "MINUTEN_PRO", "PRICE_DRIFT_MIN_INTERVAL_MS",
  "PRICE_DRIFT_UNKNOWN_ESCALATE_AFTER", "STRIPE_CUSTOMER_RETRY_DELAY_MS", "CLAUDE_MODEL",
  "LLM_PROVIDER", "PRECALL_BRIEFING_ENABLED", "PRECALL_BRIEFING_MODEL",
  "PRECALL_BRIEFING_TIMEOUT_MS", "CALL_SUMMARY_TIMEOUT_MS", "RESEARCH_ENABLED",
  "RESEARCH_SEARCH_FEE_CENTS", "LOOKUP_ENABLED", "LOOKUP_SEARCH_FEE_CENTS", "CONSULT_ENABLED",
  "IN_CALL_CONSULT_ENABLED", "CONSULT_WAIT_MS", "CONSULT_OPEN_MS", "EL_CONSULT_DELIVERY_MS",
  "EL_CONSULT_ACK_MS", "EL_CONSULT_ANSWER_MS", "THINKING_SIGNAL_ENABLED", "OUTAGE_ALERT_WINDOW_MS",
  "OUTAGE_ALERT_MIN_FAILURES", "OUTAGE_ALERT_MIN_ATTEMPTS", "OUTAGE_ALERT_FAIL_SHARE_PERCENT",
  "OUTAGE_ALERT_DEBOUNCE_MS", "OUTAGE_ALERT_RETRY_MS", "OUTAGE_ALERT_SELF_TEST_INTERVAL_MS",
  "INBOUND_OUTAGE_ALERT_WINDOW_MS", "INBOUND_OUTAGE_ALERT_MIN_FAILURES",
  "INBOUND_OUTAGE_ALERT_MIN_ATTEMPTS", "INBOUND_OUTAGE_ALERT_FAIL_SHARE_PERCENT",
  "PLATFORM_HOLD_ESCALATION_MAX_AGE_MS", "TTS_CHARACTER_QUOTA", "TTS_CHARACTER_QUOTA_WARN_PERCENT",
  "TTS_QUOTA_CYCLE_ANCHOR_DAY", "PLATFORM_FIXED_COST_CENTS_PER_MONTH", "NUMBER_MONTHLY_COST_CENTS",
  "LLM_REQUEST_TIMEOUT_MS", "LLM_MAX_RETRIES", "LLM_BACKOFF_MS", "LLM_BREAKER_THRESHOLD",
  "LLM_BREAKER_WINDOW_MS", "LLM_BREAKER_COOLDOWN_MS", "LLM_BILLING_LATCH_COOLDOWN_MS",
  "METRICS_ENABLED", "LOG_REQUEST_ID", "SHUTDOWN_DRAIN_TIMEOUT_MS", "FAKE_ORIGINATE",
  "RATE_LIMIT_PER_MIN", "SERVER_INSTANCES", "CSRF_ENFORCE", "RETENTION_DAYS",
  "DIAGNOSTIC_RETENTION_DAYS", "EVIDENCE_RETENTION_DAYS", "WORKOS_API_BASE",
  "LOGIN_RATE_LIMIT_PER_MIN", "SESSION_TTL_SECONDS", "LOGIN_COOKIE_TTL_SECONDS", "MULTI_TENANT",
  "SELF_SERVICE_ENABLED", "WEB_DIST_DIR", "PUBLIC_URL", "PUBLIC_GATEWAY_URL",
]);
const ABSCHALT_STANDARD = 30;
const PLATTE_STANDARD_GB = 10;

class Unvollstaendig extends Error {
  constructor(stelle, kopf = "Der Stand bei Render ist nicht vollständig lesbar: ") {
    super(kopf + stelle);
    this.name = "Unvollstaendig";
  }
}

const sortiert = (liste) => [...(liste ?? [])].sort();
const text = (wert) => (wert === undefined || wert === null ? "" : String(wert));
const repoName = (adresse) => text(adresse).toLowerCase().replace(/\/$/, "").replace(/\.git$/, "");
const istServer = (art) => SERVER_ARTEN.includes(art);
const istVerglichen = (art) => istServer(art) || art === "static_site";

function eintraegeNormiert(eintraege, felder) {
  const zeilen = (eintraege ?? []).map((eintrag) => Object.fromEntries(felder.map((feld) => [feld, text(eintrag?.[feld])])));
  return zeilen.map((zeile) => JSON.stringify(zeile)).sort().map((zeile) => JSON.parse(zeile));
}

function routenNormiert(routen) {
  return [...(routen ?? [])]
    .sort((links, rechts) => (links?.priority ?? 0) - (rechts?.priority ?? 0))
    .map((eintrag) => Object.fromEntries(ROUTEN.map((feld) => [feld, text(eintrag?.[feld])])));
}

function seitenFelder(pfad, routen, kopfzeilen) {
  return {
    staticPublishPath: text(pfad),
    routes: routenNormiert(routen),
    headers: eintraegeNormiert(kopfzeilen, KOPFZEILEN),
  };
}

function ausloeser(trigger, an) {
  if (trigger !== undefined) return trigger;
  return an === false || an === "no" ? "off" : "commit";
}

function platte(eintrag) {
  const { name, mountPath, sizeGB = PLATTE_STANDARD_GB } = eintrag ?? {};
  return eintrag ? { name, mountPath, sizeGB } : null;
}

function filter(eintrag) {
  return { paths: sortiert(eintrag?.paths), ignoredPaths: sortiert(eintrag?.ignoredPaths) };
}

function vorschau(quelle) {
  if (quelle.previews?.generation !== undefined) return quelle.previews.generation;
  const an = quelle.pullRequestPreviewsEnabled;
  return an === true || an === "yes" ? "automatic" : "off";
}

const ziel = (kriterium) => (kriterium?.enabled ? kriterium.percentage : null);

function skalierung(quelle) {
  const auto = quelle.autoscaling;
  if (auto?.enabled === true) {
    const { cpu, memory } = auto.criteria ?? {};
    return { min: auto.min, max: auto.max, cpu: ziel(cpu), memory: ziel(memory) };
  }
  const { scaling } = quelle;
  if (!scaling) return null;
  return {
    min: scaling.minInstances,
    max: scaling.maxInstances,
    cpu: scaling.targetCPUPercent ?? null,
    memory: scaling.targetMemoryPercent ?? null,
  };
}

const STANDARDS = {
  branch: "master",
  rootDir: "",
  plan: "starter",
  region: "oregon",
  numInstances: 1,
  maxShutdownDelaySeconds: ABSCHALT_STANDARD,
  renderSubdomainPolicy: "enabled",
};
const TEXTE = ["buildCommand", "startCommand", "preDeployCommand", "healthCheckPath"];

const fehlt = (wert) => wert === undefined || wert === null;

function gemeinsam(quelle) {
  const standards = Object.entries(STANDARDS).map(([feld, standard]) => [feld, quelle[feld] ?? standard]);
  const texte = TEXTE.map((feld) => [feld, text(quelle[feld])]);
  return {
    ...Object.fromEntries([...standards, ...texte]),
    runtime: quelle.runtime ?? quelle.env,
    plan: planKennung(quelle.plan ?? STANDARDS.plan),
    previews: vorschau(quelle),
    scaling: skalierung(quelle),
    disk: platte(quelle.disk),
    buildFilter: filter(quelle.buildFilter),
    repo: repoName(quelle.repo ?? HERMES_REPO),
  };
}

function dateiFelder(dienst) {
  const art = dienst.runtime === "static" ? "static_site" : (DATEI_ARTEN.get(dienst.type) ?? dienst.type);
  const seite = art === "static_site" ? seitenFelder(dienst.staticPublishPath, dienst.routes, dienst.headers) : {};
  return {
    ...gemeinsam(dienst),
    ...seite,
    type: art,
    autoDeploy: ausloeser(dienst.autoDeployTrigger, dienst.autoDeploy),
    domains: sortiert(dienst.domains),
  };
}

function renderFelder(dienst, domains, seite) {
  const einzelheiten = dienst.serviceDetails;
  const { branch, rootDir, repo, buildFilter } = dienst;
  const quelle = { ...einzelheiten, ...einzelheiten.envSpecificDetails, branch, rootDir, repo, buildFilter };
  const seitenTeil = dienst.type === "static_site" ? seitenFelder(quelle.publishPath, seite.routen, seite.kopfzeilen) : {};
  return {
    ...gemeinsam(quelle),
    ...seitenTeil,
    type: dienst.type,
    autoDeploy: ausloeser(dienst.autoDeployTrigger, dienst.autoDeploy),
    domains,
  };
}

const NUR_SERVER = [
  "plan",
  "region",
  "numInstances",
  "runtime",
  "startCommand",
  "preDeployCommand",
  "healthCheckPath",
  "maxShutdownDelaySeconds",
  "renderSubdomainPolicy",
  "previews",
  "disk",
  "scaling",
];
const ALLE_FELDER = ["type", "repo", "branch", "rootDir", "buildCommand", "autoDeploy", "buildFilter", "domains"];
const NUR_SEITE = ["staticPublishPath", "routes", "headers", "previews", "renderSubdomainPolicy"];

function feldUnterschiede(name, datei, render) {
  const felder = [...ALLE_FELDER, ...(istServer(datei.type) ? NUR_SERVER : []), ...(datei.type === "static_site" ? NUR_SEITE : [])];
  const beideAuto = datei.scaling !== null && render.scaling !== null;
  return felder
    .filter((feld) => !(beideAuto && feld === "numInstances"))
    .filter((feld) => JSON.stringify(datei[feld]) !== JSON.stringify(render[feld]))
    .map((feld) => `${name}: ${feld}: ungleich`);
}

function dateiVariablen(dienst) {
  const doppelt = (key) => {
    throw new Unvollstaendig(`${dienst.name}: ${key}: doppelt in der Datei`, "Die Datei ist nicht eindeutig: ");
  };
  const variablen = new Map();
  const gruppen = [];
  for (const eintrag of dienst.envVars ?? []) {
    if (typeof eintrag.fromGroup === "string") gruppen.push(eintrag.fromGroup);
    else if (variablen.has(eintrag.key)) doppelt(eintrag.key);
    else variablen.set(eintrag.key, eintrag);
  }
  return { variablen, gruppen: sortiert(gruppen) };
}

function wertArt(schluessel, eintrag) {
  const hatWert = eintrag.value !== undefined || eintrag.generateValue !== undefined;
  if (!OEFFENTLICH.has(schluessel)) return hatWert || eintrag.sync !== false ? "Wert nicht öffentlich" : null;
  if (eintrag.generateValue !== undefined) return "Wert nicht öffentlich";
  return !hatWert && eintrag.sync !== false ? "Wert nicht angegeben" : null;
}

function dateiEintragBefunde(name, [schluessel, eintrag]) {
  const zeile = (art) => `${name}: ${schluessel}: ${art}`;
  const ueberholt = UEBERHOLT.has(schluessel) ? [zeile("überholte Variable in der Datei")] : [];
  const art = wertArt(schluessel, eintrag);
  return art === null ? ueberholt : [...ueberholt, zeile(art)];
}

function renderEintragArt(schluessel, eintrag, render) {
  if (wertArt(schluessel, eintrag) !== null) return null;
  if (!render.has(schluessel)) return "fehlt bei Render";
  return eintrag.value === undefined || text(eintrag.value) === render.get(schluessel) ? null : "ungleich";
}

function eintragUnterschiede(name, [schluessel, eintrag], render) {
  const art = renderEintragArt(schluessel, eintrag, render);
  return art === null ? [] : [`${name}: ${schluessel}: ${art}`];
}

const ipInDatei = (roh) => (roh.ipAllowList === undefined ? [] : [`${roh.name}: ipAllowList: in der Datei`]);

function dienstDateiBefunde(roh) {
  const { variablen } = dateiVariablen(roh);
  return [...ipInDatei(roh), ...[...variablen].flatMap((eintrag) => dateiEintragBefunde(roh.name, eintrag))];
}

function variablenUnterschiede(name, datei, render) {
  const unterschiede = [...datei].flatMap((eintrag) => eintragUnterschiede(name, eintrag, render));
  const nurRender = [...render.keys()].filter((schluessel) => !datei.has(schluessel));
  const ueberholt = nurRender.filter((schluessel) => UEBERHOLT.has(schluessel));
  const fehlt = nurRender.filter((schluessel) => !UEBERHOLT.has(schluessel));
  return {
    unterschiede: [...unterschiede, ...fehlt.map((schluessel) => `${name}: ${schluessel}: fehlt in der Datei`)],
    ueberholt: ueberholt.map((schluessel) => `${name}: ${schluessel}`),
  };
}

function gruppenUnterschiede(name, datei, render) {
  const nur = (links, rechts, art) =>
    links.filter((gruppe) => !rechts.includes(gruppe)).map((gruppe) => `${name}: envGroups: ${gruppe} ${art}`);
  return [...nur(datei, render, "fehlt bei Render"), ...nur(render, datei, "fehlt in der Datei")];
}

function dienstVergleich(name, datei, render) {
  const dateiVar = dateiVariablen(datei.roh);
  const variablen = variablenUnterschiede(name, dateiVar.variablen, render.variablen);
  return {
    unterschiede: [
      ...feldUnterschiede(name, datei.felder, render.felder),
      ...variablen.unterschiede,
      ...gruppenUnterschiede(name, dateiVar.gruppen, render.gruppen),
    ],
    ueberholt: variablen.ueberholt,
  };
}

function nurRenderArt(dienstDatei, name, render) {
  if (render.doppelt) return null;
  if (dienstDatei.andere.has(name)) return `${name}: type: ungleich`;
  return dienstDatei.has(name) ? null : `${name}: nur bei Render, nicht in der Datei`;
}

function dateiDienstVergleich(name, datei, render) {
  if (render === undefined) return { unterschiede: [`${name}: fehlt bei Render`], ueberholt: [] };
  if (render.felder === undefined) return { unterschiede: [`${name}: type: ungleich`], ueberholt: [] };
  if (render.doppelt) return { unterschiede: [], ueberholt: [] };
  if (istServer(datei.felder.type) !== istServer(render.felder.type)) return { unterschiede: [`${name}: type: ungleich`], ueberholt: [] };
  return dienstVergleich(name, datei, render);
}

function vergleichen(dienstDatei, dienstRender) {
  const ergebnis = { unterschiede: [], ueberholt: [], doppelt: [] };
  for (const [name, render] of dienstRender) {
    if (render.doppelt) ergebnis.doppelt.push(`${name}: doppelt bei Render`);
    const art = nurRenderArt(dienstDatei, name, render);
    if (art !== null) ergebnis.unterschiede.push(art);
  }
  for (const name of dienstDatei.andere) {
    if (!dienstRender.vorhandeneAndere.has(name) && !dienstRender.has(name)) ergebnis.unterschiede.push(`${name}: fehlt bei Render`);
  }
  for (const [name, datei] of dienstDatei) {
    const eines = dateiDienstVergleich(name, datei, dienstRender.get(name));
    ergebnis.unterschiede.push(...eines.unterschiede);
    ergebnis.ueberholt.push(...eines.ueberholt);
  }
  return ergebnis;
}

function datenbankenDerDatei(eintraege) {
  const karte = new Map();
  const namen = new Set();
  for (const roh of eintraege) {
    for (const { name } of [roh, ...(roh.readReplicas ?? [])]) {
      if (namen.has(name)) throw new Unvollstaendig(`${name}: doppelt in der Datei`, "Die Datei ist nicht eindeutig: ");
      namen.add(name);
    }
    karte.set(roh.name, roh);
  }
  return karte;
}

function dateiLesen() {
  const dienste = new Map();
  const gesehen = new Set();
  dienste.andere = new Set();
  dienste.speicher = new Map();
  const inhalt = parse(readFileSync("render.yaml", "utf8"));
  dienste.datenbanken = datenbankenDerDatei(inhalt.databases ?? []);
  dienste.befunde = [
    ...(inhalt.envVarGroups ?? []).map((gruppe) => `envVarGroups: ${gruppe.name}: in der Datei`),
    ...(inhalt.databases ?? []).flatMap((roh) => [roh, ...(roh.readReplicas ?? [])].flatMap(ipInDatei)),
  ];
  for (const roh of inhalt.services ?? []) {
    if (dienste.has(roh.name) || gesehen.has(roh.name)) {
      throw new Unvollstaendig(`${roh.name}: doppelt in der Datei`, "Die Datei ist nicht eindeutig: ");
    }
    gesehen.add(roh.name);
    if (SPEICHER_ARTEN.includes(roh.type)) {
      dienste.speicher.set(roh.name, roh);
      dienste.befunde.push(...speicherDateiBefunde(roh));
      continue;
    }
    dienste.befunde.push(...dienstDateiBefunde(roh));
    if (!istVerglichen(dateiFelder(roh).type)) {
      dienste.andere.add(roh.name);
      continue;
    }
    dienste.set(roh.name, { roh, felder: dateiFelder(roh) });
  }
  return dienste;
}

const renderKopf = (werte) => ({ authorization: "Bearer " + werte.renderSchluessel });

let schemaGelesen = null;

function schemaDatei() {
  schemaGelesen ??= JSON.parse(readFileSync(SCHEMA_DATEI, "utf8"));
  return schemaGelesen;
}

function verwiesen(verweis) {
  const teile = verweis.split("/").slice(1).map((teil) => teil.replaceAll("~1", "/").replaceAll("~0", "~"));
  return teile.reduce((knoten, teil) => knoten[teil], schemaDatei());
}

const aufgeloest = (schema) => (schema.$ref === undefined ? schema : aufgeloest(verwiesen(schema.$ref)));

function typBefunde(wert, schema, feld) {
  if (schema.type === undefined) return [];
  return TYPEN.get(schema.type)?.(wert) ? [] : [{ feld, art: "Typ" }];
}

function objektBefunde(wert, schema, feld) {
  if (!TYPEN.get("object")(wert)) return [];
  const unter = (name) => (feld === "" ? name : `${feld}.${name}`);
  const fehlend = (schema.required ?? []).filter((name) => wert[name] === undefined).map((name) => ({ feld: unter(name), art: "fehlt" }));
  const vorhanden = Object.entries(schema.properties ?? {}).filter(([name]) => wert[name] !== undefined);
  return [...fehlend, ...vorhanden.flatMap(([name, teil]) => schemaBefunde(wert[name], teil, unter(name)))];
}

function variantenBefunde(wert, varianten, feld) {
  const ergebnisse = varianten.map((variante) => schemaBefunde(wert, variante, feld));
  const passend = ergebnisse.filter((befunde) => befunde.length === 0).length;
  if (passend === 1) return [];
  if (passend > 1) return [{ feld, art: "Typ" }];
  return [...ergebnisse].sort((links, rechts) => links.length - rechts.length)[0];
}

function schemaBefunde(wert, roh, feld) {
  const schema = aufgeloest(roh);
  const fremd = Object.keys(schema).find((wort) => !SCHEMA_WOERTER.has(wort) && !wort.startsWith("x-"));
  if (fremd !== undefined) throw new Unvollstaendig(fremd, "Schema nicht auswertbar: ");
  if (wert === null && schema.nullable === true) return [];
  const eigene = typBefunde(wert, schema, feld);
  if (eigene.length > 0) return eigene;
  return [
    ...objektBefunde(wert, schema, feld),
    ...(Array.isArray(wert) && schema.items ? wert.flatMap((teil) => schemaBefunde(teil, schema.items, feld)) : []),
    ...(schema.allOf ?? []).flatMap((teil) => schemaBefunde(wert, teil, feld)),
    ...(schema.oneOf ? variantenBefunde(wert, schema.oneOf, feld) : []),
  ];
}

function eintragSchema(vorlage, huelle) {
  const { responses } = schemaDatei().paths[vorlage].get;
  const { content } = responses["200"];
  const liste = aufgeloest(content["application/json"].schema);
  return aufgeloest(liste.items).properties[huelle];
}

function dienstBefunde(dienst, schema) {
  const { properties, ...rest } = aufgeloest(schema);
  const uebrige = Object.fromEntries(Object.entries(properties).filter(([feld]) => feld !== "serviceDetails"));
  const befunde = schemaBefunde(dienst, { ...rest, properties: uebrige }, "");
  const name = DETAIL_SCHEMAS.get(dienst.type);
  if (name === undefined || dienst.serviceDetails === undefined) return befunde;
  return [...befunde, ...schemaBefunde(dienst.serviceDetails, schemaDatei().components.schemas[name], "serviceDetails")];
}

function schemaPruefen(eintraege, vorlage, huelle) {
  const schema = eintragSchema(vorlage, huelle);
  for (const eintrag of eintraege) {
    const [befund] = huelle === "service" ? dienstBefunde(eintrag, schema) : schemaBefunde(eintrag, schema, "");
    if (befund) throw new Unvollstaendig(`${vorlage}: ${befund.feld}: ${befund.art}`, SCHEMA_KOPF);
  }
}

async function liste(werte, { pfad, vorlage, huelle }) {
  const eintraege = await renderListe(werte.renderUrl + pfad, renderKopf(werte), huelle);
  if (eintraege === null) throw new Unvollstaendig(huelle);
  schemaPruefen(eintraege, vorlage, huelle);
  return huelle === "envVar" ? eintraege.map(oeffentlicherTeil) : eintraege;
}

function oeffentlicherTeil(eintrag) {
  const { key, value } = eintrag;
  return { key, value: OEFFENTLICH.has(key) ? value : undefined };
}

function variablenKarte(eintraege) {
  return new Map(eintraege.map(({ key, value }) => [key, OEFFENTLICH.has(key) ? value : null]));
}

function gruppenNamen(gruppen, id) {
  const eigene = gruppen.filter((gruppe) => gruppe.serviceLinks.some((verweis) => verweis.id === id));
  return sortiert(eigene.map((gruppe) => gruppe.name));
}

function rangPruefen(routen) {
  if (new Set(routen.map((route) => route.priority)).size < routen.length) {
    throw new Unvollstaendig("Routen mit gleicher priority", "Der Stand bei Render ist nicht eindeutig: ");
  }
  return routen;
}

const unterliste = (werte, id, { teil, huelle }) => liste(werte, {
  pfad: `/services/${encodeURIComponent(id)}/${teil}`,
  vorlage: `/services/{serviceId}/${teil}`,
  huelle,
});

async function seiteLesen(werte, id) {
  return {
    routen: rangPruefen(await unterliste(werte, id, { teil: "routes", huelle: "route" })),
    kopfzeilen: await unterliste(werte, id, { teil: "headers", huelle: "header" }),
  };
}

async function dienstLesen(werte, dienst, gruppen) {
  const domains = MIT_DOMAINS.has(dienst.type) ? await unterliste(werte, dienst.id, { teil: "custom-domains", huelle: "customDomain" }) : [];
  const seite = dienst.type === "static_site" ? await seiteLesen(werte, dienst.id) : {};
  const eigene = domains.filter((domain) => !domain.redirectForName).map((domain) => domain.name);
  return {
    felder: renderFelder(dienst, sortiert(eigene), seite),
    variablen: variablenKarte(await unterliste(werte, dienst.id, { teil: "env-vars", huelle: "envVar" })),
    gruppen: gruppenNamen(gruppen, dienst.id),
  };
}

function hermesDienste(alle) {
  const eigene = alle.filter((dienst) => repoName(dienst.repo) === HERMES_REPO);
  const hermes = eigene.filter((dienst) => istVerglichen(dienst.type));
  return { eigene, hermes, fremd: alle.length - eigene.length, nichtVerglichen: eigene.length - hermes.length };
}

function fehlendeAndere(eigene, andereInDatei, zaehler) {
  const fehlt = (dienst) => !istVerglichen(dienst.type) && !andereInDatei.has(dienst.name) && zaehler.get(dienst.name) === 1;
  return eigene.filter(fehlt).map((dienst) => dienst.name);
}

async function renderLesen(werte, andereInDatei) {
  const alle = await liste(werte, { pfad: "/services?includePreviews=false", vorlage: "/services", huelle: "service" });
  const { eigene, hermes, fremd, nichtVerglichen } = hermesDienste(alle);
  const gruppen = await liste(werte, { pfad: "/env-groups", vorlage: "/env-groups", huelle: "envGroup" });
  const zaehler = new Map();
  for (const dienst of eigene) zaehler.set(dienst.name, (zaehler.get(dienst.name) ?? 0) + 1);
  const dienste = new Map();
  for (const [name, anzahl] of zaehler) if (anzahl > 1) dienste.set(name, { doppelt: true });
  for (const dienst of hermes) {
    if (zaehler.get(dienst.name) === 1) dienste.set(dienst.name, await dienstLesen(werte, dienst, gruppen));
  }
  fehlendeAndere(eigene, andereInDatei, zaehler).forEach((name) => dienste.set(name, {}));
  dienste.vorhandeneAndere = new Set(eigene.filter((dienst) => !istVerglichen(dienst.type)).map((dienst) => dienst.name));
  return { dienste, fremd, nichtVerglichen };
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

const DATENBANK_STANDARDS = { plan: "basic_256mb", region: STANDARDS.region };
const DATENBANK_OHNE_STANDARD = [
  "postgresMajorVersion",
  "databaseName",
  "user",
  "diskSizeGB",
  "connectionPool",
  "storageAutoscalingEnabled",
];
const planKennung = (plan) => text(plan).replace(/[\s-]/g, "_");
const wennGenannt = (wert, form = text) => (fehlt(wert) ? undefined : form(wert));

function datenbankDatei(roh) {
  return {
    plan: planKennung(roh.plan ?? DATENBANK_STANDARDS.plan),
    region: text(roh.region ?? DATENBANK_STANDARDS.region),
    postgresMajorVersion: wennGenannt(roh.postgresMajorVersion),
    databaseName: wennGenannt(roh.databaseName),
    user: wennGenannt(roh.user),
    diskSizeGB: wennGenannt(roh.diskSizeGB),
    connectionPool: wennGenannt(roh.connectionPool),
    storageAutoscalingEnabled: wennGenannt(roh.storageAutoscalingEnabled),
    highAvailability: roh.highAvailability?.enabled === true,
    readReplicas: sortiert((roh.readReplicas ?? []).map((kopie) => kopie?.name)),
  };
}

function datenbankRender(eintrag) {
  return {
    plan: planKennung(eintrag.plan),
    region: eintrag.region,
    postgresMajorVersion: eintrag.version,
    databaseName: eintrag.databaseName,
    user: eintrag.databaseUser,
    diskSizeGB: text(eintrag.diskSizeGB),
    connectionPool: eintrag.connectionPool,
    storageAutoscalingEnabled: text(eintrag.diskAutoscalingEnabled),
    highAvailability: eintrag.highAvailabilityEnabled,
    readReplicas: sortiert(eintrag.readReplicas.map((kopie) => kopie.name)),
  };
}

function datenbankVergleich(name, roh, eintrag) {
  const datei = datenbankDatei(roh);
  const render = datenbankRender(eintrag);
  const felder = Object.keys(datei);
  return felder
    .filter((feld) => !(DATENBANK_OHNE_STANDARD.includes(feld) && datei[feld] === undefined))
    .filter((feld) => JSON.stringify(datei[feld]) !== JSON.stringify(render[feld]))
    .map((feld) => `${name}: ${feld}: ungleich`);
}

async function datenbankenLesen(werte) {
  const eintraege = await liste(werte, { pfad: "/postgres?includeReplicas=false", vorlage: "/postgres", huelle: "postgres" });
  if (eintraege.some((eintrag) => eintrag.role === "replica")) {
    throw new Unvollstaendig("Lesekopie trotz includeReplicas=false", "Die Antwort von Render ist nicht wie angefragt: ");
  }
  return eintraege;
}

function nachName(eintraege) {
  const karte = new Map();
  const merken = (name, haupt) => karte.set(name, [...(karte.get(name) ?? []), haupt]);
  for (const eintrag of eintraege) {
    merken(eintrag.name, eintrag);
    for (const kopie of eintrag.readReplicas) merken(kopie.name, null);
  }
  return karte;
}

const kopienNamen = (datei) => new Set([...datei.values()].flatMap((roh) => (roh.readReplicas ?? []).map((kopie) => kopie?.name)));

function kopieNurBeiRender(name, datei, eintraege) {
  const unter = eintraege.find((eintrag) => eintrag.readReplicas.some((kopie) => kopie.name === name));
  return datei.has(unter.name) || !HERMES_NAME.test(name) ? [] : [`${name}: nur bei Render, nicht in der Datei`];
}

function datenbankBefunde(datei, [name, [haupt]], eintraege) {
  if (haupt === null) return kopieNurBeiRender(name, datei, eintraege);
  if (datei.has(name)) return datenbankVergleich(name, datei.get(name), haupt);
  return [`${name}: nur bei Render, nicht in der Datei`];
}

function datenbankenVergleichen(datei, eintraege) {
  const kopienDerDatei = kopienNamen(datei);
  const namen = nachName(eintraege);
  const ergebnis = { unterschiede: [], doppelt: [], fremd: 0 };
  for (const [name, treffer] of namen) {
    const bekannt = datei.has(name) || kopienDerDatei.has(name) || HERMES_NAME.test(name);
    if (!bekannt) ergebnis.fremd += treffer.filter((haupt) => haupt !== null).length;
    else if (treffer.length > 1) ergebnis.doppelt.push(`${name}: doppelt bei Render`);
    else ergebnis.unterschiede.push(...datenbankBefunde(datei, [name, treffer], eintraege));
  }
  for (const name of datei.keys()) {
    if (!namen.get(name)?.some((haupt) => haupt !== null)) ergebnis.unterschiede.push(`${name}: fehlt bei Render`);
  }
  return ergebnis;
}

function speicherFelder(roh) {
  return {
    plan: planKennung(roh.plan ?? SPEICHER_STANDARDS.plan),
    region: text(roh.region ?? DATENBANK_STANDARDS.region),
    maxmemoryPolicy: planKennung(roh.maxmemoryPolicy ?? SPEICHER_STANDARDS.maxmemoryPolicy),
    persistenceMode: wennGenannt(roh.persistenceMode, planKennung),
  };
}

function speicherRender(eintrag) {
  return {
    plan: planKennung(eintrag.plan),
    region: eintrag.region,
    maxmemoryPolicy: planKennung(eintrag.options.maxmemoryPolicy ?? SPEICHER_STANDARDS.maxmemoryPolicy),
    persistenceMode: planKennung(eintrag.options.persistenceMode),
  };
}

function ipKlasse(eintraege, adressFeld) {
  if (!Array.isArray(eintraege)) return IP_EINGESCHRAENKT;
  if (eintraege.length === 0) return "leer";
  return eintraege.length === 1 && eintraege[0]?.[adressFeld] === ALLE_ADRESSEN ? "alle" : IP_EINGESCHRAENKT;
}

function speicherDateiBefunde(roh) {
  const zeile = (art) => [`${roh.name}: ipAllowList: ${art}`];
  if (roh.ipAllowList === undefined) return zeile("fehlt in der Datei");
  return ipKlasse(roh.ipAllowList, "source") === IP_EINGESCHRAENKT ? zeile("eingeschränkt in der Datei") : [];
}

function ipRenderBefunde(name, roh, eintrag) {
  const render = ipKlasse(eintrag.ipAllowList, "cidrBlock");
  if (render === IP_EINGESCHRAENKT) return [`${name}: ipAllowList: bei Render eingeschränkt`];
  if (speicherDateiBefunde(roh).length > 0 || ipKlasse(roh.ipAllowList, "source") === render) return [];
  return [`${name}: ipAllowList: ungleich`];
}

function speicherDifferenzen(name, roh, eintrag) {
  const datei = speicherFelder(roh);
  const render = speicherRender(eintrag);
  const felder = Object.keys(datei).filter((feld) => datei[feld] !== undefined && datei[feld] !== render[feld]);
  return ipRenderBefunde(name, roh, eintrag).concat(felder.map((feld) => `${name}: ${feld}: ungleich`));
}

function speicherVergleichen(speicherInDatei, eintraege) {
  const namen = eintraege.map((eintrag) => eintrag.name);
  const eigene = namen.filter((name) => HERMES_NAME.test(name));
  const zeile = `${SPEICHER_ZEILE}${eigene.length > 0 ? eigene.join(", ") : "keine"}; fremde: ${namen.length - eigene.length}`;
  const unterschiede = [];
  const doppelt = [];
  for (const name of new Set([...eigene, ...speicherInDatei.keys()])) {
    const treffer = eintraege.filter((eintrag) => eintrag.name === name);
    const roh = speicherInDatei.get(name);
    if (treffer.length > 1) doppelt.push(`${name}: doppelt bei Render`);
    else if (treffer.length === 0) unterschiede.push(`${name}: fehlt bei Render`);
    else if (roh === undefined) unterschiede.push(`${name}: nur bei Render, nicht in der Datei`);
    else unterschiede.push(...speicherDifferenzen(name, roh, treffer[0]));
  }
  return { unterschiede, doppelt, zeile };
}

function berichten(ergebnis, hinweise) {
  const zeilen = [...ergebnis.unterschiede, ...ergebnis.doppelt];
  for (const zeile of zeilen) console.log(zeile);
  if (zeilen.length === 0) console.log("Keine Unterschiede zwischen Render und render.yaml (nur Server-Dienste).");
  for (const zeile of hinweise) console.log(zeile);
  if (ergebnis.ueberholt.length === 0) return;
  console.log(UEBERHOLT_KOPF);
  for (const zeile of ergebnis.ueberholt) console.log(zeile);
}

function ausgang(ergebnis) {
  if (ergebnis.doppelt.length > 0) return EXIT_UNVOLLSTAENDIG;
  return ergebnis.unterschiede.length === 0 ? EXIT_GLEICH : EXIT_UNTERSCHIEDE;
}

async function ausfuehren() {
  const datei = dateiLesen();
  const werte = einstellungen();
  const { dienste, fremd, nichtVerglichen } = await renderLesen(werte, datei.andere);
  const datenbanken = datenbankenVergleichen(datei.datenbanken, await datenbankenLesen(werte));
  const speicher = speicherVergleichen(datei.speicher, await liste(werte, { pfad: "/key-value", vorlage: "/key-value", huelle: "keyValue" }));
  const ergebnis = vergleichen(datei, dienste);
  ergebnis.unterschiede.push(...datei.befunde, ...datenbanken.unterschiede, ...speicher.unterschiede);
  ergebnis.doppelt.push(...datenbanken.doppelt, ...speicher.doppelt);
  const hinweise = [NICHT_VERGLICHEN + nichtVerglichen, FREMD_ZEIT + fremd, FREMD_DATENBANKEN + datenbanken.fremd, speicher.zeile];
  berichten(ergebnis, hinweise);
  return ausgang(ergebnis);
}

async function haupt() {
  try {
    process.exitCode = await ausfuehren();
  } catch (fehler) {
    console.error(fehler instanceof Unvollstaendig ? fehler.message : "Der Abgleich ist unerwartet abgebrochen.");
    process.exitCode = EXIT_UNVOLLSTAENDIG;
  }
}

await haupt();
