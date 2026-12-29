import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { baueErsatz } from "./ersatz-attrappe.js";
import { statusAntwort, WIRKSAM } from "./staging-soll.js";
import { COMMIT, ERSATZ, ZUGAENGE } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_ANGENOMMEN = 202;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_UNBEKANNT = 404;
const GRUPPE_OHNE_ECHTE_ANRUFE = "staging-last";
const GEMELDETE_WERTE = ["MAX_CALLS_PER_HOUR", "LOGIN_RATE_LIMIT_PER_MIN", "RATE_LIMIT_PER_MIN", "PER_TARGET_CALL_CAP", "PER_TARGET_WINDOW_MS"];
const ERSATZ_DIENST = "srv-ersatzerfunden1";
export const MINUTE_MS = 60_000;
export const ALTER_COMMIT = "f".repeat(COMMIT.length);
export const STAGING = "hermes-staging";
export const ERSATZ_SERVER = "hermes-ersatz";
export const DIENSTE = Object.freeze({ [STAGING_DIENST]: STAGING, [ERSATZ_DIENST]: ERSATZ_SERVER });
export const WIE_BEI_RENDER = Object.freeze({ bauMs: 3 * MINUTE_MS, alteMs: MINUTE_MS, nacheinanderMs: 2 * MINUTE_MS });

const alsZeit = (ms) => new Date(ms).toISOString();

const instanzStarts = (anzahl, fertigUm, nacheinanderMs) => Array.from({ length: anzahl }, (_, stelle) => (stelle === 0 ? fertigUm : fertigUm + stelle * nacheinanderMs));

function baueDeploys(uhr, { id, commit, abbild, bauMs = 0, nacheinanderMs = 0, endet = "live", ohneKennung = false, sichtbarNachMs = 0 }) {
  const alle = [{ id: `dep-${id}vorher`, commit, um: -MINUTE_MS, fertigUm: 0, endet: "live", sichtbarUm: 0, abbild, starts: instanzStarts(abbild.instanzen, 0, 0) }];
  const fertig = ({ fertigUm }) => uhr.jetzt() >= fertigUm;
  const live = () => alle.filter((deploy) => deploy.endet === "live" && fertig(deploy));
  const zustand = (deploy) => {
    if (!fertig(deploy)) return "build_in_progress";
    return deploy.endet === "live" && deploy !== live().at(-1) ? "deactivated" : deploy.endet;
  };
  const zeige = (deploy) => ({ id: deploy.id, status: zustand(deploy), commit: { id: deploy.commit }, createdAt: alsZeit(deploy.um), trigger: "api" });
  return {
    live,
    skaliere: (anzahl) => {
      const laufender = live().at(-1);
      laufender.starts = Array.from({ length: anzahl }, (_, stelle) => laufender.starts[stelle] ?? uhr.jetzt());
    },
    beauftrage: (auftragsCommit, neuesAbbild) => {
      const um = uhr.jetzt();
      const ende = typeof endet === "function" ? endet(alle.length) : endet;
      const abstandMs = typeof nacheinanderMs === "function" ? nacheinanderMs(alle.length) : nacheinanderMs;
      const deploy = { id: `dep-${id}neu${alle.length}`, commit: auftragsCommit, um, fertigUm: um + bauMs, endet: ende, sichtbarUm: um + sichtbarNachMs, abbild: neuesAbbild, starts: instanzStarts(neuesAbbild.instanzen, um + bauMs, abstandMs) };
      alle.push(deploy);
      return ohneKennung ? [HTTP_ANGENOMMEN] : [HTTP_ANGELEGT, zeige(deploy)];
    },
    liste: () => [HTTP_OK, alle.filter(({ sichtbarUm }) => uhr.jetzt() >= sichtbarUm).toReversed().map((deploy) => ({ cursor: deploy.id, deploy: zeige(deploy) }))],
    lies: (gesucht) => {
      const deploy = alle.find((einer) => einer.id === gesucht);
      return deploy === undefined ? [HTTP_UNBEKANNT, {}] : [HTTP_OK, zeige(deploy)];
    },
  };
}

const instanzenVon = ({ id, abbild, starts }, jetzt) => starts.flatMap((startUm, stelle) => (jetzt >= startUm ? [{ id: `${id}-${stelle}`, stelle, abbild }] : []));

function laufendeInstanzen(uhr, deploys, { alteMs = 0 }) {
  const [neuester, vorheriger] = deploys.live().toReversed();
  const jetzt = uhr.jetzt();
  const neue = instanzenVon(neuester, jetzt);
  if (vorheriger === undefined) return { alte: [], neue };
  return {
    alte: instanzenVon(vorheriger, jetzt).filter(({ stelle }) => jetzt < neuester.fertigUm + (stelle + 1) * alteMs),
    neue,
  };
}

function gemeldeteGrenzen({ werte }) {
  const eigene = Object.fromEntries(GEMELDETE_WERTE.map((name) => [name, Number(werte[name])]));
  const MINUTEN_STARTER = werte.MINUTEN_STARTER.split(",").map(Number);
  return { ...WIRKSAM, ...eigene, MINUTEN_STARTER, SERVER_INSTANCES: Number(werte.SERVER_INSTANCES ?? 1) };
}

function baueStagingAntwort({ uhr, lage, commit, status = () => undefined }) {
  let abrufe = 0;
  return (_adresse, { headers } = {}) => {
    if (new Headers(headers).get("authorization") !== `Bearer ${ZUGAENGE.STAGING_STATUS_TOKEN}`) return Response.json({ error: "unauthorized" }, { status: HTTP_NICHT_ANGEMELDET });
    const antwortende = lage();
    const { id, abbild } = antwortende[abrufe % antwortende.length];
    abrufe += 1;
    const stand = { commit: commit(), instanz: id, grenzen: gemeldeteGrenzen(abbild), anrufe: abbild.gruppen.includes(GRUPPE_OHNE_ECHTE_ANRUFE) ? "attrappe" : "echt" };
    return status({ jetzt: uhr.jetzt(), abruf: abrufe, stand }) ?? statusAntwort(stand);
  };
}

export function stelleAuslieferung(uhr, { laeuft, commit = COMMIT, zeiten = {}, alteZaehlt = true, alteAntwortet = true, status, deploy = {}, ersatz = {} }) {
  const staging = baueDeploys(uhr, { id: "staging", commit, abbild: laeuft, bauMs: zeiten.bauMs, nacheinanderMs: zeiten.nacheinanderMs, ...deploy });
  const ersatzDeploys = baueDeploys(uhr, { id: "ersatz", commit: ersatz.commit ?? COMMIT, abbild: { instanzen: 1 }, bauMs: zeiten.bauMs, ...ersatz.deploy });
  const deploys = { [STAGING_DIENST]: staging, [ERSATZ_DIENST]: ersatzDeploys };
  const abgefragt = [];
  const instanzen = () => laufendeInstanzen(uhr, staging, zeiten);
  const antwortende = () => {
    const { alte, neue } = instanzen();
    return alteAntwortet && alte.length > 0 ? alte : neue;
  };
  const stagingAntwort = baueStagingAntwort({ uhr, lage: antwortende, commit: () => staging.live().at(-1).commit, status });
  const ersatzServer = baueErsatz({ status: (stand) => Response.json({ ...stand, commit: ersatzDeploys.live().at(-1).commit }) });
  return {
    deploys,
    abgefragt,
    skaliere: staging.skaliere,
    zaehle: () => {
      const { alte, neue } = instanzen();
      return [HTTP_OK, [...(alteZaehlt ? alte : []), ...neue].map(({ id }) => ({ id, createdAt: alsZeit(0), status: "RUNNING" }))];
    },
    findeDienst: (name) => [HTTP_OK, Object.entries(DIENSTE).filter(([, einer]) => einer === name).map(([id]) => ({ cursor: "c", service: { id, name } }))],
    abfrage: async (adresse, optionen) => {
      const { origin, pathname } = new URL(adresse);
      abgefragt.push(`${origin}${pathname}`);
      if (origin === ERSATZ) {
        if (ersatz.weg) throw new TypeError("fetch failed");
        return ersatzServer.abfrage(adresse, optionen);
      }
      if (origin === STAGING_ADRESSE && pathname === "/intern/status") return stagingAntwort(adresse, optionen);
      return Response.json({}, { status: HTTP_UNBEKANNT });
    },
  };
}
