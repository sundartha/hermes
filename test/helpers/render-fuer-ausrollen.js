import { RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { aufLoopback, hermesAntwortetWieErwartet, OPENAI_ADRESSE } from "./hermes-fuer-auth-probe.js";

const MINUTE_MS = 60_000;
const EIN_TAG_VORHER = -1440;
const STEHENDE_UHR = Object.freeze({ jetzt: () => Date.parse("2027-01-01T12:00:00Z") });
const SERVER = "Hermes";
const WEBSITE = "hermes-web";
const DIENSTE = Object.freeze({ [SERVER]: "srv-hermes1", [WEBSITE]: "srv-hermesweb2", "hermes-staging": "srv-hermesstaging3" });
const NEUE_DEPLOYS = Object.freeze({ [SERVER]: "dep-neu", [WEBSITE]: "dep-webneu" });
const BISHERIGE_DEPLOYS = Object.freeze({ [SERVER]: "dep-bisher", [WEBSITE]: "dep-webbisher" });
const DEPLOYS = /^\/services\/([^/]+)\/deploys$/;
const DEPLOY = /^\/services\/([^/]+)\/deploys\/([^/]+)$/;
const ABBRUCH = /^\/services\/([^/]+)\/deploys\/([^/]+)\/cancel$/;
const ABGELEHNT = "abgelehnt";
const AUTH_PROBE = "hermes-probe-auth";
const NICHT_GEFUNDEN = Object.freeze([404, { message: "not found" }]);

const ANTWORTEN = Object.freeze({
  "201 mit Kennung": (deploy) => [201, deploy],
  "201 ohne Kennung": () => [201, {}],
  "202 ohne Inhalt": () => [202],
  "500 trotz angelegtem Deploy": () => [500, { message: "internal server error" }],
  "gar nicht": () => null,
  [ABGELEHNT]: () => [400, { message: "invalid commit" }],
});

const ABBRUCH_ANTWORTEN = Object.freeze({
  409: () => [409, { message: "deploy is not cancelable" }],
  500: () => [500, { message: "internal server error" }],
  "gar nicht": () => null,
  "200, Deploy schon live": (deploy) => [200, { ...deploy, status: "live" }],
  "200, Deploy noch im Bau": (deploy) => [200, { ...deploy, status: "build_in_progress" }],
});

function antworten(antwort, ergebnis) {
  if (ergebnis === null) return antwort.destroy();
  const [status, koerper] = ergebnis;
  antwort.writeHead(status, { "content-type": "application/json" });
  return antwort.end(koerper === undefined ? undefined : JSON.stringify(koerper));
}

async function koerperLesen(anfrage) {
  const stuecke = [];
  for await (const stueck of anfrage) stuecke.push(stueck);
  return stuecke.length === 0 ? {} : JSON.parse(Buffer.concat(stuecke).toString());
}

function diensteSuchen(namen, gesucht) {
  return namen
    .filter((name) => name.toLowerCase().includes(gesucht.toLowerCase()))
    .map((name) => ({ cursor: "c", service: { id: DIENSTE[name], name } }));
}

function dienstName(id) {
  return Object.keys(DIENSTE).find((name) => DIENSTE[name] === id) ?? id;
}

function alsDeploy({ id, commit, status, trigger, seit }) {
  return { id, commit: { id: commit }, status, trigger, createdAt: new Date(seit).toISOString() };
}

function auftragsAblauf({ antwort = "201 mit Kennung", sichtbarNachMinuten = 0, fertigNachMinuten = 0, endet = "live", gemeldetNachMinuten = fertigNachMinuten, abbruchAntwort } = {}) {
  return { antwort, sichtbarNachMinuten, fertigNachMinuten, endet, gemeldetNachMinuten, abbruchAntwort };
}

export async function renderUndProduktion(t, welt) {
  const { live, liveDurch = "manual", healthz, uhr = STEHENDE_UHR, dienste = Object.keys(DIENSTE), auftrag, website, weitereDeploys = [], gestoert, gestoertAbMinute = 0, beiAuftrag = () => {}, abweichend = {}, werkzeugliste, alteInstanzMinuten = 0 } = welt;
  const ablaeufe = { [SERVER]: auftragsAblauf(auftrag), [WEBSITE]: auftragsAblauf(website) };
  const auftraege = [];
  const verlauf = [];
  const proben = [];
  const neue = new Map();
  const beginn = uhr.jetzt();
  let healthzGelesen = false;

  const minuteSeit = (zeitpunkt) => (uhr.jetzt() - zeitpunkt) / MINUTE_MS;
  const schreibend = (zeile) => {
    auftraege.push(zeile);
    verlauf.push(zeile);
  };
  const neuerStatus = (name) => {
    const neu = neue.get(name);
    if (neu === undefined) return null;
    if (neu.abgebrochen) return "canceled";
    return minuteSeit(neu.seit) >= ablaeufe[name].fertigNachMinuten ? ablaeufe[name].endet : "build_in_progress";
  };
  const neuerDeploy = (name) => alsDeploy({ ...neue.get(name), status: neuerStatus(name) });

  function anlegen(name, { commitId }) {
    schreibend(`${name}: Deploy ${commitId}`);
    beiAuftrag(name);
    const { antwort } = ablaeufe[name];
    if (antwort === ABGELEHNT) return ANTWORTEN[antwort]();
    neue.set(name, { id: NEUE_DEPLOYS[name], commit: commitId, trigger: "api", seit: uhr.jetzt() });
    return ANTWORTEN[antwort](neuerDeploy(name));
  }

  function abbrechen(name, id) {
    const neu = neue.get(name);
    schreibend(`Abbruch ${id} nach ${minuteSeit(neu?.seit ?? beginn)} Minuten`);
    if (id !== neu?.id) return NICHT_GEFUNDEN;
    const { abbruchAntwort } = ablaeufe[name];
    if (abbruchAntwort !== undefined) return ABBRUCH_ANTWORTEN[abbruchAntwort](neuerDeploy(name));
    neu.abgebrochen = true;
    return [200, neuerDeploy(name)];
  }

  function weitererDeploy({ minute, liveNachHealthz, status, ...deploy }) {
    return { ...deploy, status: liveNachHealthz && healthzGelesen ? "live" : status, seit: beginn + minute * MINUTE_MS };
  }

  function deploysListen(name) {
    const bisher = { id: BISHERIGE_DEPLOYS[name], minute: EIN_TAG_VORHER, commit: live, trigger: name === SERVER ? liveDurch : "manual", status: neuerStatus(name) === "live" ? "deactivated" : "live" };
    const fremde = weitereDeploys.filter(({ dienst = SERVER }) => dienst === name);
    const weitere = [bisher, ...fremde].map(weitererDeploy).filter(({ seit }) => seit <= uhr.jetzt());
    const neu = neue.get(name);
    const eigener = neu !== undefined && minuteSeit(neu.seit) >= ablaeufe[name].sichtbarNachMinuten ? [neuerDeploy(name)] : [];
    const alle = [...weitere.map(alsDeploy), ...eigener].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return [200, alle.map((deploy) => ({ cursor: "c", deploy }))];
  }

  function lesen({ pathname, searchParams }) {
    if (pathname === "/services") return [200, diensteSuchen(dienste, searchParams.get("name") ?? "")];
    const liste = DEPLOYS.exec(pathname);
    if (liste !== null) return deploysListen(dienstName(liste[1]));
    const [, dienst, id] = DEPLOY.exec(pathname) ?? [];
    const name = dienstName(dienst);
    return id !== undefined && neue.get(name)?.id === id ? [200, neuerDeploy(name)] : NICHT_GEFUNDEN;
  }

  function schreiben(methode, pathname, koerper) {
    const [, dienst] = DEPLOYS.exec(pathname) ?? [];
    if (methode === "POST" && dienst !== undefined) return anlegen(dienstName(dienst), koerper);
    const [, abbruchDienst, id] = ABBRUCH.exec(pathname) ?? [];
    if (methode === "POST" && id !== undefined) return abbrechen(dienstName(abbruchDienst), id);
    schreibend(`${methode} ${pathname}`);
    return NICHT_GEFUNDEN;
  }

  const produktionFaehrt = () => {
    const neu = neue.get(SERVER);
    const { endet, gemeldetNachMinuten } = ablaeufe[SERVER];
    const uebernommen = neu !== undefined && !neu.abgebrochen && endet === "live" && minuteSeit(neu.seit) >= gemeldetNachMinuten;
    return uebernommen ? neu.commit : live;
  };

  function probeTrifftAlteInstanz() {
    proben.push(minuteSeit(beginn));
    return proben.at(-1) - proben[0] < alteInstanzMinuten;
  }

  function gesundheit(anfrage) {
    healthzGelesen = true;
    if (healthz !== undefined) return healthz;
    const alt = anfrage.headers["user-agent"] === AUTH_PROBE && probeTrifftAlteInstanz();
    const commit = alt ? live : produktionFaehrt();
    const meldung = `Produktion meldet ${commit}`;
    if (commit !== live && !verlauf.includes(meldung)) verlauf.push(meldung);
    return [200, { ok: true, commit }];
  }

  const renderUrl = await aufLoopback(t, async (anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://127.0.0.1");
    if (anfrage.headers.authorization !== `Bearer ${RENDER_SCHLUESSEL_BEISPIEL}`) return antworten(antwort, [401, { message: "unauthorized" }]);
    if (minuteSeit(beginn) >= gestoertAbMinute && gestoert?.test(adresse.pathname)) return antworten(antwort, [500, { message: "internal server error" }]);
    return antworten(antwort, anfrage.method === "GET" ? lesen(adresse) : schreiben(anfrage.method, adresse.pathname, await koerperLesen(anfrage)));
  });
  const produktionUrl = await hermesAntwortetWieErwartet(t, { healthz: gesundheit, abweichend: { [OPENAI_ADRESSE]: 200, ...abweichend }, werkzeugliste });
  return {
    umgebung: { RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL, RENDER_API_URL: renderUrl, PRODUKTION_URL: produktionUrl },
    auftraege,
    verlauf,
    proben,
    stand: () => ({ server: neuerStatus(SERVER), produktion: produktionFaehrt(), website: neuerStatus(WEBSITE) }),
  };
}
