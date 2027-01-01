import { leseEndwert, leseZuwachsJe } from "../../scripts/last/metrik.mjs";
import { laufAdresse, slackSenden } from "./hoertest.mjs";
import { abwarten, ECHTE_UHR, MINUTE_MS, NACHSCHAU_TAKTE } from "./takt.mjs";

const MS_JE_S = 1000;
const S_JE_TAG = 86_400;
const SENDET_NOCH_FENSTER_S = 180;
const ANTWORTEN = "hermes_http_server_duration_milliseconds_count";
const SERVERFEHLER = "5xx";
const ANTWORTET_GEWOLLT_MIT_503 = "/api/minutenverbrauch";
const GEPRUEFT = "geprueft";
const NICHT_LESBAR = "nicht_lesbar";
const SENDET_NICHT_MEHR = "sendet_nicht_mehr";

export function schnitt(seitMs) {
  return Math.ceil(seitMs / MINUTE_MS) * MINUTE_MS;
}

function mitServerfehlern(antworten) {
  return antworten.filter(({ statusklasse, anzahl }) => statusklasse === SERVERFEHLER && anzahl > 0);
}

export function neueFehler({ davor, danach }) {
  const ausgenommen = new Set([ANTWORTET_GEWOLLT_MIT_503, ...mitServerfehlern(davor).map(({ route }) => route)]);
  return mitServerfehlern(danach)
    .filter(({ route }) => !ausgenommen.has(route))
    .map(({ route, anzahl }) => ({ route, anzahl }));
}

function aussage(ausgang, betroffen) {
  if (ausgang === NICHT_LESBAR) return "Nicht geprüft: Die Messwerte der Produktion sind nicht lesbar.";
  if (ausgang === SENDET_NICHT_MEHR) return "Nicht die ganze Stunde geprüft: Diese Version sendet keine Messwerte mehr.";
  if (betroffen.length > 0) return "Eine Stunde nach dem Ausrollen: neue Serverfehler.";
  return "Eine Stunde nach dem Ausrollen: in Ordnung, keine neuen Serverfehler.";
}

function meldungstext(ersteZeile, { betroffen, commit, laufUrl, vorlageUrl }) {
  return [
    ersteZeile,
    ...betroffen.map(({ route, anzahl }) => `- ${route}: ${anzahl}`),
    `Commit: ${commit}`,
    `Lauf: ${laufUrl}`,
    ...(betroffen.length > 0 ? [`Vorfall melden: ${vorlageUrl}`] : []),
  ].join("\n");
}

export function abschlussText({ ausgang, ...angaben }) {
  return meldungstext(aussage(ausgang, angaben.betroffen), angaben);
}

async function antwortenJeRoute(zugang, { vonMs, bisMs }) {
  const zeitraum = { zeitpunktS: bisMs / MS_JE_S, fensterS: (bisMs - vonMs) / MS_JE_S };
  const reihen = await leseZuwachsJe(zugang, { ...zeitraum, name: ANTWORTEN, nach: ["route", "status_class"] });
  return reihen.map(({ labels, wert }) => ({ route: labels.route, statusklasse: labels.status_class, anzahl: wert }));
}

function sofortText(angaben) {
  return meldungstext("Neue Serverfehler nach dem Ausrollen.", angaben);
}

function messungAnlegen({ metrikUrl, metrikToken, serviceId }, { commit, vorher, seit }) {
  const zugangFuer = (version) => ({
    abfrage: fetch,
    adresse: metrikUrl,
    token: metrikToken,
    quelle: { name: "die Produktion", dienst: serviceId, version },
  });
  const trennungMs = schnitt(Date.parse(seit));
  let davor;
  let betroffen = [];
  return {
    betroffen: () => betroffen,
    lesen: async (bisMs) => {
      davor ??= await antwortenJeRoute(zugangFuer(vorher), { vonMs: trennungMs - S_JE_TAG * MS_JE_S, bisMs: trennungMs });
      const danach = await antwortenJeRoute(zugangFuer(commit), { vonMs: trennungMs, bisMs });
      betroffen = neueFehler({ davor, danach });
    },
    sendetNoch: async (zeitpunktMs) => {
      const letzterWert = await leseEndwert({ ...zugangFuer(commit), zeitpunktS: zeitpunktMs / MS_JE_S }, ANTWORTEN, SENDET_NOCH_FENSTER_S);
      return letzterWert !== undefined;
    },
  };
}

async function sofortMelden({ messung, melden, uhr, endeMs }) {
  const gemeldet = new Set();
  await abwarten({ uhr, taktMs: NACHSCHAU_TAKTE.lesen.taktMs, schutzgrenzeMs: endeMs - uhr.jetzt() }, async () => {
    const volleMinuteMs = Math.floor(uhr.jetzt() / MINUTE_MS) * MINUTE_MS;
    await messung.lesen(Math.min(volleMinuteMs, endeMs)).catch(() => undefined);
    const betroffen = messung.betroffen().filter(({ route }) => !gemeldet.has(route));
    if (betroffen.length === 0) return;
    for (const { route } of betroffen) gemeldet.add(route);
    await melden(sofortText, { betroffen });
  });
}

async function ausgangLesen({ messung, endeMs }) {
  await messung.lesen(endeMs);
  return (await messung.sendetNoch(endeMs)) ? GEPRUEFT : SENDET_NICHT_MEHR;
}

export async function nachschau({ einstellungen, ausgabe, uhr = ECHTE_UHR }) {
  const stand = JSON.parse(einstellungen.ausrollenStand);
  const { serverUrl, repository } = einstellungen;
  const lauf = { commit: stand.commit, laufUrl: laufAdresse(einstellungen), vorlageUrl: `${serverUrl}/${repository}/issues/new?template=vorfall.yml` };
  const melden = (textAus, angaben) => slackSenden({ einstellungen, text: textAus({ ...angaben, ...lauf }), gesendet: "slack_nachschau_gesendet", ausgabe });
  const messung = messungAnlegen(einstellungen, stand);
  const endeMs = schnitt(uhr.jetzt() + NACHSCHAU_TAKTE.dauerMs);
  await sofortMelden({ messung, melden, uhr, endeMs });
  await uhr.warten(endeMs + NACHSCHAU_TAKTE.sendeverzugMs - uhr.jetzt());
  const { wert: ausgang = NICHT_LESBAR } = await abwarten({ uhr, ...NACHSCHAU_TAKTE.lesen }, () => ausgangLesen({ messung, endeMs }).catch(() => undefined));
  return melden(abschlussText, { ausgang, betroffen: messung.betroffen() });
}
