import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT, RENDER_ABGLEICH_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

export const COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const FREMDER_COMMIT = "f".repeat(COMMIT.length);
export const RENDER_STANDARD = "https://api.render.com/v1";
export const START_MS = 1_800_000_000_000;
export const SEKUNDE_MS = 1000;
export const GESPRAECH_MS = 150_000;
export const ALTE_INSTANZ = `${STAGING_DIENST}-alt-1`;
export const NEUE_INSTANZ = `${STAGING_DIENST}-neu-2`;
export const FREMDE_INSTANZ = `${STAGING_DIENST}-fremd-3`;
const FRUEHERE_INSTANZ = `${STAGING_DIENST}-frueher-0`;
const RENDER_LOKAL = "http://127.0.0.1:9";
const ERSATZ = "https://ersatz-last.example.invalid";
const DIENST_NAME = "hermes-staging";
const EIGENTUEMER = "tea-erfunden";
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_UNBEKANNT = 404;
const LOGZEILEN_HOECHSTENS = 100;
const LOGZEILEN_STANDARD = 20;
const LOG_FENSTER_MS = 3_600_000;
const UMSCHALTEN_NACH_MS = 40_000;
const SIGTERM_NACH_UMSCHALTEN_MS = 60_000;
const FLUSH_NACH_SIGTERM_MS = 2000;
const LOG_VERZUG_MS = 15_000;
const FRUEHERER_ABSCHLUSS_MS = -1_200_000;
const K6_DAUER_MS = 2_300_000;
const ANRUFE = 140;
const ANRUF_ABSTAND_MS = 15_000;
const ERSTER_ANRUF_MS = 2000;
const JEDER_WIEVIELTE_EINGEHEND = 5;
const RUHIGE_RUNDEN = 8;
const RUNDEN_OHNE_WECKER = 5000;
const LAUF_HOECHSTENS_MS = 10_800_000;

export const UMGEBUNG = Object.freeze({
  ART: "ausfall",
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  GITHUB_SHA: COMMIT,
  RENDER_API_KEY: RENDER_ABGLEICH_SCHLUESSEL,
  RENDER_API_URL: RENDER_LOKAL,
});

const MESSWERTE = Object.freeze({
  fehlerquoteProzent: 0.1,
  verloreneAnrufe: 0,
  wartezeitSekunden: 3,
  routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 200 }],
});
const ERGEBNIS_JE_RICHTUNG = Object.freeze({
  ausgehend: { result_state: "done_confirmed", result_reason: null, objective_achieved: true },
  eingehend: { result_state: "unconfirmed", result_reason: "no_objective", objective_achieved: "unclear" },
});

export const json = (wert, status = HTTP_OK) => new Response(JSON.stringify(wert), { status, headers: { "content-type": "application/json" } });
export const keineVerbindung = () => {
  throw new TypeError("fetch failed");
};

function stelleUhr() {
  const wecker = [];
  const stand = { jetzt: START_MS, bewegung: 0 };
  return {
    stand,
    uhr: {
      jetzt: () => stand.jetzt,
      warten: (ms) =>
        new Promise((weiter) => {
          stand.bewegung += 1;
          wecker.push({ um: stand.jetzt + Math.max(0, ms), weiter });
        }),
    },
    weckeNaechste() {
      if (wecker.length === 0) return false;
      stand.jetzt = Math.max(stand.jetzt, Math.min(...wecker.map(({ um }) => um)));
      if (stand.jetzt - START_MS > LAUF_HOECHSTENS_MS) throw new Error("der Lauf endet auch nach 3 Stunden gestellter Zeit nicht");
      const faellig = wecker.filter(({ um }) => um <= stand.jetzt);
      for (const eintrag of faellig) wecker.splice(wecker.indexOf(eintrag), 1);
      for (const { weiter } of faellig) weiter();
      return true;
    },
  };
}

async function bisRuheIst(stand) {
  let vorher = stand.bewegung;
  for (let ruhig = 0; ruhig < RUHIGE_RUNDEN; ruhig += 1) {
    await new Promise((weiter) => setImmediate(weiter));
    if (stand.bewegung !== vorher) ruhig = 0;
    vorher = stand.bewegung;
  }
}

function anrufeDesLaufs() {
  return Array.from({ length: ANRUFE }, (_, kennung) => {
    const richtung = kennung % JEDER_WIEVIELTE_EINGEHEND === 0 ? "eingehend" : "ausgehend";
    const beginn = START_MS + ERSTER_ANRUF_MS + kennung * ANRUF_ABSTAND_MS;
    return { kennung, richtung, beginn, ende: beginn + GESPRAECH_MS, status: "completed", ...ERGEBNIS_JE_RICHTUNG[richtung], zusammenfassung: true };
  });
}

function logZeilen({ sigterm, flush }) {
  const zeilen = [
    { um: START_MS + FRUEHERER_ABSCHLUSS_MS, instanz: FRUEHERE_INSTANZ, text: "[shutdown] Signal SIGTERM - draine in-flight Requests, dann finaler Store-Flush" },
    { um: START_MS + FRUEHERER_ABSCHLUSS_MS + FLUSH_NACH_SIGTERM_MS, instanz: FRUEHERE_INSTANZ, text: "[shutdown] Finaler Store-Flush abgeschlossen" },
  ];
  if (sigterm === undefined) return zeilen;
  return [
    ...zeilen,
    { um: sigterm, instanz: ALTE_INSTANZ, text: "[shutdown] Signal SIGTERM - draine in-flight Requests, dann finaler Store-Flush" },
    { um: sigterm + 1, instanz: ALTE_INSTANZ, text: "[shutdown] Warteschlange gestoppt" },
    { um: sigterm + 2, instanz: ALTE_INSTANZ, text: "Anfrage nach shutdown: Finaler Store-Flush abgeschlossen?" },
    { um: flush, instanz: ALTE_INSTANZ, text: "[shutdown] Finaler Store-Flush abgeschlossen" },
  ];
}

const alsRenderZeit = (ms) => new Date(ms).toISOString().replace("Z", "123456Z");

function leseLogFrage(suche, jetzt) {
  const zeit = (name, standard) => (suche.has(name) ? Date.parse(suche.get(name)) : standard);
  const frage = {
    ab: zeit("startTime", jetzt - LOG_FENSTER_MS),
    bis: zeit("endTime", jetzt),
    hoechstens: Number(suche.get("limit") ?? LOGZEILEN_STANDARD),
    vorwaerts: suche.get("direction") === "forward",
    muster: suche.getAll("text").map((text) => new RegExp(text, "i")),
  };
  const pflicht = [
    suche.get("ownerId") === EIGENTUEMER,
    suche.getAll("resource").includes(STAGING_DIENST),
    !Number.isNaN(frage.ab) && !Number.isNaN(frage.bis),
    frage.hoechstens >= 1 && frage.hoechstens <= LOGZEILEN_HOECHSTENS,
  ];
  return pflicht.every(Boolean) ? frage : undefined;
}

const alsLogEintrag = ({ um, instanz, text }) => ({
  id: `log-${um}`,
  timestamp: alsRenderZeit(um),
  message: text,
  labels: [
    { name: "resource", value: STAGING_DIENST },
    { name: "instance", value: instanz },
    { name: "type", value: "app" },
  ],
});

function naechsterAusschnitt({ ab, bis, vorwaerts }, letzte) {
  if (letzte === undefined) return { ab, bis };
  return vorwaerts ? { ab: letzte.um + 1, bis } : { ab, bis: letzte.um };
}

function logSeite(zeilen, { suche, jetzt }) {
  const frage = leseLogFrage(suche, jetzt);
  if (frage === undefined) return json({ message: "invalid request" }, HTTP_UNGUELTIG);
  const { ab, bis, hoechstens, vorwaerts, muster } = frage;
  const gesucht = (text) => muster.length === 0 || muster.some((eines) => eines.test(text));
  const passend = zeilen.filter(({ um, text }) => um >= ab && um < bis && gesucht(text));
  const sortiert = passend.toSorted((links, rechts) => (vorwaerts ? links.um - rechts.um : rechts.um - links.um));
  const seite = sortiert.slice(0, hoechstens);
  const weiter = naechsterAusschnitt(frage, seite.at(-1));
  return json({
    hasMore: sortiert.length > seite.length,
    nextStartTime: new Date(weiter.ab).toISOString(),
    nextEndTime: new Date(weiter.bis).toISOString(),
    logs: seite.map(alsLogEintrag),
  });
}

function wegeAusserhalbVonRender(sonst) {
  return (
    sonst ??
    (async (adresse) => {
      const { origin, pathname } = new URL(adresse);
      const wege = {
        [`${STAGING_ADRESSE}/intern/status`]: () => new Response("{}", { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } }),
        [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
        [`${ERSATZ}/status`]: () => json({ cpu: 5, rueckfrageAnteil: 10 }),
        [`${ERSATZ}/ersatz/pfade`]: () => json([{ dienst: "elevenlabs", methode: "POST", vorlage: "/ersatz/gespraechsdauer" }]),
      };
      return wege[`${origin}${pathname}`]?.() ?? new Response("", { status: HTTP_UNBEKANNT });
    })
  );
}

async function treibe(lauf, gestellt, stand) {
  let fertig = false;
  const ende = () => {
    fertig = true;
  };
  lauf.then(ende, ende);
  let ohneWecker = 0;
  while (!fertig) {
    await bisRuheIst(gestellt.stand);
    if (stand.echterProzess !== undefined) await stand.echterProzess.catch(() => {});
    else if (!fertig) ohneWecker = gestellt.weckeNaechste() ? 0 : ohneWecker + 1;
    if (ohneWecker > RUNDEN_OHNE_WECKER) throw new Error("der Lauf wartet auf etwas, das die gestellte Uhr nicht wecken kann");
  }
  return lauf;
}

export function baueWelt(t, faelle = {}) {
  const { renderUrl = RENDER_LOKAL, umschaltenNachMs = UMSCHALTEN_NACH_MS, logVerzugMs = LOG_VERZUG_MS, commit = COMMIT } = faelle;
  const gestellt = stelleUhr();
  const { uhr } = gestellt;
  const stand = { render: [], k6: [], k6EndeMs: undefined, neustartMs: undefined, logAbrufe: 0, echterProzess: undefined };
  const sonst = wegeAusserhalbVonRender(faelle.sonst);

  const zeiten = () => {
    if (stand.neustartMs === undefined) return {};
    const umschalten = stand.neustartMs + umschaltenNachMs;
    const sigterm = umschalten + SIGTERM_NACH_UMSCHALTEN_MS;
    return { neustart: stand.neustartMs, umschalten, sigterm, flush: sigterm + FLUSH_NACH_SIGTERM_MS };
  };
  const healthz = () => {
    const { neustart, umschalten } = zeiten();
    const neu = umschalten !== undefined && uhr.jetzt() >= umschalten;
    const normal = { ok: true, commit, instanz: neu ? NEUE_INSTANZ : ALTE_INSTANZ };
    const seitNeustartMs = neustart === undefined ? undefined : uhr.jetzt() - neustart;
    const abweichung = faelle.healthz?.({ normal, neu, seitStartMs: uhr.jetzt() - START_MS, seitNeustartMs });
    return abweichung instanceof Response ? abweichung : json(abweichung ?? normal);
  };
  const dienst = {
    id: STAGING_DIENST,
    name: DIENST_NAME,
    ownerId: EIGENTUEMER,
    type: "web_service",
    autoDeploy: "no",
    autoDeployTrigger: "off",
    serviceDetails: { url: STAGING_ADRESSE },
    ...faelle.dienst,
  };
  const starteNeu = () => {
    const antwort = faelle.neustartAntwort?.();
    if (antwort !== undefined) return antwort;
    stand.neustartMs = uhr.jetzt();
    return new Response("", { status: HTTP_OK });
  };
  const logs = (suche) => {
    stand.logAbrufe += 1;
    const stoerung = faelle.logStoerung?.(stand.logAbrufe);
    if (stoerung !== undefined) return stoerung;
    const alle = logZeilen(zeiten());
    const zeilen = faelle.logs?.(alle, zeiten()) ?? alle;
    return logSeite(zeilen.filter(({ um }) => um + logVerzugMs <= uhr.jetzt()), { suche, jetzt: uhr.jetzt() });
  };
  const render = (url, { method = "GET", headers }) => {
    const [pfad] = url.href.slice(renderUrl.length).split("?");
    stand.render.push({ um: uhr.jetzt(), methode: method, pfad });
    if (new Headers(headers).get("authorization") !== `Bearer ${RENDER_ABGLEICH_SCHLUESSEL}`) return json({ message: "unauthorized" }, HTTP_NICHT_ANGEMELDET);
    const wege = {
      "GET /services": () => json(!faelle.dienstFehlt && url.searchParams.get("name") === DIENST_NAME ? [{ cursor: "c1", service: dienst }] : []),
      [`GET /services/${STAGING_DIENST}`]: () => (faelle.dienstFehlt ? json({ message: "not found" }, HTTP_UNBEKANNT) : json(dienst)),
      [`POST /services/${STAGING_DIENST}/restart`]: starteNeu,
      "GET /logs": () => logs(url.searchParams),
    };
    return wege[`${method} ${pfad}`]?.() ?? json({ message: "not found" }, HTTP_UNBEKANNT);
  };
  const abfrage = async (adresse, optionen = {}) => {
    gestellt.stand.bewegung += 1;
    const url = new URL(adresse);
    if (url.href.startsWith(renderUrl)) return render(url, optionen);
    if (url.origin === STAGING_ADRESSE && url.pathname === "/healthz") return healthz();
    return sonst(adresse, optionen);
  };
  const k6 = async (befehl, konfiguration) => {
    stand.k6.push(konfiguration);
    if (faelle.k6FehlerNachMs !== undefined) {
      await uhr.warten(faelle.k6FehlerNachMs);
      throw new Error("k6 endete mit 107");
    }
    await uhr.warten(K6_DAUER_MS);
    stand.k6EndeMs = uhr.jetzt() - START_MS;
    const alle = anrufeDesLaufs();
    return { ...MESSWERTE, ...(konfiguration.belege ? { anrufe: faelle.anrufe?.(alle, zeiten()) ?? alle } : {}) };
  };
  const mitEchtemProzess = (fuehreAus) => (befehl, konfiguration) => {
    stand.k6.push(konfiguration);
    stand.echterProzess = fuehreAus(befehl, konfiguration).finally(() => {
      stand.echterProzess = undefined;
    });
    return stand.echterProzess;
  };

  t.mock.method(globalThis, "fetch", abfrage);
  return {
    stand,
    abfrage,
    zeiten,
    geaendert: () => stand.render.filter(({ methode }) => methode !== "GET"),
    laufe: ({ echtesK6, ...optionen } = {}) =>
      treibe(fuehreStagingLastlaufAus({ umgebung: UMGEBUNG, abfrage, uhr, jetztMs: uhr.jetzt, fuehreAus: echtesK6 ? mitEchtemProzess(echtesK6) : k6, ...optionen }), gestellt, stand),
  };
}
