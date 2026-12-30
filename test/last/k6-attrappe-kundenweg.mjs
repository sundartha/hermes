import { readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { mock } from "node:test";

import { kassenWege } from "./kasse-attrappe.mjs";

const KUNDEN_ABSTAND_MS = 15_000;
const MS_JE_SEKUNDE = 1000;
const WEB_AB_MS = 60_000;
const KLINGELN_MS = 3000;
const EREIGNIS_WARTEN_MS = 20_000;
const UEBLICHES_GESPRAECH_MS = 50_000;
const P95 = 0.95;
const AUSGEHEND_JE_KUNDE = 2;
const K6_GLEICHZEITIG_JE_HOST = 6;
const ERSTE_GRENZ_VU = 101;
const HALB = 2;
const DUBLETTE_FENSTER_MS = 180_000;
const MS_JE_MINUTE = 60_000;
const KONTINGENT_MINUTEN = 20;
const SEKUNDEN_JE_MINUTE = 60;
const WACHE_NACH_MS = 10_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNBEKANNT = 404;
const HTTP_GATEWAY = 502;
const HTTP_NICHT_VERFUEGBAR = 503;
const WELT_STELLE = 2;
const BESTAND_EMAIL = /^k6-bestand-(\d+)@last\.invalid$/;
const BESTAND_VORWAHL = "+4930";
const BESTAND_STELLEN = 8;
const SITZUNG = "sitzung-ausfall.";
const INSTANZEN = Object.freeze(["srv-last-a", "srv-last-b"]);
const PERSON_ERREICHT = Object.freeze({ reached: "person" });
const NOCH_OFFEN = Object.freeze({ reached: null });

const welt = JSON.parse(process.argv[WELT_STELLE]);
const START_MS = welt.startMs ?? 1_800_000_000_123;
const werte = Object.fromEntries(process.argv.flatMap((argument, stelle) => (process.argv[stelle - 1] === "-e" ? [argument.split(/=(.*)/s).slice(0, 2)] : [])));
const konfig = JSON.parse(readFileSync(werte.LAST_KONFIG, "utf8"));
if (welt.zufall !== undefined) mock.method(Math, "random", () => welt.zufall);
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
const anrufe = [...(welt.fruehereAnrufe ?? [])];
const gemeldeteDauer = new Map();
const inhaber = new Map();
const messwerte = { gesendet: 0, fehlgeschlagen: 0, iteration: undefined, versuche: 0, stapel: undefined, stapelZahl: 0, kundenStapel: 0, mcpAnfragen: 0, gestoerteListen: 0 };
const fall = () => welt.faelle?.[messwerte.iteration] ?? {};

const antwort = (status, { body = "", headers = {}, cookies = {} } = {}) => ({ status, body, headers, cookies, timings: { duration: 1 } });
const json = (wert, status = HTTP_OK) => antwort(status, { body: JSON.stringify(wert) });
const weiter = (ziel, cookies) => antwort(HTTP_WEITERLEITUNG, { headers: { Location: ziel }, cookies });
const werkzeugAntwort = (structuredContent) => json({ jsonrpc: "2.0", id: 1, result: { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] } });
const werkzeugFehler = (text) => json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text }] } });

const verpackt = (email) => Buffer.from(email ?? "").toString("base64url");
function nachMarke(text, marke) {
  const [, rest] = text?.split(marke) ?? [];
  if (rest === undefined) return undefined;
  const [wert] = rest.split(";");
  return Buffer.from(wert, "base64url").toString();
}
const angemeldetMit = (kopf = {}) => nachMarke(kopf.Cookie, SITZUNG) ?? nachMarke(kopf.Authorization, `${welt.token}.`);

function agentVon(email) {
  const bestand = BESTAND_EMAIL.exec(email ?? "")?.[1];
  if (bestand === undefined) return { numberStatus: "active", number: welt.eigeneNummer };
  if (welt.ohneNummer?.includes(Number(bestand))) return { numberStatus: "none", number: null };
  return { numberStatus: "active", number: `${BESTAND_VORWAHL}${bestand.padStart(BESTAND_STELLEN, "0")}` };
}

const auslastung = () => werkzeugFehler(konfig.ablehnungstexte[0]);
const STOERUNGEN = {
  gateway: () => antwort(HTTP_GATEWAY, { body: "Bad Gateway" }),
  nichtVerfuegbar: () => antwort(HTTP_NICHT_VERFUEGBAR, { body: "Service Unavailable" }),
  verbindungWeg: () => antwort(0, { body: null }),
  leer: () => antwort(HTTP_OK),
  abgeschnitten: () => antwort(HTTP_OK, { body: '{"jsonrpc":"2.0","id":1,"resu' }),
  begrenzt: auslastung,
};

const eigeneAnrufe = () => anrufe.filter((anruf) => anruf.iteration === messwerte.iteration);

const leitungFreiUm = (ausgeloest, { wartetAufLeitungMs = 0 }) => ausgeloest + wartetAufLeitungMs;

function beginneAnruf(richtung, nummer, kunde) {
  const fruehere = eigeneAnrufe().length;
  const eigener = { ...fall(), ...fall().jeAnruf?.[fruehere] };
  const gemeldet = gemeldeteDauer.get(nummer);
  gemeldeteDauer.delete(nummer);
  const beginn = leitungFreiUm(uhr.ms, eigener) + (eigener.klingelnMs ?? KLINGELN_MS);
  const dauer = eigener.gespraechMs ?? gemeldet ?? UEBLICHES_GESPRAECH_MS;
  const id = `call_ausfall_${messwerte.iteration}${fruehere === 0 ? "" : `_${fruehere}`}`;
  const rueckfrage = eigener.rueckfrage ? { ab: beginn + dauer / HALB, danachMs: dauer / HALB } : null;
  const ende = eigener.haengt || rueckfrage ? null : beginn + dauer;
  const anruf = { iteration: messwerte.iteration, kunde, id, nummer, richtung, ausgeloest: uhr.ms, beginn, ende, dauerMs: dauer, regulaeresEnde: ende, rueckfrage, gestoerteAbfragen: 0, fall: eigener };
  anrufe.push(anruf);
  if (welt.grenzen) beendeWieDieMinutenWache();
  return anruf;
}

const gebuchteMinuten = (anruf) => (anruf.fall.ohneAnnahmezeit ? 0 : Math.ceil((anruf.ende - anruf.beginn) / MS_JE_MINUTE));

const vorratMinuten = () => KONTINGENT_MINUTEN - (fall().vorherGebuchteMinuten ?? 0);

function verbrauchteSekunden(anruf, ms) {
  if (ms < anruf.beginn || anruf.fall.ohneAnnahmezeit) return 0;
  if (anruf.ende !== null && ms >= anruf.ende) return gebuchteMinuten(anruf) * SEKUNDEN_JE_MINUTE;
  return Math.floor((ms - anruf.beginn) / MS_JE_SEKUNDE);
}

function beendeWieDieMinutenWache() {
  const eigene = eigeneAnrufe();
  const laufende = eigene.filter((anruf) => anruf.regulaeresEnde !== null && uhr.ms < anruf.ende);
  for (const anruf of laufende) anruf.ende = anruf.regulaeresEnde;
  const spaetestens = Math.max(uhr.ms, ...laufende.map((anruf) => anruf.regulaeresEnde));
  let leer = uhr.ms;
  while (leer < spaetestens && eigene.reduce((summe, anruf) => summe + verbrauchteSekunden(anruf, leer), 0) < vorratMinuten() * SEKUNDEN_JE_MINUTE) leer += MS_JE_SEKUNDE;
  for (const anruf of laufende) {
    const { wacheNachMs = WACHE_NACH_MS } = anruf.fall;
    if (wacheNachMs !== null && leer < anruf.regulaeresEnde) anruf.ende = Math.min(anruf.regulaeresEnde, leer + wacheNachMs);
  }
}

function kontingentAnsicht() {
  const gebucht = eigeneAnrufe().filter((anruf) => beendet(anruf) && !anruf.fall.nieGebucht && uhr.ms >= anruf.ende + (anruf.fall.buchungNachMs ?? 0));
  const usedMinutes = gebucht.reduce((summe, anruf) => summe + gebuchteMinuten(anruf), KONTINGENT_MINUTEN - vorratMinuten());
  const remainingMinutes = Math.max(0, KONTINGENT_MINUTEN - usedMinutes);
  return { includedMinutes: KONTINGENT_MINUTEN, usedMinutes, remainingMinutes, exhausted: remainingMinutes === 0 };
}

const beendet = (anruf) => anruf.ende !== null && uhr.ms >= anruf.ende;
function statusVon(anruf) {
  if (beendet(anruf)) return anruf.fall.endstatus ?? "completed";
  if (uhr.ms < leitungFreiUm(anruf.ausgeloest, anruf.fall)) return "queued";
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

const ausgewertetAb = (anruf) => anruf.ende + (anruf.fall.ergebnisOffenMs ?? 0);
const wirdAusgewertet = (anruf) => beendet(anruf) && uhr.ms < ausgewertetAb(anruf);

function ergebnisAnsicht(anruf) {
  if (!beendet(anruf)) return werkzeugFehler("The call is still running.");
  const offen = wirdAusgewertet(anruf);
  return werkzeugAntwort({
    call_id: anruf.id,
    result_summary: offen || anruf.fall.ohneZusammenfassung ? null : welt.zusammenfassung,
    result_pending: offen,
    ...(offen ? NOCH_OFFEN : (anruf.fall.ergebnis ?? PERSON_ERREICHT)),
  });
}

function naechstesEreignis(anruf) {
  const bis = uhr.ms + EREIGNIS_WARTEN_MS;
  if (anruf.rueckfrage && anruf.rueckfrage.ab <= bis) {
    stelleUhr(Math.max(uhr.ms, anruf.rueckfrage.ab));
    return werkzeugAntwort({ event: "consult", event_id: `evt_${anruf.id}`, questions: ["Passt auch 20 Uhr?"] });
  }
  stelleUhr(anruf.ende === null ? bis : Math.min(bis, Math.max(uhr.ms, ausgewertetAb(anruf))));
  if (!beendet(anruf)) return werkzeugAntwort({ event: "none", event_id: null, questions: [] });
  return werkzeugAntwort({ event: wirdAusgewertet(anruf) ? "evaluating" : "done", event_id: null, questions: [], status: statusVon(anruf) });
}

function standAntwort(anruf) {
  const { standStoerung, standStoerungen = 1 } = anruf.fall;
  if (!standStoerung || !beendet(anruf) || anruf.gestoerteAbfragen >= standStoerungen) return werkzeugAntwort(statusAnsicht(anruf));
  Object.assign(anruf, { gestoerteAbfragen: anruf.gestoerteAbfragen + 1 });
  return STOERUNGEN[standStoerung]();
}

function nimmAntwortAn(anruf) {
  if (!anruf.rueckfrage) return werkzeugFehler("No open question.");
  Object.assign(anruf, { ende: uhr.ms + anruf.rueckfrage.danachMs, rueckfrage: null });
  return werkzeugAntwort({ ok: true });
}

function sonderantwort() {
  const versuch = fall().versuche?.[messwerte.versuche];
  messwerte.versuche += 1;
  if (versuch?.stoerung) return STOERUNGEN[versuch.stoerung]();
  if (versuch?.dublette) return dublette(versuch.dublette);
  const text = versuch?.text ?? fall().abweisung;
  return text ? werkzeugFehler(text) : undefined;
}

const dublette = (id) => werkzeugAntwort({ call_id: id, status: "dialing", deduplicated: true });

function abweisungNachReihenfolgeVonHermes(ausgehende, to) {
  const platzBelegt = (anruf) => anruf.ende === null || uhr.ms < anruf.ende + (anruf.fall.platzFreiNachMs ?? 0);
  if (ausgehende.filter(platzBelegt).length >= (fall().grenze ?? AUSGEHEND_JE_KUNDE)) return welt.texte.gleichzeitig_limit;
  if (ausgehende.length >= (fall().stundenGrenze ?? welt.grenzen.stunde)) return welt.texte.stundenlimit;
  if (ausgehende.filter(({ nummer }) => nummer === to).length >= (fall().zielGrenze ?? welt.grenzen.ziel)) return welt.texte.ziel_limit;
  return undefined;
}

function grenzAntwort(to) {
  if (!welt.grenzen) return undefined;
  const ausgehende = eigeneAnrufe().filter(({ richtung }) => richtung === "ausgehend");
  const laufender = ausgehende.find((anruf) => anruf.nummer === to && !beendet(anruf) && uhr.ms - anruf.ausgeloest <= DUBLETTE_FENSTER_MS);
  if (laufender) return dublette(laufender.id);
  const text = abweisungNachReihenfolgeVonHermes(ausgehende, to);
  return text && werkzeugFehler(text);
}

function waehle({ to }, kunde) {
  const besondere = sonderantwort();
  if (besondere) return besondere;
  const begrenzt = grenzAntwort(to);
  if (begrenzt) return begrenzt;
  if (fall().ausgelastet) return auslastung();
  if (fall().abgelehnt) return werkzeugFehler("This number cannot be called.");
  const { id } = beginneAnruf("ausgehend", to, kunde);
  if (fall().startFehlertext) return werkzeugFehler(fall().startFehlertext);
  return STOERUNGEN[fall().startAntwort]?.() ?? werkzeugAntwort({ call_id: id, status: "dialing", deduplicated: false });
}

const mitAnruf = (arbeit) => ({ call_id: id }) => {
  const anruf = anrufe.find((eintrag) => eintrag.id === id);
  return anruf ? arbeit(anruf) : werkzeugFehler("Unknown call_id");
};
const WERKZEUGE = {
  place_call: (argumente, kunde) => ({ ...waehle(argumente, kunde), timings: { duration: fall().waehlenMs ?? 1 } }),
  answer_consult: mitAnruf(nimmAntwortAn),
  get_call_status: mitAnruf(standAntwort),
  await_call_event: mitAnruf(naechstesEreignis),
  get_call_result: mitAnruf(ergebnisAnsicht),
  list_calls: (argumente, kunde) => {
    if (welt.listeGestoert && messwerte.gestoerteListen < welt.listeGestoert.anzahl) {
      messwerte.gestoerteListen += 1;
      return STOERUNGEN[welt.listeGestoert.art]();
    }
    if (fall().listeStoerung) return STOERUNGEN[fall().listeStoerung]();
    const sichtbar = anrufe.filter((anruf) => anruf.kunde === kunde && !anruf.fall.nieInListe).slice(0, fall().inListeHoechstens);
    const calls = sichtbar.map((anruf) => ({ id: anruf.id, direction: anruf.richtung === "eingehend" ? "inbound" : "outbound", counterparty: anruf.nummer, status: statusVon(anruf), startedAt: new Date(anruf.ausgeloest).toISOString() }));
    return werkzeugAntwort({ calls: [...calls, ...(fall().zusaetzlichInListe ?? [])] });
  },
};

function mitInstanz(name, ergebnis) {
  const reihum = INSTANZEN[messwerte.mcpAnfragen % INSTANZEN.length];
  messwerte.mcpAnfragen += 1;
  const { versuchsInstanz, stapelInstanz = versuchsInstanz } = fall();
  const fuerVersuch = messwerte.stapel === undefined ? versuchsInstanz : Array.isArray(stapelInstanz) ? stapelInstanz[messwerte.kundenStapel - 1] : stapelInstanz;
  const feste = name === "place_call" ? fuerVersuch : undefined;
  const instanz = feste === undefined ? reihum : feste;
  if (ergebnis.status === 0 || instanz === null) return ergebnis;
  return { ...ergebnis, headers: { ...ergebnis.headers, "X-Hermes-Instanz": instanz } };
}

const WEGE = {
  [`GET ${staging}/auth/login`]: () => (fall().loginStatus ? antwort(fall().loginStatus) : weiter(`${ersatz}/user_management/authorize?state=s`)),
  [`GET ${ersatz}/user_management/authorize`]: ({ url }) => weiter(`${staging}/auth/callback?code=${verpackt(url.searchParams.get("login_hint"))}&state=s`),
  [`GET ${staging}/auth/callback`]: ({ url }) => weiter("/app/", { "__Host-session": [{ name: "__Host-session", value: `${SITZUNG}${url.searchParams.get("code")}` }] }),
  ...kassenWege({ staging, ersatz, zugang: konfig.ersatzZugang, istAngemeldet: (kopf) => angemeldetMit(kopf) !== undefined }),
  [`GET ${staging}/api/self-service/state`]: ({ kopf }) => {
    if (welt.kontostandStatus !== undefined) return antwort(welt.kontostandStatus);
    const agent = agentVon(angemeldetMit(kopf));
    inhaber.set(agent.number, angemeldetMit(kopf));
    return json({ agent, quota: kontingentAnsicht() });
  },
  [`GET ${staging}/.well-known/oauth-protected-resource`]: () => json({ resource: `${staging}/mcp` }),
  [`GET ${ersatz}/.well-known/openid-configuration`]: () => json({ authorization_endpoint: `${ersatz}/oauth/authorize`, token_endpoint: `${ersatz}/oauth/token` }),
  [`GET ${ersatz}/oauth/authorize`]: ({ url }) => weiter(`${url.searchParams.get("redirect_uri")}?code=${verpackt(url.searchParams.get("login_hint"))}`),
  [`POST ${ersatz}/oauth/token`]: ({ koerper }) => json({ access_token: `${welt.token}.${new URLSearchParams(koerper).get("code")}` }),
  [`POST ${staging}/mcp`]: ({ koerper, kopf }) => {
    const { name, arguments: argumente } = JSON.parse(koerper).params;
    return mitInstanz(name, WERKZEUGE[name](argumente, angemeldetMit(kopf)));
  },
  [`POST ${ersatz}/ersatz/gespraechsdauer`]: ({ koerper }) => {
    if (fall().meldungStatus) return json({ errors: [] }, fall().meldungStatus);
    const { nummer, dauerMs } = JSON.parse(koerper);
    gemeldeteDauer.set(nummer, dauerMs);
    return json({ data: {} });
  },
  [`POST ${ersatz}/ersatz/eingehend`]: ({ koerper }) => {
    if (fall().eingehendStatus) return json({ errors: [] }, fall().eingehendStatus);
    const { from, to } = JSON.parse(koerper);
    beginneAnruf("eingehend", from, inhaber.get(to));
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
    const kopf = optionen?.headers ?? {};
    const loginHinweis = url.searchParams.get("login_hint") ?? undefined;
    const kunde = loginHinweis ?? angemeldetMit(kopf);
    anfragen.push({ ms: uhr.ms, iteration: messwerte.iteration, stapel: messwerte.stapel, methode, ursprung: url.origin, pfad: url.pathname, kopf, koerper, szenario: k6.exec.scenario.name, loginHinweis, kunde });
    const ergebnis = WEGE[`${methode} ${url.origin}${url.pathname}`]?.({ url, kopf, koerper }) ?? antwort(HTTP_UNBEKANNT);
    messwerte.gesendet += 1;
    if (!optionen.responseCallback.erwarteteStatus.includes(ergebnis.status)) messwerte.fehlgeschlagen += 1;
    return ergebnis;
  },
  stapel: (eintraege) => {
    const jeHost = treiber.options.batchPerHost ?? K6_GLEICHZEITIG_JE_HOST;
    messwerte.stapelZahl += 1;
    messwerte.kundenStapel += 1;
    const antworten = [];
    const stellen = [...eintraege.keys()];
    for (const stelle of fall().letzterZuerst ? stellen.toReversed() : stellen) {
      messwerte.stapel = `${messwerte.stapelZahl}-${Math.floor(stelle / jeHost)}`;
      antworten[stelle] = k6.antwort(...eintraege[stelle]);
    }
    messwerte.stapel = undefined;
    return antworten;
  },
};
globalThis.__k6 = k6;
globalThis.__ENV = werte;
globalThis.open = (pfad) => readFileSync(pfad, "utf8");
register("./k6-module-attrappe.mjs", import.meta.url);
const treiber = await import("../../scripts/last/ablaeufe.js");

const istGrenze = (szenario) => szenario.startsWith("grenze_");

function fuehreSzenarioAus(szenario, nummer, abMs) {
  stelleUhr(START_MS + abMs);
  Object.assign(k6.exec.scenario, { name: szenario, iterationInTest: nummer });
  messwerte.iteration = istGrenze(szenario) ? `${szenario}-${nummer}` : { kunde: nummer }[szenario];
  messwerte.versuche = 0;
  messwerte.kundenStapel = 0;
  const { scenarios } = treiber.options;
  try {
    treiber[scenarios[szenario].exec]();
  } catch (fehler) {
    if (!fall().startAntwort && !fall().versuche) throw fehler;
    console.error(`k6 bricht nur diesen Kunden ab: ${fehler}`);
  }
}

treiber.setup?.();
const { nachschau } = treiber.options.scenarios;
if (nachschau && nachschau.iterations < nachschau.vus) throw new Error("k6: the number of iterations can't be less than the number of VUs");
for (let nummer = 0; nummer < (nachschau?.iterations ?? 0); nummer += 1) fuehreSzenarioAus("nachschau", nummer, 0);
for (const nummer of treiber.options.scenarios.kunde ? welt.kunden : []) fuehreSzenarioAus("kunde", nummer, nummer * KUNDEN_ABSTAND_MS);
if (treiber.options.scenarios.web) fuehreSzenarioAus("web", 0, WEB_AB_MS);
for (let nummer = 0; nummer < (welt.neukundenWelle ?? 0); nummer += 1) fuehreSzenarioAus("neukunden", nummer, WEB_AB_MS);
for (const [name, { vus, startTime }] of Object.entries(treiber.options.scenarios).filter(([szenario]) => istGrenze(szenario))) {
  for (let nummer = 0; nummer < vus; nummer += 1) {
    k6.exec.vu.idInTest = ERSTE_GRENZ_VU + nummer;
    fuehreSzenarioAus(name, nummer, Number.parseInt(startTime, 10) * MS_JE_MINUTE);
  }
}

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
writeFileSync(welt.protokoll, JSON.stringify({ anfragen, anrufe, szenarien: treiber.options.scenarios }));

const gleichzeitigeKundenDurcheinander = zeilen.toSorted((links, rechts) => links.ms - rechts.ms);
for (const { ms, stufe, text } of gleichzeitigeKundenDurcheinander) {
  process.stderr.write(`time="${new Date(ms).toISOString()}" level=${stufe} msg=${JSON.stringify(text)} source=console\n`);
}
