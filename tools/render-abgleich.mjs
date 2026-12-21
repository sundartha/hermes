import { readFileSync } from "node:fs";
import process, { env } from "node:process";

import { parse } from "yaml";

import { Abbruch } from "./deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "./deploy-weg/einstellungen.mjs";
import { anfrage, renderListe } from "./deploy-weg/netz.mjs";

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
const HTTP_OK = 200;
const MIT_DOMAINS = new Set(["web_service", "static_site"]);
const ROUTEN = ["type", "source", "destination"];
const KOPFZEILEN = ["path", "name", "value"];
const DATENBANK_PFLICHT = ["id", "name", "plan", "region", "version", "databaseName", "databaseUser"];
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

function vorsilbe(quelle) {
  const stelle = quelle.search(/[*:]/);
  return { anfang: stelle === -1 ? quelle : quelle.slice(0, stelle), offen: stelle !== -1 };
}

function deckt(muster, andere) {
  return muster.offen && (andere.anfang.startsWith(muster.anfang) || `${andere.anfang}/` === muster.anfang);
}

function ueberschneiden(links, rechts) {
  const eine = vorsilbe(links);
  const andere = vorsilbe(rechts);
  return links === rechts || deckt(eine, andere) || deckt(andere, eine);
}

function routenNormiert(routen) {
  const rest = [...(routen ?? [])]
    .sort((links, rechts) => (links?.priority ?? 0) - (rechts?.priority ?? 0))
    .map((eintrag) => Object.fromEntries(ROUTEN.map((feld) => [feld, text(eintrag?.[feld])])));
  const folge = [];
  while (rest.length > 0) {
    const frei = rest.filter((route, stelle) => !rest.slice(0, stelle).some((vorher) => ueberschneiden(vorher.source, route.source)));
    const [naechste] = frei.sort((links, rechts) => JSON.stringify(links).localeCompare(JSON.stringify(rechts)));
    folge.push(...rest.splice(rest.indexOf(naechste), 1));
  }
  return folge;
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

function renderPflicht(dienst, quelle) {
  if (!istServer(dienst.type)) return;
  if (quelle.disk && fehlt(quelle.disk.sizeGB)) throw new Unvollstaendig("Feld disk.sizeGB");
}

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

const OHNE_BAUBEFEHL = ["docker", "image"];

function fehlt(wert) {
  return wert === undefined || wert === null;
}

function umgebungFehlend(einzelheiten, quelle) {
  const besonder = einzelheiten.envSpecificDetails;
  if (fehlt(besonder) || typeof besonder !== "object") return ["envSpecificDetails"];
  if (OHNE_BAUBEFEHL.includes(quelle.runtime)) return [];
  return ["buildCommand", "startCommand"].filter((feld) => fehlt(quelle[feld]));
}

function serverFehlend(dienst, einzelheiten, quelle) {
  const felder = ["branch", "rootDir", "plan", "region", "numInstances", "runtime", "maxShutdownDelaySeconds"];
  if (dienst.type === "web_service") felder.push("renderSubdomainPolicy");
  const fehlend = felder.filter((feld) => fehlt(quelle[feld]));
  if (fehlt(quelle.previews?.generation) && fehlt(quelle.pullRequestPreviewsEnabled)) fehlend.push("previews");
  if (fehlt(dienst.autoDeploy)) fehlend.push("autoDeploy");
  fehlend.push(...umgebungFehlend(einzelheiten, quelle));
  return fehlend;
}

function seitePflichtFehlend(dienst, quelle) {
  if (dienst.type !== "static_site") return fehlt(quelle.branch) ? ["branch"] : [];
  const fehlend = ["branch", "rootDir", "publishPath", "buildCommand"].filter((feld) => fehlt(quelle[feld]));
  return fehlt(dienst.autoDeploy) ? [...fehlend, "autoDeploy"] : fehlend;
}

function pflichtPruefen(dienst, einzelheiten, quelle) {
  if (!istServer(dienst.type)) {
    const fehlend = seitePflichtFehlend(dienst, quelle);
    if (fehlend.length > 0) throw new Unvollstaendig("Feld " + fehlend.join(", "));
    return;
  }
  const fehlend = serverFehlend(dienst, einzelheiten, quelle);
  if (dienst.type === "web_service" && fehlt(quelle.healthCheckPath)) fehlend.push("healthCheckPath");
  if (fehlend.length > 0) throw new Unvollstaendig("Feld " + fehlend.join(", "));
}

function renderFelder(dienst, domains, seite) {
  const einzelheiten = dienst.serviceDetails;
  if (einzelheiten === null || typeof einzelheiten !== "object") throw new Unvollstaendig("serviceDetails fehlt");
  const { branch, rootDir, repo, buildFilter } = dienst;
  const quelle = { ...einzelheiten, ...einzelheiten.envSpecificDetails, branch, rootDir, repo, buildFilter };
  pflichtPruefen(dienst, einzelheiten, quelle);
  renderPflicht(dienst, quelle);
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

function eintragArt(schluessel, eintrag, render) {
  const art = wertArt(schluessel, eintrag);
  if (art !== null) return art;
  if (!render.has(schluessel)) return "fehlt bei Render";
  return eintrag.value === undefined || text(eintrag.value) === render.get(schluessel) ? null : "ungleich";
}

function eintragUnterschiede(name, [schluessel, eintrag], render) {
  const zeile = (art) => `${name}: ${schluessel}: ${art}`;
  const gefunden = UEBERHOLT.has(schluessel) ? [zeile("überholte Variable in der Datei")] : [];
  const art = eintragArt(schluessel, eintrag, render);
  return art === null ? gefunden : [...gefunden, zeile(art)];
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
  for (const roh of eintraege) {
    if (karte.has(roh.name)) throw new Unvollstaendig(`${roh.name}: doppelt in der Datei`, "Die Datei ist nicht eindeutig: ");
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
  for (const roh of inhalt.services ?? []) {
    if (dienste.has(roh.name) || gesehen.has(roh.name)) {
      throw new Unvollstaendig(`${roh.name}: doppelt in der Datei`, "Die Datei ist nicht eindeutig: ");
    }
    gesehen.add(roh.name);
    if (SPEICHER_ARTEN.includes(roh.type)) {
      dienste.speicher.set(roh.name, roh);
      continue;
    }
    if (!istVerglichen(dateiFelder(roh).type)) {
      dienste.andere.add(roh.name);
      continue;
    }
    dateiVariablen(roh);
    dienste.set(roh.name, { roh, felder: dateiFelder(roh) });
  }
  return dienste;
}

function nichtLeer(wert, stelle) {
  if (typeof wert !== "string" || wert === "") throw new Unvollstaendig(stelle);
  return wert;
}

const renderKopf = (werte) => ({ authorization: "Bearer " + werte.renderSchluessel });

async function liste(werte, pfad, huelle) {
  const eintraege = await renderListe(werte.renderUrl + pfad, renderKopf(werte), huelle);
  if (eintraege === null) throw new Unvollstaendig(huelle);
  return huelle === "envVar" ? eintraege.map(oeffentlicherTeil) : eintraege;
}

async function einzelnErgaenzt(werte, pfad, eintrag) {
  const { status, daten } = await anfrage(werte.renderUrl + pfad, { kopf: renderKopf(werte) });
  if (status !== HTTP_OK || daten === null || typeof daten !== "object") throw new Unvollstaendig("Einzelabfrage " + pfad.split("/")[1]);
  return { ...eintrag, ...daten };
}

function oeffentlicherTeil(eintrag) {
  const { key, value } = eintrag ?? {};
  return { key, value: OEFFENTLICH.has(key) ? value : undefined };
}

function variablenKarte(eintraege) {
  const karte = new Map();
  for (const { key, value } of eintraege) {
    nichtLeer(key, "Name einer Variable");
    if (OEFFENTLICH.has(key) && (value === undefined || value === null)) throw new Unvollstaendig("Wert von " + key);
    karte.set(key, OEFFENTLICH.has(key) ? text(value) : null);
  }
  return karte;
}

function gruppenNamen(gruppen, id) {
  const namen = gruppen.map((gruppe) => {
    if (!Array.isArray(gruppe.serviceLinks)) throw new Unvollstaendig("Umgebungsgruppe");
    return gruppe.serviceLinks.some((verweis) => verweis?.id === id) ? nichtLeer(gruppe.name, "Name einer Gruppe") : null;
  });
  return sortiert(namen.filter((name) => name !== null));
}

function vollstaendig(eintraege, felder, art) {
  for (const eintrag of eintraege) {
    for (const feld of felder) {
      if (typeof eintrag?.[feld] !== "string") throw new Unvollstaendig(`Feld ${feld} ${art}`);
    }
  }
  return eintraege;
}

function rangPruefen(routen) {
  if (!routen.every((route) => Number.isInteger(route.priority))) throw new Unvollstaendig("Feld priority einer Route");
  const gleichrangig = routen.some((route, stelle) => routen.slice(0, stelle).some((vorher) => vorher.priority === route.priority && ueberschneiden(vorher.source, route.source)));
  if (gleichrangig) throw new Unvollstaendig("überschneidende Routen mit gleicher priority", "Der Stand bei Render ist nicht eindeutig: ");
  return routen;
}

async function seiteLesen(werte, pfad) {
  return {
    routen: rangPruefen(vollstaendig(await liste(werte, pfad + "/routes", "route"), ROUTEN, "einer Route")),
    kopfzeilen: vollstaendig(await liste(werte, pfad + "/headers", "header"), KOPFZEILEN, "eines Headers"),
  };
}

async function dienstLesen(werte, dienst, gruppen) {
  const pfad = "/services/" + encodeURIComponent(dienst.id);
  const domains = MIT_DOMAINS.has(dienst.type) ? await liste(werte, pfad + "/custom-domains", "customDomain") : [];
  const seite = dienst.type === "static_site" ? await seiteLesen(werte, pfad) : {};
  const eigene = domains.filter((domain) => !domain.redirectForName).map((domain) => nichtLeer(domain.name, "Domain"));
  return {
    felder: renderFelder(dienst, sortiert(eigene), seite),
    variablen: variablenKarte(await liste(werte, pfad + "/env-vars", "envVar")),
    gruppen: gruppenNamen(gruppen, dienst.id),
  };
}

function hermesDienste(alle) {
  for (const dienst of alle) {
    for (const feld of ["id", "name", "type"]) nichtLeer(dienst[feld], "Dienst ohne " + feld);
  }
  const eigene = alle.filter((dienst) => repoName(dienst.repo) === HERMES_REPO);
  const hermes = eigene.filter((dienst) => istVerglichen(dienst.type));
  return { eigene, hermes, fremd: alle.length - eigene.length, nichtVerglichen: eigene.length - hermes.length };
}

function fehlendeAndere(eigene, andereInDatei, zaehler) {
  const fehlt = (dienst) => !istVerglichen(dienst.type) && !andereInDatei.has(dienst.name) && zaehler.get(dienst.name) === 1;
  return eigene.filter(fehlt).map((dienst) => dienst.name);
}

async function renderLesen(werte, andereInDatei) {
  const alle = await liste(werte, "/services?includePreviews=false", "service");
  const { eigene, hermes, fremd, nichtVerglichen } = hermesDienste(alle);
  const gruppen = await liste(werte, "/env-groups", "envGroup");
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
const DATENBANK_OHNE_STANDARD = ["postgresMajorVersion", "databaseName", "user", "diskSizeGB"];
const planKennung = (plan) => text(plan).replace(/[\s-]/g, "_");

function datenbankDatei(roh) {
  return {
    plan: planKennung(roh.plan ?? DATENBANK_STANDARDS.plan),
    region: text(roh.region ?? DATENBANK_STANDARDS.region),
    postgresMajorVersion: fehlt(roh.postgresMajorVersion) ? undefined : text(roh.postgresMajorVersion),
    databaseName: fehlt(roh.databaseName) ? undefined : text(roh.databaseName),
    user: fehlt(roh.user) ? undefined : text(roh.user),
    diskSizeGB: fehlt(roh.diskSizeGB) ? undefined : text(roh.diskSizeGB),
    highAvailability: roh.highAvailability?.enabled === true,
    readReplicas: sortiert((roh.readReplicas ?? []).map((kopie) => kopie?.name)),
  };
}

function datenbankRender(eintrag) {
  for (const feld of DATENBANK_PFLICHT) nichtLeer(text(eintrag[feld]), `Feld ${feld} einer Datenbank`);
  if (!Array.isArray(eintrag.readReplicas) || typeof eintrag.highAvailabilityEnabled !== "boolean") {
    throw new Unvollstaendig("Hochverfügbarkeit oder Kopien einer Datenbank");
  }
  if (!Array.isArray(eintrag.ipAllowList)) throw new Unvollstaendig("Feld ipAllowList einer Datenbank");
  return {
    plan: planKennung(eintrag.plan),
    region: text(eintrag.region),
    postgresMajorVersion: text(eintrag.version),
    databaseName: text(eintrag.databaseName),
    user: text(eintrag.databaseUser),
    diskSizeGB: fehlt(eintrag.diskSizeGB) ? "" : text(eintrag.diskSizeGB),
    highAvailability: eintrag.highAvailabilityEnabled,
    readReplicas: sortiert(eintrag.readReplicas.map((kopie) => kopie?.name)),
  };
}

function datenbankVergleich(name, roh, eintrag) {
  const datei = datenbankDatei(roh);
  const render = datenbankRender(eintrag);
  const felder = Object.keys(datei);
  const ipInDatei = roh.ipAllowList === undefined ? [] : [`${name}: ipAllowList: in der Datei`];
  return ipInDatei.concat(felder
    .filter((feld) => !(DATENBANK_OHNE_STANDARD.includes(feld) && datei[feld] === undefined))
    .filter((feld) => JSON.stringify(datei[feld]) !== JSON.stringify(render[feld]))
    .map((feld) => `${name}: ${feld}: ungleich`));
}

function nachName(eintraege) {
  const karte = new Map();
  for (const eintrag of eintraege) {
    const name = nichtLeer(eintrag.name, "Name einer Datenbank");
    karte.set(name, [...(karte.get(name) ?? []), eintrag]);
  }
  return karte;
}

function eintraegePruefen(eintraege) {
  for (const eintrag of eintraege) {
    nichtLeer(eintrag.id, "Kennung einer Datenbank");
    if (eintrag.role === "replica") nichtLeer(eintrag.primaryPostgresID, "Hauptdatenbank einer Lesekopie");
  }
  return eintraege;
}

const datenbankVollstaendig = (eintrag) => Array.isArray(eintrag.ipAllowList)
  && Array.isArray(eintrag.readReplicas)
  && typeof eintrag.highAvailabilityEnabled === "boolean"
  && !fehlt(eintrag.diskSizeGB)
  && DATENBANK_PFLICHT.every((feld) => text(eintrag[feld]) !== "");

async function datenbankMitListe(werte, datei, eintrag) {
  if (datenbankVollstaendig(eintrag) || !datei.has(eintrag.name)) return eintrag;
  return einzelnErgaenzt(werte, "/postgres/" + encodeURIComponent(eintrag.id), eintrag);
}

async function datenbankenLesen(werte, datei) {
  const eintraege = eintraegePruefen(await liste(werte, "/postgres", "postgres"));
  return Promise.all(eintraege.map((eintrag) => datenbankMitListe(werte, datei, eintrag)));
}

function ohneLesekopien(eintraege, datei) {
  const haupt = new Map(eintraege.filter((eintrag) => eintrag.role !== "replica").map((eintrag) => [eintrag.id, eintrag]));
  const ausgeblendet = (eintrag) => {
    const hauptEintrag = haupt.get(eintrag.primaryPostgresID);
    if (hauptEintrag === undefined) return false;
    if (!datei.has(hauptEintrag.name) && !HERMES_NAME.test(hauptEintrag.name)) return false;
    const kopien = Array.isArray(hauptEintrag.readReplicas) ? hauptEintrag.readReplicas : [];
    return kopien.some((kopie) => (kopie?.id !== undefined && kopie.id === eintrag.id) || kopie?.name === eintrag.name);
  };
  return (treffer) => treffer.filter((eintrag) => eintrag.role !== "replica" || !ausgeblendet(eintrag));
}

const kopienNamen = (datei) => new Set([...datei.values()].flatMap((roh) => (roh.readReplicas ?? []).map((kopie) => kopie?.name)));

function datenbankBefunde(name, datei, eigene) {
  if (eigene.length === 0) return [];
  if (datei.has(name)) return datenbankVergleich(name, datei.get(name), eigene[0]);
  return [`${name}: nur bei Render, nicht in der Datei`];
}

function datenbankenVergleichen(datei, eintraege) {
  const eigenstaendige = ohneLesekopien(eintraege, datei);
  const kopienDerDatei = kopienNamen(datei);
  const vorhanden = new Set();
  const ergebnis = { unterschiede: [], doppelt: [], fremd: 0 };
  for (const [name, treffer] of nachName(eintraege)) {
    const eigene = eigenstaendige(treffer);
    const bekannt = datei.has(name) || kopienDerDatei.has(name) || HERMES_NAME.test(name);
    if (eigene.length > 0) vorhanden.add(name);
    if (!bekannt) ergebnis.fremd += eigene.length;
    else if (treffer.length > 1) ergebnis.doppelt.push(`${name}: doppelt bei Render`);
    else ergebnis.unterschiede.push(...datenbankBefunde(name, datei, eigene));
  }
  for (const name of datei.keys()) if (!vorhanden.has(name)) ergebnis.unterschiede.push(`${name}: fehlt bei Render`);
  return ergebnis;
}

function speicherFelder(roh) {
  return {
    plan: planKennung(roh.plan ?? SPEICHER_STANDARDS.plan),
    region: text(roh.region ?? DATENBANK_STANDARDS.region),
    maxmemoryPolicy: planKennung(roh.maxmemoryPolicy ?? SPEICHER_STANDARDS.maxmemoryPolicy),
  };
}

function speicherAngaben(eintrag) {
  return {
    plan: eintrag.plan,
    region: eintrag.region,
    maxmemoryPolicy: eintrag.options?.maxmemoryPolicy ?? eintrag.maxmemoryPolicy,
  };
}

function speicherRender(eintrag) {
  const felder = speicherAngaben(eintrag);
  for (const [feld, wert] of Object.entries(felder)) nichtLeer(wert, `Feld ${feld} eines Key-Value-Speichers`);
  return { ...felder, plan: planKennung(felder.plan), maxmemoryPolicy: planKennung(felder.maxmemoryPolicy) };
}

function ipKlasse(eintraege, adressFeld) {
  if (!Array.isArray(eintraege)) return IP_EINGESCHRAENKT;
  if (eintraege.length === 0) return "leer";
  return eintraege.length === 1 && eintraege[0]?.[adressFeld] === ALLE_ADRESSEN ? "alle" : IP_EINGESCHRAENKT;
}

function ipBefund(inDatei, beiRender) {
  if (!Array.isArray(beiRender)) throw new Unvollstaendig("Feld ipAllowList eines Key-Value-Speichers");
  if (inDatei === undefined) return "fehlt in der Datei";
  const datei = ipKlasse(inDatei, "source");
  if (datei === IP_EINGESCHRAENKT) return "eingeschränkt in der Datei";
  const render = ipKlasse(beiRender, "cidrBlock");
  if (render === IP_EINGESCHRAENKT) return "bei Render eingeschränkt";
  return datei === render ? null : "ungleich";
}

function speicherDifferenzen(name, roh, eintrag) {
  const befund = ipBefund(roh.ipAllowList, eintrag.ipAllowList);
  const ip = befund === null ? [] : [`${name}: ipAllowList: ${befund}`];
  const datei = speicherFelder(roh);
  const render = speicherRender(eintrag);
  const felder = Object.keys(datei).filter((feld) => datei[feld] !== render[feld]);
  return ip.concat(felder.map((feld) => `${name}: ${feld}: ungleich`));
}

const speicherVollstaendig = (eintrag) => Array.isArray(eintrag.ipAllowList) && !Object.values(speicherAngaben(eintrag)).some(fehlt);

async function mitEinzelangaben(werte, speicherInDatei, eintrag) {
  if (speicherVollstaendig(eintrag) || !speicherInDatei.has(eintrag.name)) return eintrag;
  const pfad = "/key-value/" + encodeURIComponent(nichtLeer(eintrag.id, "Kennung eines Key-Value-Speichers"));
  return einzelnErgaenzt(werte, pfad, eintrag);
}

async function speicherLesen(werte, speicherInDatei) {
  const eintraege = await liste(werte, "/key-value", "keyValue");
  return Promise.all(eintraege.map((eintrag) => mitEinzelangaben(werte, speicherInDatei, eintrag)));
}

function speicherVergleichen(speicherInDatei, eintraege) {
  const namen = eintraege.map((eintrag) => nichtLeer(eintrag.name, "Name eines Key-Value-Speichers"));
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
  const datenbanken = datenbankenVergleichen(datei.datenbanken, await datenbankenLesen(werte, datei.datenbanken));
  const speicher = speicherVergleichen(datei.speicher, await speicherLesen(werte, datei.speicher));
  const ergebnis = vergleichen(datei, dienste);
  ergebnis.unterschiede.push(...datenbanken.unterschiede, ...speicher.unterschiede);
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
