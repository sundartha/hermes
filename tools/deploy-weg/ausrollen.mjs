import { basename } from "node:path";

import { ohneSqlKommentare } from "../pruefen.mjs";
import { Abbruch, COMMIT_MUSTER } from "./ausgabe.mjs";
import { aufweckenMelden, dienstAusrollen, dienstFrei, produktionAbwarten } from "./deploy.mjs";
import { dateiAusCommit, gitLesen } from "./git.mjs";
import { notfallErlaubt, stagingLaeufe, stagingUrteil } from "./herkunft.mjs";
import { githubZugang, hermesZugang, renderDienste } from "./netz.mjs";
import { AUFWACHEN_TAKTE, DEPLOY_TAKTE, ECHTE_UHR } from "./takt.mjs";
import { produktionPruefen } from "./zurueckrollen.mjs";

const HTTP_OK = 200;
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

async function migrationenErlaubt({ einstellungen, ausgabe }, { vorgaenger, commit }) {
  const loeschend = await loeschendeMigrationen(einstellungen.repoDir, { vorgaenger, commit });
  if (loeschend === null) {
    ausgabe.melde("rot_migrationen_unlesbar", { commit });
    return false;
  }
  for (const migration of loeschend) ausgabe.melde("migration_loescht", { migration });
  if (loeschend.length === 0) return true;
  ausgabe.melde(einstellungen.loeschenBestaetigt ? "loeschung_bestaetigt" : "rot_loeschung_unbestaetigt", { commit });
  return einstellungen.loeschenBestaetigt;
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

async function diensteAusrollen(kontext, [server, website], commit) {
  const serverLive = (await dienstAusrollen(kontext, server, commit)) && (await produktionAbwarten(kontext, commit));
  if (!serverLive) return false;
  const websiteLive = await dienstAusrollen(kontext, website, commit);
  const inOrdnung = await produktionPruefen(kontext, commit);
  return websiteLive && inOrdnung;
}

export async function ausrollen({ einstellungen, commit, ausgabe, uhr = ECHTE_UHR }) {
  if (!notfallErlaubt(einstellungen, ausgabe)) return false;
  const kontext = {
    github: githubZugang(einstellungen),
    hermes: hermesZugang(einstellungen.produktionUrl),
    einstellungen,
    ausgabe,
    uhr,
    takte: DEPLOY_TAKTE,
  };
  if (!(await aufMaster(kontext, commit)) || !(await stagingGruen(kontext, commit))) return false;
  const dienste = await freieDienste(kontext);
  if (dienste === null || !(await nachfolgerErlaubt(kontext, commit))) return false;
  ausgabe.melde("darf_ausrollen", { commit });
  return diensteAusrollen(kontext, dienste, commit);
}
