import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { alleSeiten, apiSenden, AUTOMATION_LOGIN } from "./github.mjs";

const DEPENDABOT = new URL("../.github/dependabot.yml", import.meta.url);
const ISSUE_TITEL = "Abgelaufene Sperren in .github/dependabot.yml";
const SPERR_EINTRAG = /dependency-name/;
const KOMMENTAR = /^\s*#/;
const GRUND = /^\s*# Grund: \S/;
const ABLAUF = /^\s*# Ablauf: (\d{4}-\d{2}-\d{2})\s*$/;
const ISO_TAG_LAENGE = 10;

function isoTag(zeit) {
  return zeit.toISOString().slice(0, ISO_TAG_LAENGE);
}

function kommentareUeber(zeilen, index) {
  const kommentare = [];
  for (let i = index - 1; i >= 0 && KOMMENTAR.test(zeilen[i]); i -= 1) kommentare.push(zeilen[i]);
  return kommentare;
}

function istEchterTag(tag) {
  const zeit = new Date(`${tag}T00:00:00Z`);
  return !Number.isNaN(zeit.getTime()) && isoTag(zeit) === tag;
}

function ablaufTag(kommentare) {
  const tag = kommentare.map((zeile) => ABLAUF.exec(zeile)?.[1]).find(Boolean);
  return tag !== undefined && istEchterTag(tag) ? tag : undefined;
}

function sperren(text, heute) {
  const zeilen = text.split("\n");
  return zeilen.flatMap((zeile, index) => {
    if (!SPERR_EINTRAG.test(zeile) || KOMMENTAR.test(zeile)) return [];
    const kommentare = kommentareUeber(zeilen, index);
    const ablauf = ablaufTag(kommentare);
    return [{
      eintrag: zeile.trim(),
      hatGrund: kommentare.some((kommentar) => GRUND.test(kommentar)),
      ablauf,
      abgelaufen: ablauf !== undefined && ablauf < heute,
    }];
  });
}

export function sperrBefunde(text, heute) {
  return sperren(text, heute).flatMap(({ eintrag, hatGrund, ablauf, abgelaufen }) => [
    ...(hatGrund ? [] : [`${eintrag}: Grund fehlt`]),
    ...(ablauf === undefined ? [`${eintrag}: Ablaufdatum fehlt oder ist ungültig`] : []),
    ...(abgelaufen ? [`${eintrag}: Ablaufdatum ${ablauf} ist vorbei`] : []),
  ]);
}

function issueText(abgelaufene) {
  return [
    "Diese Sperren in `.github/dependabot.yml` sind abgelaufen:",
    "",
    ...abgelaufene.map(({ eintrag, ablauf }) => `- \`${eintrag}\`: abgelaufen am ${ablauf}`),
    "",
    "Bitte für jeden Eintrag entscheiden:",
    "",
    "- Die Sperre wird nicht mehr gebraucht: Eintrag samt Kommentar entfernen.",
    "- Die Sperre wird weiter gebraucht: Datum hinter `Ablauf:` verlängern und hinter `Grund:` schreiben, warum.",
    "",
    "Danach dieses Issue schließen. Ist dann noch eine Sperre abgelaufen, legt der tägliche Lauf ein neues an.",
  ].join("\n");
}

export async function sperrenMelden(github, { text, heute }) {
  const abgelaufene = sperren(text, heute).filter(({ abgelaufen }) => abgelaufen);
  if (abgelaufene.length === 0) return;
  const offene = await github.alleSeiten(`/issues?state=open&creator=${encodeURIComponent(AUTOMATION_LOGIN)}`);
  if (offene.some(({ title }) => title === ISSUE_TITEL)) return;
  await github.senden("/issues", "POST", { title: ISSUE_TITEL, body: issueText(abgelaufene) });
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await sperrenMelden({ alleSeiten, senden: apiSenden }, { text: readFileSync(DEPENDABOT, "utf8"), heute: isoTag(new Date()) });
}
