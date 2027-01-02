import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COMMIT_MUSTER, DEPLOY_ID, zeileBauen } from "./ausgabe.mjs";
import { ABGELOEST, deployEndeAbwarten, eindeutigAbgelehnt, produktionAbwarten, ROLLBACK } from "./deploy.mjs";
import { dateiAusCommit, gitLesen } from "./git.mjs";
import { notfallErlaubt } from "./herkunft.mjs";
import { hermesZugang, renderZugang } from "./netz.mjs";
import { DEPLOY_TAKTE, ECHTE_UHR } from "./takt.mjs";
import { authProbieren, skriptMitAngabenStarten } from "./staging.mjs";

const PROBE_PFAD = "scripts/probe-auth.sh";
const PRODUKTION_ANGABEN = Object.freeze({ OPENAI_TOKEN_GESETZT: "ja", STARTSEITE_UMGELEITET: "ja" });
const ANRUFPAUSE_ADRESSE = "/intern/anrufpause";

export async function zielKenntAnrufpause({ commit, repoDir }) {
  return (await gitLesen(repoDir, ["grep", "-lF", ANRUFPAUSE_ADRESSE, commit, "--", "src"])) !== null;
}

export async function zielProbeStarten({ url, commit, repoDir, ausgabe }) {
  const inhalt = await dateiAusCommit(repoDir, commit, PROBE_PFAD);
  if (inhalt === null) return null;
  const ordner = mkdtempSync(join(tmpdir(), "probe-auth-ziel-"));
  try {
    const pfad = join(ordner, "probe-auth.sh");
    writeFileSync(pfad, inhalt);
    return await skriptMitAngabenStarten({ pfad, argumente: [url, commit], angaben: PRODUKTION_ANGABEN, ausgabe });
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const HTTP_OK = 200;
const HTTP_ANGELEGT = 201;
const HTTP_NICHT_ANGEMELDET = 401;
const EXIT_OK = 0;
const EXIT_ABWEICHUNG = 1;
const LIVE = "live";
export const VORHER = "vorher";
const AUSLIEFERN = new Set(["commit", "checksPass", "off"]);
const ALTES_AUSLIEFERN = new Map([
  ["yes", "commit"],
  ["no", "off"],
]);

function ausliefernAus(dienst) {
  if (AUSLIEFERN.has(dienst?.autoDeployTrigger)) return dienst.autoDeployTrigger;
  return ALTES_AUSLIEFERN.get(dienst?.autoDeploy) ?? null;
}

async function ausliefernLesen({ render, ausgabe }, schluessel) {
  const { status, daten } = await render.dienst();
  const wert = status === HTTP_OK ? ausliefernAus(daten) : null;
  if (wert === null) ausgabe.melde("ausliefern_unlesbar", { http: status });
  else ausgabe.melde(schluessel, { ausliefern: wert });
  return wert;
}

function gueltigerDeploy(deploy) {
  return (
    DEPLOY_ID.test(deploy?.id ?? "") &&
    COMMIT_MUSTER.test(deploy.commit?.id ?? "") &&
    typeof deploy.finishedAt === "string"
  );
}

function deploysAus(daten) {
  const eintraege = Array.isArray(daten) ? daten.map((eintrag) => eintrag?.deploy) : [];
  return eintraege.filter(gueltigerDeploy);
}

function frueherAbgeloest(deploy, laufend) {
  return deploy.status === ABGELOEST && deploy.commit.id !== laufend;
}

function zielWaehlen(deploys, { laufend, ziel }) {
  if (ziel !== VORHER) {
    return deploys.find((deploy) => frueherAbgeloest(deploy, laufend) && deploy.commit.id === ziel);
  }
  const anker = deploys.findLastIndex(
    (deploy) => deploy.commit.id === laufend && deploy.trigger !== ROLLBACK,
  );
  if (anker === -1) return undefined;
  return deploys.slice(anker + 1).find((deploy) => frueherAbgeloest(deploy, laufend));
}

async function zielSuchen({ render, ausgabe }, ziel) {
  const { status, daten } = await render.liste();
  if (status !== HTTP_OK) {
    ausgabe.melde("abbruch_http", { schritt: "deploy_liste", http: status });
    return null;
  }
  const deploys = deploysAus(daten);
  const live = deploys.find((deploy) => deploy.status === LIVE);
  if (live === undefined) {
    ausgabe.melde("rot_kein_live");
    return null;
  }
  ausgabe.melde("produktion", { commit: live.commit.id });
  const gewaehlt = zielWaehlen(deploys, { laufend: live.commit.id, ziel });
  if (gewaehlt === undefined) {
    ausgabe.melde("rot_kein_ziel");
    return null;
  }
  ausgabe.melde("rollback_ziel", { commit: gewaehlt.commit.id });
  return { gewaehlt, bekannt: new Set(deploys.map((deploy) => deploy.id)) };
}

function umgebungsDeploy(eintrag) {
  const ausloeser = eintrag?.event?.details?.trigger;
  return ausloeser?.envUpdated === true;
}

function umgebungGeaendert(daten) {
  const eintraege = Array.isArray(daten) ? daten : [];
  return eintraege.filter(umgebungsDeploy);
}

async function umgebungPruefen({ render, ausgabe }, ziel) {
  const { status, daten } = await render.ereignisse(ziel.finishedAt);
  if (status === HTTP_OK) {
    const anzahl = umgebungGeaendert(daten).length;
    if (anzahl > 0) ausgabe.melde("umgebung_geaendert", { anzahl });
  } else {
    ausgabe.melde("umgebung_nicht_pruefbar", { http: status });
  }
  ausgabe.melde("umgebung_save_only");
}

function neuerRollback(daten, bekannt) {
  const eintraege = Array.isArray(daten) ? daten.map((eintrag) => eintrag?.deploy) : [];
  return eintraege.find(
    (deploy) =>
      deploy?.trigger === ROLLBACK && DEPLOY_ID.test(deploy.id ?? "") && !bekannt.has(deploy.id),
  );
}

async function rollbackNachsehen({ render, ausgabe }, bekannt) {
  const { status, daten } = await render.liste();
  const gefunden = status === HTTP_OK ? neuerRollback(daten, bekannt) : undefined;
  if (gefunden === undefined) {
    ausgabe.melde("rollback_nicht_gefunden", { http: status });
    return "";
  }
  ausgabe.melde("rollback_laeuft_trotzdem", { id: gefunden.id });
  return gefunden.id;
}

async function rollbackAusloesen(kontext, { gewaehlt, bekannt }) {
  const { status, daten } = await kontext.render.zurueckrollen(gewaehlt.id);
  kontext.ausgabe.melde("rollback_ausgeloest", { http: status });
  if (status === HTTP_ANGELEGT) {
    if (DEPLOY_ID.test(daten?.id ?? "")) return { id: daten.id, bestaetigt: true };
    kontext.ausgabe.melde("abbruch", { schritt: "rollback" });
    return { id: "", bestaetigt: true };
  }
  kontext.ausgabe.melde("abbruch_http", { schritt: "rollback", http: status });
  if (eindeutigAbgelehnt(status)) {
    kontext.ausgabe.melde("rollback_abgelehnt", { http: status });
    return null;
  }
  return { id: await rollbackNachsehen(kontext, bekannt), bestaetigt: false };
}

async function rollbackLaufen(kontext, { id, commit }) {
  if (id === "") return false;
  const { live } = await deployEndeAbwarten(kontext, { id });
  if (!live) return false;
  return produktionAbwarten(kontext, commit);
}

async function ausliefernWiederherstellen(kontext, vorher) {
  let jetzt = await ausliefernLesen(kontext, "ausliefern_nachher");
  if (jetzt !== null && jetzt !== vorher) {
    const { status } = await kontext.render.dienstAendern({ autoDeployTrigger: vorher });
    kontext.ausgabe.melde("ausliefern_zurueckgesetzt", { ausliefern: vorher, http: status });
    jetzt = await ausliefernLesen(kontext, "ausliefern_nachher");
  }
  const gleich = jetzt === vorher;
  kontext.ausgabe.melde("ausliefern_wie_vorher", { ok: gleich });
  return gleich;
}

export async function produktionPruefen({ hermes, ausgabe, uhr, einstellungen, probeAuth = zielProbeStarten }, commit) {
  const { produktionUrl: url, repoDir } = einstellungen;
  const { exit, abweichungen } = await authProbieren({
    probeAuth: (angaben) => probeAuth({ ...angaben, repoDir }),
    umgebung: "Produktion",
    url,
    commit,
    ausgabe,
    uhr,
  });
  if (exit === null) {
    ausgabe.melde("rot_probe_auth_fehlt");
    return { inOrdnung: false, abgeschlossen: false, abweichungen };
  }
  ausgabe.melde("probe_auth_produktion", { exit });
  const http = await hermes.mcpOhneAnmeldung();
  ausgabe.melde("mcp_ohne_anmeldung", { http });
  const mcp = http === HTTP_NICHT_ANGEMELDET ? [] : [zeileBauen("mcp_ohne_anmeldung", { http })];
  return {
    inOrdnung: exit === EXIT_OK && mcp.length === 0,
    abgeschlossen: exit === EXIT_OK || exit === EXIT_ABWEICHUNG,
    abweichungen: [...abweichungen, ...mcp],
  };
}

async function rollbackDurchfuehren(kontext, { vorher, gewaehlt, bekannt }) {
  const ausgeloest = await rollbackAusloesen(kontext, { gewaehlt, bekannt });
  if (ausgeloest === null) return false;
  const gelaufen = await rollbackLaufen(kontext, { id: ausgeloest.id, commit: gewaehlt.commit.id });
  const wiederhergestellt = await ausliefernWiederherstellen(kontext, vorher);
  if (!ausgeloest.bestaetigt || !gelaufen || !wiederhergestellt) return false;
  const ziel = { commit: gewaehlt.commit.id, repoDir: kontext.einstellungen.repoDir };
  if (!(await kontext.anrufpauseImZiel(ziel))) kontext.ausgabe.melde("ziel_ohne_anrufpause");
  if (!(await produktionPruefen(kontext, ziel.commit)).inOrdnung) return false;
  kontext.ausgabe.melde("probeanruf");
  return true;
}

async function rollbackAblauf(kontext, ziel) {
  const vorher = await ausliefernLesen(kontext, "ausliefern_vorher");
  if (vorher === null) return false;
  const gefunden = await zielSuchen(kontext, ziel);
  if (gefunden === null) return false;
  await umgebungPruefen(kontext, gefunden.gewaehlt);
  return rollbackDurchfuehren(kontext, { vorher, ...gefunden });
}

export async function zurueckrollen({
  einstellungen,
  ziel,
  ausgabe,
  uhr = ECHTE_UHR,
  takte = DEPLOY_TAKTE,
  probeAuth = zielProbeStarten,
  anrufpauseImZiel = zielKenntAnrufpause,
}) {
  if (!notfallErlaubt(einstellungen, ausgabe)) return false;
  const kontext = {
    render: renderZugang(einstellungen),
    hermes: hermesZugang(einstellungen.produktionUrl),
    einstellungen,
    ausgabe,
    uhr,
    takte,
    probeAuth,
    anrufpauseImZiel,
  };
  const ok = await rollbackAblauf(kontext, ziel);
  return ok;
}
