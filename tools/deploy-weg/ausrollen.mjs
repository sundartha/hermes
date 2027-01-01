import { basename } from "node:path";

import { ohneSqlKommentare } from "../pruefen.mjs";
import { Abbruch, ausgabenSchreiben, COMMIT_MUSTER } from "./ausgabe.mjs";
import { aufweckenMelden, AUSGANG, dienstAusrollen, dienstFrei, produktionAbwarten } from "./deploy.mjs";
import { dateiAusCommit, gitLesen } from "./git.mjs";
import { LAEUFE_HOECHSTENS, neuesterGruenerCommit, notfallErlaubt, stagingLaeufe, stagingUrteil } from "./herkunft.mjs";
import { laufAdresse, vorfallSenden } from "./hoertest.mjs";
import { githubZugang, hermesZugang, renderDienste } from "./netz.mjs";
import { AUFWACHEN_TAKTE, DEPLOY_TAKTE, ECHTE_UHR } from "./takt.mjs";
import { produktionPruefen } from "./zurueckrollen.mjs";

const HTTP_OK = 200;
const BEAUFTRAGT = "beauftragt";
const { live: LIVE, gescheitert: GESCHEITERT } = AUSGANG;
const IN_ORDNUNG = "in_ordnung";
const ABWEICHUNGEN = "abweichungen";
const LEERER_STAND = Object.freeze({ commit: "", server: "", website: "", pruefung: "", abweichungen: "[]" });
const DIENSTE = Object.freeze(["Hermes", "hermes-web"]);
const MIGRATIONEN = ":(top)src/db/migrations";
const AUF_MASTER = new Set(["ahead", "identical"]);
const VERGLEICHBAR = new Set(["ahead", "identical", "behind", "diverged"]);
const DROP_MIT_VERLUST =
  /\bDROP\b(?!\s+(?:(?:TRIGGER|FUNCTION|INDEX|POLICY|CONSTRAINT)\s+[\w"]|NOT\s+NULL\b|DEFAULT\b))/i;
const UMBENENNEN = /\bRENAME\b(?!\s+CONSTRAINT\s+[\w"])/i;
const VERSCHIEBEN = /\bSET\s+SCHEMA\b/i;

export function loeschtTabelleOderSpalte(sql) {
  const anweisungen = ohneSqlKommentare(sql);
  return [DROP_MIT_VERLUST, UMBENENNEN, VERSCHIEBEN].some((muster) => muster.test(anweisungen));
}

async function vergleichen(github, { schritt, basis, kopf }) {
  const { status, daten } = await github.lesen("/compare/" + basis + "..." + kopf);
  if (status !== HTTP_OK) throw new Abbruch(schritt, status);
  const vorgaenger = daten?.merge_base_commit?.sha;
  if (!VERGLEICHBAR.has(daten?.status) || !COMMIT_MUSTER.test(vorgaenger ?? "")) throw new Abbruch(schritt);
  return { stand: daten.status, vorgaenger };
}

async function aufMaster({ github, ausgabe }, commit) {
  const { stand } = await vergleichen(github, { schritt: "master", basis: commit, kopf: "master" });
  if (AUF_MASTER.has(stand)) return true;
  ausgabe.melde("rot_nicht_auf_master", { commit });
  return false;
}

async function stagingGruen({ github, ausgabe }, commit) {
  const urteil = stagingUrteil(await stagingLaeufe(github, commit));
  if (urteil === "gruen") return true;
  ausgabe.melde(urteil === "rot" ? "rot_staging_lauf" : "rot_staging_ohne_beweis", { commit });
  return false;
}

async function liveCommit({ hermes, ausgabe, uhr }) {
  const rahmen = { schritt: "healthz", takte: AUFWACHEN_TAKTE, grenzeMs: AUFWACHEN_TAKTE.schutzgrenzeMs };
  if ((await aufweckenMelden({ hermes, ausgabe, uhr }, rahmen)) === null) return null;
  const live = await hermes.commit();
  if (!COMMIT_MUSTER.test(live ?? "")) throw new Abbruch("healthz");
  ausgabe.melde("produktion", { commit: live });
  return live;
}

async function loeschendeMigrationen(repoDir, { vorgaenger, commit }) {
  const auswahl = ["diff", "-z", "--name-only", "--no-renames", "--diff-filter=AM", vorgaenger, commit, "--", MIGRATIONEN];
  const liste = await gitLesen(repoDir, auswahl);
  if (liste === null) return null;
  const loeschend = [];
  for (const pfad of liste.split("\0").filter(Boolean)) {
    const sql = await dateiAusCommit(repoDir, commit, pfad);
    if (sql === null || loeschtTabelleOderSpalte(sql)) loeschend.push(basename(pfad));
  }
  return loeschend;
}

async function migrationenErlaubt({ einstellungen, ausgabe, loeschenBestaetigt }, { vorgaenger, commit }) {
  const loeschend = await loeschendeMigrationen(einstellungen.repoDir, { vorgaenger, commit });
  if (loeschend === null) {
    ausgabe.melde("rot_migrationen_unlesbar", { commit });
    return false;
  }
  for (const migration of loeschend) ausgabe.melde("migration_loescht", { migration });
  if (loeschend.length === 0) return true;
  ausgabe.melde(loeschenBestaetigt ? "loeschung_bestaetigt" : "rot_loeschung_unbestaetigt", { commit });
  return loeschenBestaetigt;
}

async function nachfolgerErlaubt(kontext, commit) {
  const { github, ausgabe } = kontext;
  const live = await liveCommit(kontext);
  if (live === null) return false;
  const { stand, vorgaenger } = await vergleichen(github, { schritt: "vergleich", basis: live, kopf: commit });
  if (stand === "behind") {
    ausgabe.melde("rot_aelter_als_produktion", { commit });
    return false;
  }
  if (stand === "diverged") ausgabe.melde("produktion_nicht_auf_master", { commit: live });
  return migrationenErlaubt(kontext, { vorgaenger, commit });
}

async function freieDienste(kontext) {
  const dienste = [];
  for (const dienst of await renderDienste(kontext.einstellungen, { namen: DIENSTE, schritt: "produktion_dienst" })) {
    const frei = await dienstFrei(kontext, dienst);
    if (frei === null) return null;
    dienste.push(frei);
  }
  return dienste;
}

async function serverAusrollen(kontext, server, commit) {
  kontext.festhalten({ server: BEAUFTRAGT });
  const ausgang = await dienstAusrollen(kontext, server, commit);
  if (ausgang === GESCHEITERT) kontext.festhalten({ server: GESCHEITERT });
  const live = ausgang === LIVE && (await produktionAbwarten(kontext, commit));
  if (live) kontext.festhalten({ server: LIVE });
  return live;
}

async function websiteAusrollen(kontext, website, commit) {
  const frei = await dienstFrei(kontext, website);
  if (frei === null) return false;
  kontext.festhalten({ website: BEAUFTRAGT });
  const live = (await dienstAusrollen(kontext, frei, commit)) === LIVE;
  if (live) kontext.festhalten({ website: LIVE });
  return live;
}

async function pruefen(kontext, commit) {
  const { inOrdnung, abgeschlossen, abweichungen } = await produktionPruefen(kontext, commit);
  if (abgeschlossen) kontext.festhalten({ pruefung: inOrdnung ? IN_ORDNUNG : ABWEICHUNGEN });
  kontext.festhalten({ abweichungen: JSON.stringify(abweichungen) });
  return inOrdnung;
}

async function diensteAusrollen(kontext, [server, website], commit) {
  if (!(await serverAusrollen(kontext, server, commit))) return false;
  const websiteLive = await websiteAusrollen(kontext, website, commit);
  const inOrdnung = await pruefen(kontext, commit);
  return websiteLive && inOrdnung;
}

function dienstText({ server, website }) {
  if (server === "") return "Nicht ausgerollt, in der Produktion hat sich nichts geändert.";
  if (server === GESCHEITERT) return "Nicht ausgerollt: Der Server ist nicht als live bestätigt, die Website blieb unberührt.";
  if (server !== LIVE) {
    return "Unklar, ob ausgerollt: Der Server kann noch live gehen oder schon live sein, bitte bei Render nachsehen. Die Website blieb unberührt.";
  }
  if (website !== LIVE) return "Nur der Server ist ausgerollt, die Website ist nicht als live bestätigt.";
  return "Ausgerollt.";
}

function pruefungText({ server, pruefung, abweichungen = [] }) {
  if (server !== LIVE) return "";
  if (pruefung === IN_ORDNUNG) return " Prüfung in Ordnung.";
  if (pruefung !== ABWEICHUNGEN && abweichungen.length === 0) return " Prüfung nicht abgeschlossen.";
  const anfang = pruefung === ABWEICHUNGEN ? " Die Prüfung fand Abweichungen:" : " Prüfung nicht abgeschlossen, bisher mit Abweichungen:";
  return [anfang, ...abweichungen.map((zeile) => "- " + zeile)].join("\n");
}

export function ergebnisText({ commit, laufUrl, ...stand }) {
  return [dienstText(stand) + pruefungText(stand), "Commit: " + (commit || "keiner gewählt"), "Lauf: " + laufUrl].join("\n");
}

export async function ausrollenMelden({ einstellungen, ausgabe }) {
  if (einstellungen.slackUrl === null) {
    ausgabe.melde("slack_uebersprungen");
    return false;
  }
  const stand = { ...LEERER_STAND, ...JSON.parse(einstellungen.ausrollenStand) };
  const abweichungen = JSON.parse(stand.abweichungen);
  const text = ergebnisText({ ...stand, abweichungen, laufUrl: laufAdresse(einstellungen) });
  const adresse = einstellungen.slackUrl;
  return vorfallSenden({ adresse, koerper: { text }, vorsilbe: "slack", gesendet: "slack_ergebnis_gesendet", ausgabe });
}

async function commitWaehlen({ github, ausgabe, festhalten }) {
  const commit = await neuesterGruenerCommit(github);
  if (commit === null) {
    ausgabe.melde("rot_kein_gruener_lauf", { anzahl: LAEUFE_HOECHSTENS });
    return null;
  }
  festhalten({ commit });
  ausgabe.melde("commit_gewaehlt", { commit });
  return commit;
}

async function commitBestimmen(kontext, eingabe) {
  if (eingabe === "") return commitWaehlen(kontext);
  if (COMMIT_MUSTER.test(eingabe)) {
    kontext.festhalten({ commit: eingabe });
    return eingabe;
  }
  kontext.ausgabe.melde("rot_commit_ungueltig");
  return null;
}

function wahlErlaubt({ ausgabe, selbstGewaehlt }, dienste, commit) {
  if (!selbstGewaehlt || !dienste.some(({ zurueckgerollt }) => zurueckgerollt)) return true;
  ausgabe.melde("rot_zurueckgerollt", { commit });
  return false;
}

export async function ausrollen({ einstellungen, commit: eingabe, ausgabe, uhr = ECHTE_UHR }) {
  const festhalten = (werte) => {
    if (einstellungen.ausgabeDatei !== null) ausgabenSchreiben(einstellungen.ausgabeDatei, werte);
  };
  if (!notfallErlaubt(einstellungen, ausgabe)) return false;
  const selbstGewaehlt = eingabe === "";
  const kontext = {
    festhalten,
    selbstGewaehlt,
    github: githubZugang(einstellungen),
    hermes: hermesZugang(einstellungen.produktionUrl),
    einstellungen,
    ausgabe,
    uhr,
    takte: DEPLOY_TAKTE,
    loeschenBestaetigt: einstellungen.loeschenBestaetigt && !selbstGewaehlt,
  };
  const commit = await commitBestimmen(kontext, eingabe);
  if (commit === null || !(await aufMaster(kontext, commit)) || !(await stagingGruen(kontext, commit))) return false;
  const dienste = await freieDienste(kontext);
  if (dienste === null || !wahlErlaubt(kontext, dienste, commit)) return false;
  if (!(await nachfolgerErlaubt(kontext, commit))) return false;
  ausgabe.melde("darf_ausrollen", { commit });
  return diensteAusrollen(kontext, dienste, commit);
}
