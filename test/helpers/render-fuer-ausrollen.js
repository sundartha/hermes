import { RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { aufLoopback } from "./hermes-fuer-auth-probe.js";

const MINUTE_MS = 60_000;
const STEHENDE_UHR = Object.freeze({ jetzt: () => Date.parse("2027-01-01T12:00:00Z") });
const DIENSTE = Object.freeze({ Hermes: "srv-hermes1", "hermes-web": "srv-hermesweb2", "hermes-staging": "srv-hermesstaging3" });
const DEPLOYS = /^\/services\/([^/]+)\/deploys$/;
const DEPLOY = /^\/services\/[^/]+\/deploys\/([^/]+)$/;
const ABBRUCH = /^\/services\/[^/]+\/deploys\/([^/]+)\/cancel$/;
const ABGELEHNT = "abgelehnt";
const NEUER_DEPLOY = "dep-neu";

const ANTWORTEN = Object.freeze({
  "201 mit Kennung": (deploy) => [201, deploy],
  "201 ohne Kennung": () => [201, {}],
  "202 ohne Inhalt": () => [202],
  "500 trotz angelegtem Deploy": () => [500, { message: "internal server error" }],
  "gar nicht": () => null,
  [ABGELEHNT]: () => [400, { message: "invalid commit" }],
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

export async function renderUndProduktion(t, welt) {
  const { live, healthz, uhr = STEHENDE_UHR, dienste = Object.keys(DIENSTE), auftrag = {}, weitereDeploys = [], gestoert } = welt;
  const { antwort: antwortArt = "201 mit Kennung", sichtbarNachMinuten = 0, fertigNachMinuten = 0, endet = "live", gemeldetNachMinuten = fertigNachMinuten } = auftrag;
  const schreibend = [];
  const beginn = uhr.jetzt();
  let neu = null;

  const minuteSeit = (zeitpunkt) => (uhr.jetzt() - zeitpunkt) / MINUTE_MS;
  const neuerStatus = () => {
    if (neu.abgebrochen) return "canceled";
    return minuteSeit(neu.seit) >= fertigNachMinuten ? endet : "build_in_progress";
  };
  const alsDeploy = ({ id, commit, status, trigger, seit }) => ({ id, commit: { id: commit }, status, trigger, createdAt: new Date(seit).toISOString() });
  const neuerDeploy = () => alsDeploy({ ...neu, status: neuerStatus() });

  function anlegen(dienst, { commitId }) {
    schreibend.push(`${dienstName(dienst)}: Deploy ${commitId}`);
    if (antwortArt !== ABGELEHNT) neu = { id: NEUER_DEPLOY, commit: commitId, trigger: "api", seit: uhr.jetzt() };
    return ANTWORTEN[antwortArt](neu === null ? null : neuerDeploy());
  }

  function abbrechen(id) {
    schreibend.push(`Abbruch ${id} nach ${minuteSeit(neu?.seit ?? beginn)} Minuten`);
    if (id !== neu?.id) return [404, { message: "not found" }];
    neu.abgebrochen = true;
    return [200, neuerDeploy()];
  }

  function deploysListen() {
    const weitere = weitereDeploys
      .map(({ minute, ...deploy }) => ({ ...deploy, seit: beginn + minute * MINUTE_MS }))
      .filter(({ seit }) => seit <= uhr.jetzt())
      .map(alsDeploy);
    const eigener = neu !== null && minuteSeit(neu.seit) >= sichtbarNachMinuten ? [neuerDeploy()] : [];
    const alle = [...weitere, ...eigener].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return [200, alle.map((deploy) => ({ cursor: "c", deploy }))];
  }

  function lesen({ pathname, searchParams }) {
    if (pathname === "/services") return [200, diensteSuchen(dienste, searchParams.get("name") ?? "")];
    if (DEPLOYS.test(pathname)) return deploysListen();
    return neu !== null && DEPLOY.exec(pathname)?.[1] === neu.id ? [200, neuerDeploy()] : [404, { message: "not found" }];
  }

  function schreiben(methode, pathname, koerper) {
    const [, dienst] = DEPLOYS.exec(pathname) ?? [];
    if (methode === "POST" && dienst !== undefined) return anlegen(dienst, koerper);
    const [, abgebrochen] = ABBRUCH.exec(pathname) ?? [];
    if (methode === "POST" && abgebrochen !== undefined) return abbrechen(abgebrochen);
    schreibend.push(`${methode} ${pathname}`);
    return [404, { message: "not found" }];
  }

  const produktionFaehrt = () => {
    const uebernommen = neu !== null && !neu.abgebrochen && endet === "live" && minuteSeit(neu.seit) >= gemeldetNachMinuten;
    return uebernommen ? neu.commit : live;
  };

  const renderUrl = await aufLoopback(t, async (anfrage, antwort) => {
    const koerper = await koerperLesen(anfrage);
    const adresse = new URL(anfrage.url, "http://127.0.0.1");
    if (anfrage.headers.authorization !== `Bearer ${RENDER_SCHLUESSEL_BEISPIEL}`) return antworten(antwort, [401, { message: "unauthorized" }]);
    if (gestoert?.test(adresse.pathname)) return antworten(antwort, [500, { message: "internal server error" }]);
    return antworten(antwort, anfrage.method === "GET" ? lesen(adresse) : schreiben(anfrage.method, adresse.pathname, koerper));
  });
  const produktionUrl = await aufLoopback(t, (anfrage, antwort) =>
    antworten(antwort, anfrage.url === "/healthz" ? (healthz ?? [200, { ok: true, commit: produktionFaehrt() }]) : [404, {}]),
  );
  return {
    umgebung: { RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL, RENDER_API_URL: renderUrl, PRODUKTION_URL: produktionUrl },
    auftraege: schreibend,
    stand: () => ({ render: neu === null ? null : neuerStatus(), produktion: produktionFaehrt() }),
  };
}
