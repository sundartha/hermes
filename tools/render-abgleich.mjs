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
const NICHT_VERGLICHEN = "Hermes-Dienste anderer Art (statische Seiten, Cron-Jobs; noch nicht verglichen): ";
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
  constructor(stelle) {
    super("Der Stand bei Render ist nicht vollständig lesbar: " + stelle);
    this.name = "Unvollstaendig";
  }
}

const sortiert = (liste) => [...(liste ?? [])].sort();
const text = (wert) => (wert === undefined || wert === null ? "" : String(wert));
const repoName = (adresse) => text(adresse).toLowerCase().replace(/\/$/, "").replace(/\.git$/, "");
const istServer = (art) => SERVER_ARTEN.includes(art);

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

function gemeinsam(quelle) {
  const standards = Object.entries(STANDARDS).map(([feld, standard]) => [feld, quelle[feld] ?? standard]);
  const texte = TEXTE.map((feld) => [feld, text(quelle[feld])]);
  return {
    ...Object.fromEntries([...standards, ...texte]),
    runtime: quelle.runtime ?? quelle.env,
    previews: quelle.previews?.generation ?? "off",
    disk: platte(quelle.disk),
    buildFilter: filter(quelle.buildFilter),
    repo: repoName(quelle.repo ?? HERMES_REPO),
  };
}

function dateiFelder(dienst) {
  const art = dienst.runtime === "static" ? "static_site" : (DATEI_ARTEN.get(dienst.type) ?? dienst.type);
  return {
    ...gemeinsam(dienst),
    type: art,
    autoDeploy: ausloeser(dienst.autoDeployTrigger, dienst.autoDeploy),
    domains: sortiert(dienst.domains),
  };
}

function renderFelder(dienst, domains) {
  const einzelheiten = dienst.serviceDetails;
  if (einzelheiten === null || typeof einzelheiten !== "object") throw new Unvollstaendig("serviceDetails fehlt");
  const { branch, rootDir, repo, buildFilter } = dienst;
  const quelle = { ...einzelheiten, ...einzelheiten.envSpecificDetails, branch, rootDir, repo, buildFilter };
  const pflicht = istServer(dienst.type) ? ["branch", "plan", "region", "numInstances"] : ["branch"];
  for (const feld of pflicht) if (quelle[feld] === undefined) throw new Unvollstaendig("Feld " + feld);
  if (istServer(dienst.type) && gemeinsam(quelle).runtime === undefined) throw new Unvollstaendig("Feld runtime");
  return {
    ...gemeinsam(quelle),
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
];
const ALLE_FELDER = ["type", "repo", "branch", "rootDir", "buildCommand", "autoDeploy", "buildFilter", "domains"];

function feldUnterschiede(name, datei, render) {
  const felder = istServer(datei.type) ? [...ALLE_FELDER, ...NUR_SERVER] : ALLE_FELDER;
  return felder
    .filter((feld) => JSON.stringify(datei[feld]) !== JSON.stringify(render[feld]))
    .map((feld) => `${name}: ${feld}: ungleich`);
}

function dateiVariablen(dienst) {
  const variablen = new Map();
  const gruppen = [];
  for (const eintrag of dienst.envVars ?? []) {
    if (typeof eintrag.fromGroup === "string") gruppen.push(eintrag.fromGroup);
    else variablen.set(eintrag.key, eintrag);
  }
  return { variablen, gruppen: sortiert(gruppen) };
}

function eintragUnterschiede(name, [schluessel, eintrag], render) {
  const hatWert = eintrag.value !== undefined || eintrag.generateValue !== undefined;
  const zeile = (art) => `${name}: ${schluessel}: ${art}`;
  const gefunden = UEBERHOLT.has(schluessel) ? [zeile("überholte Variable in der Datei")] : [];
  if (hatWert && (eintrag.generateValue !== undefined || !OEFFENTLICH.has(schluessel))) {
    return [...gefunden, zeile("Wert nicht öffentlich")];
  }
  if (!render.has(schluessel)) return [...gefunden, zeile("fehlt bei Render")];
  const gleich = !hatWert || text(eintrag.value) === render.get(schluessel);
  return gleich ? gefunden : [...gefunden, zeile("ungleich")];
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

function vergleichen(dienstDatei, dienstRender) {
  const ergebnis = { unterschiede: [], ueberholt: [], doppelt: [] };
  for (const [name, render] of dienstRender) {
    if (render.doppelt) ergebnis.doppelt.push(`${name}: doppelt bei Render`);
    else if (!dienstDatei.has(name)) ergebnis.unterschiede.push(`${name}: nur bei Render, nicht in der Datei`);
  }
  for (const [name, datei] of dienstDatei) {
    const render = dienstRender.get(name);
    if (render === undefined) ergebnis.unterschiede.push(`${name}: fehlt bei Render`);
    else if (!render.doppelt) {
      const eines = dienstVergleich(name, datei, render);
      ergebnis.unterschiede.push(...eines.unterschiede);
      ergebnis.ueberholt.push(...eines.ueberholt);
    }
  }
  return ergebnis;
}

function dateiLesen() {
  const dienste = new Map();
  for (const roh of parse(readFileSync("render.yaml", "utf8")).services ?? []) {
    if (!istServer(dateiFelder(roh).type)) continue;
    dienste.set(roh.name, { roh, felder: dateiFelder(roh) });
  }
  return dienste;
}

function nichtLeer(wert, stelle) {
  if (typeof wert !== "string" || wert === "") throw new Unvollstaendig(stelle);
  return wert;
}

async function liste(werte, pfad, huelle) {
  const kopf = { authorization: "Bearer " + werte.renderSchluessel };
  const eintraege = await renderListe(werte.renderUrl + pfad, kopf, huelle);
  if (eintraege === null) throw new Unvollstaendig(huelle);
  return eintraege;
}

function variablenKarte(eintraege) {
  const karte = new Map();
  for (const { key, value } of eintraege) {
    karte.set(nichtLeer(key, "Name einer Variable"), OEFFENTLICH.has(key) ? text(value) : null);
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

async function dienstLesen(werte, dienst, gruppen) {
  const pfad = "/services/" + encodeURIComponent(dienst.id);
  const domains = await liste(werte, pfad + "/custom-domains", "customDomain");
  const eigene = domains.filter((domain) => !domain.redirectForName).map((domain) => nichtLeer(domain.name, "Domain"));
  return {
    felder: renderFelder(dienst, sortiert(eigene)),
    variablen: variablenKarte(await liste(werte, pfad + "/env-vars", "envVar")),
    gruppen: gruppenNamen(gruppen, dienst.id),
  };
}

function hermesDienste(alle) {
  for (const dienst of alle) {
    for (const feld of ["id", "name", "type"]) nichtLeer(dienst[feld], "Dienst ohne " + feld);
  }
  const eigene = alle.filter((dienst) => repoName(dienst.repo) === HERMES_REPO);
  const hermes = eigene.filter((dienst) => istServer(dienst.type));
  return { hermes, fremd: alle.length - eigene.length, nichtVerglichen: eigene.length - hermes.length };
}

async function renderLesen(werte) {
  const alle = await liste(werte, "/services?includePreviews=false", "service");
  const { hermes, fremd, nichtVerglichen } = hermesDienste(alle);
  const gruppen = await liste(werte, "/env-groups", "envGroup");
  const zaehler = new Map();
  for (const dienst of hermes) zaehler.set(dienst.name, (zaehler.get(dienst.name) ?? 0) + 1);
  const dienste = new Map();
  for (const dienst of hermes) {
    const doppelt = zaehler.get(dienst.name) > 1;
    dienste.set(dienst.name, doppelt ? { doppelt } : await dienstLesen(werte, dienst, gruppen));
  }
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

function berichten(ergebnis, fremd, nichtVerglichen) {
  const zeilen = [...ergebnis.unterschiede, ...ergebnis.doppelt];
  for (const zeile of zeilen) console.log(zeile);
  if (zeilen.length === 0) console.log("Keine Unterschiede zwischen Render und render.yaml (nur Server-Dienste).");
  console.log(NICHT_VERGLICHEN + nichtVerglichen);
  console.log(FREMD_ZEIT + fremd);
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
  const { dienste, fremd, nichtVerglichen } = await renderLesen(einstellungen());
  const ergebnis = vergleichen(datei, dienste);
  berichten(ergebnis, fremd, nichtVerglichen);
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
