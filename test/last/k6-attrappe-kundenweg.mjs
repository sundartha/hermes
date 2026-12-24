import { readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { mock } from "node:test";

const START_MS = 1_800_000_000_123;
const KUNDEN_ABSTAND_MS = 15_000;
const MS_JE_SEKUNDE = 1000;
const WEB_AB_MS = 60_000;
const KLINGELN_MS = 3000;
const EREIGNIS_WARTEN_MS = 20_000;
const UEBLICHES_GESPRAECH_MS = 50_000;
const P95 = 0.95;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNBEKANNT = 404;
const HTTP_GATEWAY = 502;
const WELT_STELLE = 2;
const ERLEDIGT = Object.freeze({ objective_achieved: true, result_state: "done_confirmed", result_reason: null });
const NOCH_OFFEN = Object.freeze({ objective_achieved: "unclear", result_state: "unconfirmed", result_reason: null });

const welt = JSON.parse(process.argv[WELT_STELLE]);
const werte = Object.fromEntries(process.argv.flatMap((argument, stelle) => (process.argv[stelle - 1] === "-e" ? [argument.split(/=(.*)/s).slice(0, 2)] : [])));
const konfig = JSON.parse(readFileSync(werte.LAST_KONFIG, "utf8"));
const staging = new URL(konfig.ziele[0]).origin;
const ersatz = new URL(konfig.ersatz).origin;

const uhr = { ms: START_MS };
mock.timers.enable({ apis: ["Date"], now: START_MS });
function stelleUhr(ms) {
  uhr.ms = ms;
  mock.timers.setTime(ms);
}

const zeilen = [];
const alsText = (teile) => teile.map(String).join(" ");
const schreibe = (stufe) => (...teile) => zeilen.push({ ms: uhr.ms, stufe, text: alsText(teile) });
Object.assign(console, { error: schreibe("error"), warn: schreibe("warning"), log: schreibe("info"), info: schreibe("info") });

const anfragen = [];
const anrufe = [];
const gemeldeteDauer = new Map();
const messwerte = { gesendet: 0, fehlgeschlagen: 0, iteration: undefined };
const fall = () => welt.faelle?.[messwerte.iteration] ?? {};

const antwort = (status, { body = "", headers = {}, cookies = {} } = {}) => ({ status, body, headers, cookies, timings: { duration: 1 } });
const json = (wert, status = HTTP_OK) => antwort(status, { body: JSON.stringify(wert) });
const weiter = (ziel, cookies) => antwort(HTTP_WEITERLEITUNG, { headers: { Location: ziel }, cookies });
const werkzeugAntwort = (structuredContent) => json({ jsonrpc: "2.0", id: 1, result: { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] } });
const werkzeugFehler = (text) => json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text }] } });

const auslastung = () => werkzeugFehler(konfig.ablehnungstexte[0]);
const STOERUNGEN = {
  gateway: () => antwort(HTTP_GATEWAY, { body: "Bad Gateway" }),
  verbindungWeg: () => antwort(0, { body: null }),
  leer: () => antwort(HTTP_OK),
  abgeschnitten: () => antwort(HTTP_OK, { body: '{"jsonrpc":"2.0","id":1,"resu' }),
  begrenzt: auslastung,
};

function beginneAnruf(richtung, nummer) {
  const eigener = fall();
  const gemeldet = gemeldeteDauer.get(nummer);
  gemeldeteDauer.delete(nummer);
  const beginn = uhr.ms + KLINGELN_MS;
  const dauer = eigener.gespraechMs ?? gemeldet ?? UEBLICHES_GESPRAECH_MS;
  const anruf = { iteration: messwerte.iteration, id: `call_ausfall_${messwerte.iteration}`, richtung, ausgeloest: uhr.ms, beginn, ende: eigener.haengt ? null : beginn + dauer, gestoerteAbfragen: 0, fall: eigener };
  anrufe.push(anruf);
  return anruf;
}

const beendet = (anruf) => anruf.ende !== null && uhr.ms >= anruf.ende;
function statusVon(anruf) {
  if (beendet(anruf)) return anruf.fall.endstatus ?? "completed";
  return uhr.ms < anruf.beginn ? "dialing" : "in_progress";
}

function statusAnsicht(anruf) {
  const angenommen = uhr.ms >= anruf.beginn && !anruf.fall.ohneAnnahmezeit;
  const bis = beendet(anruf) ? anruf.ende : uhr.ms;
  return {
    call_id: anruf.id,
    status: statusVon(anruf),
    failure_reason: null,
    answered_at: angenommen ? new Date(anruf.beginn).toISOString() : null,
    duration_s: angenommen ? Math.round((bis - anruf.beginn) / MS_JE_SEKUNDE) : 0,
    last_transcript_lines: [],
  };
}

function ergebnisAnsicht(anruf) {
  if (!beendet(anruf)) return werkzeugFehler("The call is still running.");
  const offen = uhr.ms < anruf.ende + (anruf.fall.ergebnisOffenMs ?? 0);
  return werkzeugAntwort({
    call_id: anruf.id,
    result_summary: offen || anruf.fall.ohneZusammenfassung ? null : welt.zusammenfassung,
    result_pending: offen,
    ...(offen ? NOCH_OFFEN : (anruf.fall.ergebnis ?? ERLEDIGT)),
  });
}

function naechstesEreignis(anruf) {
  const bis = uhr.ms + EREIGNIS_WARTEN_MS;
  stelleUhr(anruf.ende === null ? bis : Math.min(bis, Math.max(uhr.ms, anruf.ende)));
  return werkzeugAntwort(beendet(anruf) ? { event: "done", event_id: null, questions: [], status: statusVon(anruf) } : { event: "none", event_id: null, questions: [] });
}

function standAntwort(anruf) {
  const { standStoerung, standStoerungen = 1 } = anruf.fall;
  if (!standStoerung || !beendet(anruf) || anruf.gestoerteAbfragen >= standStoerungen) return werkzeugAntwort(statusAnsicht(anruf));
  Object.assign(anruf, { gestoerteAbfragen: anruf.gestoerteAbfragen + 1 });
  return STOERUNGEN[standStoerung]();
}

function waehle({ to }) {
  if (fall().ausgelastet) return auslastung();
  if (fall().abgelehnt) return werkzeugFehler("This number cannot be called.");
  const { id } = beginneAnruf("ausgehend", to);
  return STOERUNGEN[fall().startAntwort]?.() ?? werkzeugAntwort({ call_id: id, status: "dialing" });
}

const eigenerAnruf = () => anrufe.find((anruf) => anruf.iteration === messwerte.iteration);
const mitAnruf = (arbeit) => ({ call_id: id }) => {
  const anruf = anrufe.find((eintrag) => eintrag.id === id);
  return anruf ? arbeit(anruf) : werkzeugFehler("Unknown call_id");
};
const WERKZEUGE = {
  place_call: waehle,
  get_call_status: mitAnruf(standAntwort),
  await_call_event: mitAnruf(naechstesEreignis),
  get_call_result: mitAnruf(ergebnisAnsicht),
  list_calls: () => {
    const anruf = eigenerAnruf();
    const sichtbar = anruf !== undefined && !anruf.fall.nieInListe;
    return werkzeugAntwort({ calls: sichtbar ? [{ id: anruf.id, direction: anruf.richtung === "eingehend" ? "inbound" : "outbound", status: statusVon(anruf), startedAt: new Date(anruf.ausgeloest).toISOString() }] : [] });
  },
};

const WEGE = {
  [`GET ${staging}/auth/login`]: () => weiter(`${ersatz}/user_management/authorize?state=s`),
  [`GET ${ersatz}/user_management/authorize`]: () => weiter(`${staging}/auth/callback?code=c&state=s`),
  [`GET ${staging}/auth/callback`]: () => weiter("/app/", { "__Host-session": [{ name: "__Host-session", value: "sitzung-ausfall" }] }),
  [`POST ${staging}/api/self-service/billing/setup-checkout`]: () => json({ url: `${ersatz}/checkout` }),
  [`GET ${staging}/api/self-service/state`]: () => json({ agent: { numberStatus: "active", number: welt.eigeneNummer } }),
  [`GET ${staging}/.well-known/oauth-protected-resource`]: () => json({ resource: `${staging}/mcp` }),
  [`GET ${ersatz}/.well-known/openid-configuration`]: () => json({ authorization_endpoint: `${ersatz}/oauth/authorize`, token_endpoint: `${ersatz}/oauth/token` }),
  [`GET ${ersatz}/oauth/authorize`]: ({ url }) => weiter(`${url.searchParams.get("redirect_uri")}?code=m`),
  [`POST ${ersatz}/oauth/token`]: () => json({ access_token: welt.token }),
  [`POST ${staging}/mcp`]: ({ koerper }) => {
    const { name, arguments: argumente } = JSON.parse(koerper).params;
    return WERKZEUGE[name](argumente);
  },
  [`POST ${ersatz}/ersatz/gespraechsdauer`]: ({ koerper }) => {
    if (fall().meldungStatus) return json({ errors: [] }, fall().meldungStatus);
    const { nummer, dauerMs } = JSON.parse(koerper);
    gemeldeteDauer.set(nummer, dauerMs);
    return json({ data: {} });
  },
  [`POST ${ersatz}/ersatz/eingehend`]: ({ koerper }) => {
    if (fall().eingehendStatus) return json({ errors: [] }, fall().eingehendStatus);
    beginneAnruf("eingehend", JSON.parse(koerper).from);
    return STOERUNGEN[fall().startAntwort]?.() ?? json({ data: { call_sid: "sid" } });
  },
  [`GET ${staging}/app/`]: () => antwort(HTTP_OK),
  [`GET ${staging}/api/self-service/billing/status`]: () => json({}),
  [`POST ${staging}/api/self-service/settings`]: () => json({}),
};

const k6 = {
  zaehler: [],
  trends: [],
  exec: { scenario: { name: "kunde", iterationInTest: 0 }, vu: { idInTest: 1, iterationInScenario: 0 }, instance: { currentTestRunDuration: WEB_AB_MS } },
  schlafe: (sekunden) => stelleUhr(uhr.ms + sekunden * MS_JE_SEKUNDE),
  antwort: (...argumente) => {
    const [methode, adresse, koerper, optionen] = argumente;
    const url = new URL(adresse);
    anfragen.push({ ms: uhr.ms, iteration: messwerte.iteration, methode, ursprung: url.origin, pfad: url.pathname, kopf: optionen?.headers ?? {}, koerper });
    const ergebnis = WEGE[`${methode} ${url.origin}${url.pathname}`]?.({ url, koerper }) ?? antwort(HTTP_UNBEKANNT);
    messwerte.gesendet += 1;
    if (!optionen.responseCallback.erwarteteStatus.includes(ergebnis.status)) messwerte.fehlgeschlagen += 1;
    return ergebnis;
  },
};
globalThis.__k6 = k6;
globalThis.__ENV = werte;
globalThis.open = (pfad) => readFileSync(pfad, "utf8");
register("./k6-module-attrappe.mjs", import.meta.url);
const treiber = await import("../../scripts/last/ablaeufe.js");

function fuehreSzenarioAus(szenario, nummer, abMs) {
  stelleUhr(START_MS + abMs);
  Object.assign(k6.exec.scenario, { name: szenario, iterationInTest: nummer });
  messwerte.iteration = szenario === "kunde" ? nummer : undefined;
  const { scenarios } = treiber.options;
  try {
    treiber[scenarios[szenario].exec]();
  } catch (fehler) {
    if (!fall().startAntwort) throw fehler;
    console.error(`k6 bricht nur diesen Kunden ab: ${fehler}`);
  }
}

treiber.setup?.();
for (const nummer of welt.kunden) fuehreSzenarioAus("kunde", nummer, nummer * KUNDEN_ABSTAND_MS);
fuehreSzenarioAus("web", 0, WEB_AB_MS);

function gruppiere(eintraege) {
  const gruppen = {};
  for (const [name, wert] of eintraege) (gruppen[name] ??= []).push(wert);
  return Object.entries(gruppen);
}
const summe = (liste) => liste.reduce((gesamt, wert) => gesamt + wert, 0);
function trendWerte(liste) {
  const sortiert = liste.toSorted((links, rechts) => links - rechts);
  return { avg: summe(liste) / liste.length, max: sortiert.at(-1), "p(95)": sortiert[Math.ceil(sortiert.length * P95) - 1] };
}
const metrics = {
  ...Object.fromEntries(gruppiere(k6.zaehler).map(([name, liste]) => [name, { values: { count: summe(liste) } }])),
  ...Object.fromEntries(gruppiere(k6.trends).map(([name, liste]) => [name, { values: trendWerte(liste) }])),
  http_reqs: { values: { count: messwerte.gesendet } },
  http_req_failed: { values: { passes: messwerte.fehlgeschlagen } },
};
for (const [pfad, inhalt] of Object.entries(treiber.handleSummary({ metrics }))) writeFileSync(pfad, inhalt);
writeFileSync(welt.protokoll, JSON.stringify({ anfragen, anrufe }));

const gleichzeitigeKundenDurcheinander = zeilen.toSorted((links, rechts) => links.ms - rechts.ms);
for (const { ms, stufe, text } of gleichzeitigeKundenDurcheinander) {
  process.stderr.write(`time="${new Date(ms).toISOString()}" level=${stufe} msg=${JSON.stringify(text)} source=console\n`);
}
