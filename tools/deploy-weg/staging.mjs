import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { fremderSigner } from "../../scripts/last/webhooks.mjs";
import { Abbruch, ausgabenSchreiben, COMMIT_MUSTER, fremdeZeilenMelden, statusWort, ZEITPUNKT } from "./ausgabe.mjs";
import { RENDER_AUSGENOMMENE_PFADE, STAGING_BAU_SCHWELLE, STAGING_SOFORT_PFADE } from "./einstellungen.mjs";
import { jobGelaufen } from "./herkunft.mjs";
import { githubZugang, hermesZugang, renderKonto, renderZugang } from "./netz.mjs";
import { abwarten, ECHTE_UHR, STAGING_PIN_TAKTE, STAGING_TAKTE, wiederholenBisFrist } from "./takt.mjs";

const PFLICHT_LISTE = fileURLToPath(new URL("../../src/konfiguration/pflicht-einstellungen.json", import.meta.url));
const NAME_MUSTER = /^[A-Z][A-Z0-9_]{0,79}$/;
const STAGING_UMGEBUNG = "staging";
const PROBE_AUTH = fileURLToPath(new URL("../../scripts/probe-auth.sh", import.meta.url));
const HTTP_OK = 200;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const KENNUNG_LAENGE = 12;
const HEALTHZ_LESUNGEN = 12;
const MS_JE_SEKUNDE = 1000;
const SIGNATUR_KOPF = "telnyx-signature-ed25519";
const ZEIT_KOPF = "telnyx-timestamp";
const EXIT_OK = 0;
const EXIT_NICHT_GESTARTET = 127;
const PIN_VERLETZT = "Ziel-Pin verletzt";
const ERREICHT = "erreicht";
const UEBERHOLT = "ueberholt";
const STAGING_LAEUFE = "/actions/workflows/staging.yml/runs";
const LAEUFE_JE_SEITE = 100;
const LAEUFE_SEITEN_HOECHSTENS = 5;
const VERGLEICH_HOECHSTENS = 250;
const DATEIEN_HOECHSTENS = 300;
const PUSH = "push";
const HTTP_ANGELEGT = 201;
const HTTP_ANGENOMMEN = 202;
const DEPLOYS_ANZEIGEN = 3;
const STAGING_DIENSTE = Object.freeze(["hermes-staging", "hermes-web-staging"]);

export function skriptStarten(pfad, argumente, ausgabe) {
  return new Promise((fertig) => {
    const kind = spawn("bash", [pfad, ...argumente], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: env.PATH ?? "" },
    });
    const standard = [];
    const fehler = [];
    kind.stdout.on("data", (stueck) => standard.push(stueck));
    kind.stderr.on("data", (stueck) => fehler.push(stueck));
    kind.on("error", () => fertig(EXIT_NICHT_GESTARTET));
    kind.on("close", (code) => {
      const exit = code ?? EXIT_NICHT_GESTARTET;
      if (exit !== EXIT_OK && ausgabe !== undefined) fremdeZeilenMelden(ausgabe, Buffer.concat([...standard, ...fehler]).toString());
      fertig(exit);
    });
  });
}

export function probeAuthStarten({ url, commit, ausgabe }) {
  return skriptStarten(PROBE_AUTH, [url, commit], ausgabe);
}

function gemeldetMelden(ausgabe, gemeldet) {
  if (COMMIT_MUSTER.test(gemeldet ?? "")) ausgabe.melde("staging_gemeldet", { commit: gemeldet });
  else ausgabe.melde("staging_ohne_commit");
}

function stagingBeobachter({ hermes, github, commit, ausgabe }) {
  const aelter = new Set();
  let bisher;
  return async () => {
    const gemeldet = await hermes.commit();
    if (gemeldet !== bisher) gemeldetMelden(ausgabe, gemeldet);
    bisher = gemeldet;
    if (gemeldet === commit) return ERREICHT;
    if (!COMMIT_MUSTER.test(gemeldet ?? "") || aelter.has(gemeldet)) return undefined;
    const { status, daten } = await github.lesen("/compare/" + commit + "..." + gemeldet);
    if (status !== HTTP_OK) return undefined;
    if (daten?.status === "ahead") {
      ausgabe.melde("staging_ueberholt", { commit: gemeldet });
      return UEBERHOLT;
    }
    aelter.add(gemeldet);
    return undefined;
  };
}

async function stagingAbwarten({ einstellungen, commit, ausgabe, uhr, takte }) {
  const hermes = hermesZugang(einstellungen.stagingUrl);
  const github = githubZugang(einstellungen);
  const beobachter = stagingBeobachter({ hermes, github, commit, ausgabe });
  const ergebnis = await abwarten({ uhr, ...takte }, beobachter);
  if (ergebnis.schutzgrenze) {
    ausgabe.melde("schutzgrenze", { schritt: "staging", minuten: ergebnis.minuten });
    if (einstellungen.renderSchluessel !== undefined) await stagingDeploysMelden({ einstellungen, ausgabe });
    return false;
  }
  if (ergebnis.wert === UEBERHOLT) return false;
  ausgabe.melde("staging_erreicht", { commit });
  return true;
}

function webhookZiele(commit) {
  const unbekannt = "probe-nicht-vorhanden-" + commit.slice(0, KENNUNG_LAENGE);
  return [
    { teil: "voice/outbound", pfad: "/voice/outbound?callId=" + unbekannt },
    { teil: "voice/status", pfad: "/voice/status" },
  ];
}

function webhookKopf(signer, zeit, formular) {
  return { [SIGNATUR_KOPF]: signer.sign(zeit, formular), [ZEIT_KOPF]: zeit };
}

async function webhookProbe({ hermes, ziel, signer, ausgabe, uhr, commit }) {
  const formular = new URLSearchParams({
    CallSid: "CAprobe" + commit.slice(0, KENNUNG_LAENGE),
    CallStatus: "ringing",
  }).toString();
  const zeit = String(Math.floor(uhr.jetzt() / MS_JE_SEKUNDE));
  const kopf = webhookKopf(signer, zeit, formular);
  const http = await hermes.webhook({ pfad: ziel.pfad, formular, kopf });
  ausgabe.melde("probe_webhook_fremd", { teil: ziel.teil, http });
  return { teil: ziel.teil, http };
}

export async function fremdeWebhooksProbieren({ hermes, commit, ausgabe, uhr }) {
  const signer = fremderSigner();
  const ergebnisse = [];
  for (const ziel of webhookZiele(commit)) {
    ergebnisse.push(await webhookProbe({ hermes, ziel, ausgabe, uhr, commit, signer }));
  }
  return ergebnisse;
}

async function webhooksProbieren(kontext) {
  const ergebnisse = await fremdeWebhooksProbieren(kontext);
  return ergebnisse.every(({ http }) => http === HTTP_VERBOTEN);
}

async function abgewieseneJeInstanz(hermes) {
  const staende = new Map();
  for (let lesung = 0; lesung < HEALTHZ_LESUNGEN; lesung++) {
    const { instanz, abgewiesen } = await hermes.abgewieseneWebhooks();
    staende.set(instanz, abgewiesen);
  }
  return staende;
}

function zuwachsGleicherInstanzen(vorher, nachher) {
  let summe = 0;
  for (const [instanz, bisher] of vorher) {
    if (nachher.has(instanz)) summe += nachher.get(instanz) - bisher;
  }
  return summe;
}

export function fruehwarnungOk({ stand, basis, eigene, ausgabe }) {
  const zuviel = stand.webhooksAbgewiesen - basis - eigene;
  const rot = zuviel > 0 || stand.anrufeUeberHoechstdauer >= 1;
  if (rot) ausgabe.melde("fruehwarnung", { abgewiesen: zuviel, anrufe: stand.anrufeUeberHoechstdauer });
  return !rot;
}

export function absichtlichRotMelden({ einstellungen, ausgabe }) {
  if (!einstellungen.absichtlichRot) return false;
  ausgabe.melde("absichtlich_rot");
  return true;
}

function pinBeobachter(ausgabe) {
  const beobachter = {
    verletzt: false,
    ausgabe: Object.freeze({
      ...ausgabe,
      melde(schluessel, werte) {
        if (schluessel === "probe_auth_zeile" && werte.zeile.includes(PIN_VERLETZT)) beobachter.verletzt = true;
        ausgabe.melde(schluessel, werte);
      },
    }),
  };
  return beobachter;
}

function pinWartetMelden({ ausgabe, commit, gemeldet, letzter }) {
  if (!letzter) ausgabe.melde("pin_wartet", { commit });
  else if (COMMIT_MUSTER.test(gemeldet ?? "")) ausgabe.melde("pin_fristende", { commit, gemeldet });
  else ausgabe.melde("pin_fristende_ohne_stand", { commit });
}

function authProbieren({ probeAuth, url, commit, ausgabe, uhr, pinTakte }) {
  return wiederholenBisFrist({ uhr, ...pinTakte }, async ({ letzter }) => {
    const beobachter = pinBeobachter(ausgabe);
    const exit = await probeAuth({ url, commit, ausgabe: beobachter.ausgabe });
    if (beobachter.verletzt) pinWartetMelden({ ausgabe, commit, letzter });
    return { fertig: !beobachter.verletzt, exit };
  });
}

function stagingStandLesen({ hermes, einstellungen, commit, ausgabe, uhr, pinTakte }) {
  return wiederholenBisFrist({ uhr, ...pinTakte }, async ({ letzter }) => {
    const stand = await hermes.betriebsstatus(einstellungen.statusToken);
    const wartet = stand.gesund && stand.commit !== commit;
    if (wartet) pinWartetMelden({ ausgabe, commit, gemeldet: stand.commit, letzter });
    return { fertig: !wartet, stand };
  });
}

async function standProbieren({ hermes, einstellungen, commit, ausgabe, basis, uhr, pinTakte }) {
  const nachher = await abgewieseneJeInstanz(hermes);
  const { stand } = await stagingStandLesen({ hermes, einstellungen, commit, ausgabe, uhr, pinTakte });
  const { status, gesund, commit: gemeldet, telnyxSchluessel } = stand;
  const ok = gesund && gemeldet === commit;
  ausgabe.melde("probe_stand", { http: status, ok });
  ausgabe.melde("telnyx_schluessel", { http: status, ok: telnyxSchluessel });
  const eigene = webhookZiele(commit).length;
  const gezaehlt = { ...stand, webhooksAbgewiesen: zuwachsGleicherInstanzen(basis, nachher) };
  return fruehwarnungOk({ stand: gezaehlt, basis: 0, eigene, ausgabe }) && ok && telnyxSchluessel;
}

export async function staging({
  einstellungen,
  commit,
  ausgabe,
  uhr = ECHTE_UHR,
  takte = STAGING_TAKTE,
  pinTakte = STAGING_PIN_TAKTE,
  probeAuth = probeAuthStarten,
}) {
  if (!(await stagingAbwarten({ einstellungen, commit, ausgabe, uhr, takte }))) return false;
  const { exit } = await authProbieren({ probeAuth, url: einstellungen.stagingUrl, commit, ausgabe, uhr, pinTakte });
  ausgabe.melde("probe_auth", { exit });
  const http = await hermesZugang(einstellungen.stagingUrl).mcpOhneAnmeldung();
  ausgabe.melde("mcp_ohne_anmeldung", { http });
  const hermes = hermesZugang(einstellungen.stagingUrl);
  const basis = await abgewieseneJeInstanz(hermes);
  const webhooks = await webhooksProbieren({ hermes, commit, ausgabe, uhr });
  const stand = await standProbieren({ hermes, einstellungen, commit, ausgabe, basis, uhr, pinTakte });
  if (absichtlichRotMelden({ einstellungen, ausgabe })) return false;
  return exit === EXIT_OK && http === HTTP_NICHT_ANGEMELDET && webhooks && stand;
}

function segmentPasst(segment, muster) {
  let zs = 0;
  let mz = 0;
  let stern = -1;
  let marke = 0;
  while (zs < segment.length) {
    if (muster[mz] === "*") {
      stern = mz++;
      marke = zs;
    } else if (mz < muster.length && muster[mz] === segment[zs]) {
      mz++;
      zs++;
    } else if (stern >= 0) {
      mz = stern + 1;
      zs = ++marke;
    } else {
      return false;
    }
  }
  while (muster[mz] === "*") mz++;
  return mz === muster.length;
}

function globPasst(pfad, muster) {
  const teile = pfad.split("/");
  const regeln = muster.split("/");
  let tz = 0;
  let rz = 0;
  let doppel = -1;
  let marke = 0;
  while (tz < teile.length) {
    if (regeln[rz] === "**") {
      doppel = rz++;
      marke = tz;
    } else if (rz < regeln.length && segmentPasst(teile[tz], regeln[rz])) {
      rz++;
      tz++;
    } else if (doppel >= 0) {
      rz = doppel + 1;
      tz = ++marke;
    } else {
      return false;
    }
  }
  while (regeln[rz] === "**") rz++;
  return rz === regeln.length;
}

function passtZu(pfad, muster) {
  return muster.some((eintrag) => globPasst(pfad, eintrag));
}

function zaehltAlsMerge(pfade) {
  return pfade.length === 0 || pfade.some((pfad) => !passtZu(pfad, RENDER_AUSGENOMMENE_PFADE));
}

export function stagingBauen({ ereignis, merges }) {
  if (ereignis !== PUSH) return { bauen: true, bauart: "anlass" };
  if (merges === null) return { bauen: true, bauart: "unklar" };
  if (merges.flat().some((pfad) => passtZu(pfad, STAGING_SOFORT_PFADE))) return { bauen: true, bauart: "pfade" };
  const anzahl = merges.filter(zaehltAlsMerge).length;
  if (anzahl >= STAGING_BAU_SCHWELLE) return { bauen: true, bauart: "schwelle" };
  return { bauen: false, anzahl };
}

async function gebauterInSeite(github, laeufe) {
  for (const lauf of laeufe) {
    if (Number.isInteger(lauf?.id) && COMMIT_MUSTER.test(lauf.head_sha ?? "") && (await jobGelaufen(github, lauf.id))) {
      return lauf.head_sha;
    }
  }
  return null;
}

async function letzterGebauterCommit(github) {
  for (let seite = 1; seite <= LAEUFE_SEITEN_HOECHSTENS; seite++) {
    const filter = new URLSearchParams({ branch: "master", status: "completed", per_page: String(LAEUFE_JE_SEITE), page: String(seite) });
    const { status, daten } = await github.lesen(STAGING_LAEUFE + "?" + filter.toString());
    if (status !== HTTP_OK || !Array.isArray(daten?.workflow_runs)) return null;
    const gefunden = await gebauterInSeite(github, daten.workflow_runs);
    if (gefunden !== null || daten.workflow_runs.length < LAEUFE_JE_SEITE) return gefunden;
  }
  return null;
}

async function mergePfade(github, commit) {
  const { status, daten } = await github.lesen("/commits/" + commit);
  const dateien = daten?.files;
  if (status !== HTTP_OK || !Array.isArray(dateien) || dateien.length >= DATEIEN_HOECHSTENS) return null;
  return dateien.map((datei) => String(datei?.filename));
}

async function vergleichCommits(github, basis, kopf) {
  const { status, daten } = await github.lesen("/compare/" + basis + "..." + kopf);
  const commits = daten?.commits;
  const vollstaendig = Array.isArray(commits) && daten.total_commits === commits.length;
  if (status !== HTTP_OK || !vollstaendig || commits.length > VERGLEICH_HOECHSTENS) return null;
  return commits.map((eintrag) => eintrag?.sha);
}

async function mergesSeit(github, kopf) {
  const basis = await letzterGebauterCommit(github);
  const commits = basis === null ? null : await vergleichCommits(github, basis, kopf);
  if (commits === null || !commits.every((kennung) => COMMIT_MUSTER.test(kennung ?? ""))) return null;
  const merges = [];
  for (const kennung of commits) {
    const pfade = await mergePfade(github, kennung);
    if (pfade === null) return null;
    merges.push(pfade);
  }
  return merges;
}

export async function stagingEntscheiden({ einstellungen, commit, ausgabe }) {
  const merges = einstellungen.ereignisName === PUSH ? await mergesSeit(githubZugang(einstellungen), commit) : [];
  const urteil = stagingBauen({ ereignis: einstellungen.ereignisName, merges });
  if (urteil.bauen) ausgabe.melde("staging_bauen", { bauart: urteil.bauart });
  else ausgabe.melde("staging_uebersprungen", { anzahl: urteil.anzahl, schwelle: STAGING_BAU_SCHWELLE });
  if (einstellungen.ausgabeDatei !== null) ausgabenSchreiben(einstellungen.ausgabeDatei, { bauen: urteil.bauen });
  return true;
}

async function stagingDienste(einstellungen) {
  const konto = renderKonto(einstellungen);
  const dienste = [];
  for (const name of STAGING_DIENSTE) {
    const serviceId = await konto.dienstId(name);
    if (serviceId === null) throw new Abbruch("staging_dienst");
    dienste.push({ name, render: renderZugang({ ...einstellungen, serviceId }) });
  }
  return dienste;
}

function stagingPflichtnamen() {
  let liste;
  try {
    liste = JSON.parse(readFileSync(PFLICHT_LISTE, "utf8"));
  } catch {
    throw new Abbruch("staging_pflichtwerte");
  }
  const gueltig = (eintrag) =>
    NAME_MUSTER.test(eintrag?.name ?? "") && Array.isArray(eintrag?.pflicht) && typeof eintrag?.zweck === "string";
  if (!Array.isArray(liste) || !liste.every(gueltig)) throw new Abbruch("staging_pflichtwerte");
  return liste.filter((eintrag) => eintrag.pflicht.includes(STAGING_UMGEBUNG)).map((eintrag) => eintrag.name);
}

async function stagingPflichtwerteGeprueft(dienste, ausgabe) {
  const pflicht = stagingPflichtnamen();
  const staging = dienste.find((dienst) => dienst.name === "hermes-staging");
  if (staging === undefined) throw new Abbruch("staging_dienst");
  const { status, namen } = await staging.render.einstellungen();
  if (status !== HTTP_OK) throw new Abbruch("staging_pflichtwerte", status);
  const fehlend = pflicht.filter((name) => !namen.has(name));
  for (const name of fehlend) ausgabe.melde("staging_pflicht_fehlt", { pflichtname: name });
  if (fehlend.length > 0) throw new Abbruch("staging_pflichtwerte");
}

export async function stagingBauenAusloesen({ einstellungen, commit, ausgabe }) {
  const dienste = await stagingDienste(einstellungen);
  await stagingPflichtwerteGeprueft(dienste, ausgabe);
  for (const { name, render } of dienste) {
    const { status } = await render.ausloesen(commit);
    if (status !== HTTP_ANGELEGT && status !== HTTP_ANGENOMMEN) throw new Abbruch("staging_bauen", status);
    ausgabe.melde("staging_dienst_gebaut", { dienst: name, commit, http: status });
  }
  return true;
}

async function autodeployAngleichen({ name, render }, zustand, ausgabe) {
  const stand = await render.dienst();
  if (stand.status !== HTTP_OK) throw new Abbruch("staging_autodeploy", stand.status);
  if (stand.daten?.autoDeployTrigger !== zustand) {
    const { status } = await render.dienstAendern({ autoDeployTrigger: zustand });
    if (status !== HTTP_OK) throw new Abbruch("staging_autodeploy", status);
  }
  ausgabe.melde("staging_autodeploy", { dienst: name, zustand });
}

export async function stagingAutodeploy({ einstellungen, zustand, ausgabe }) {
  for (const dienst of await stagingDienste(einstellungen)) await autodeployAngleichen(dienst, zustand, ausgabe);
  return true;
}

function deployMelden(ausgabe, dienst, deploy) {
  const status = statusWort(deploy.status);
  const zeit = ZEITPUNKT.test(deploy.createdAt ?? "") ? deploy.createdAt : "unbekannt";
  const commit = deploy.commit?.id;
  if (COMMIT_MUSTER.test(commit ?? "")) ausgabe.melde("staging_deploy", { dienst, status, commit, zeit });
  else ausgabe.melde("staging_deploy_ohne_commit", { dienst, status, zeit });
}

async function stagingDeploysMelden({ einstellungen, ausgabe }) {
  for (const { name, render } of await stagingDienste(einstellungen)) {
    const { status, daten } = await render.liste();
    if (status !== HTTP_OK) throw new Abbruch("deploy_liste", status);
    const deploys = (Array.isArray(daten) ? daten : []).map((eintrag) => eintrag?.deploy).filter(Boolean);
    if (deploys.length === 0) ausgabe.melde("staging_deploy_keiner", { dienst: name });
    for (const deploy of deploys.slice(0, DEPLOYS_ANZEIGEN)) deployMelden(ausgabe, name, deploy);
  }
}
