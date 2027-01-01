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

export function abschlussText({ ausgang, betroffen, commit, laufUrl, vorlageUrl }) {
  return [
    aussage(ausgang, betroffen),
    ...betroffen.map(({ route, anzahl }) => `- ${route}: ${anzahl}`),
    `Commit: ${commit}`,
    `Lauf: ${laufUrl}`,
    ...(betroffen.length > 0 ? [`Vorfall melden: ${vorlageUrl}`] : []),
  ].join("\n");
}

async function antwortenJeRoute(zugang, { vonMs, bisMs }) {
  const zeitraum = { zeitpunktS: bisMs / MS_JE_S, fensterS: (bisMs - vonMs) / MS_JE_S };
  const reihen = await leseZuwachsJe(zugang, { ...zeitraum, name: ANTWORTEN, nach: ["route", "status_class"] });
  return reihen.map(({ labels, wert }) => ({ route: labels.route, statusklasse: labels.status_class, anzahl: wert }));
}

async function messwerteLesen({ metrikUrl, metrikToken, serviceId }, { commit, vorher, seit }, endeMs) {
  const zugangFuer = (version) => ({
    abfrage: fetch,
    adresse: metrikUrl,
    token: metrikToken,
    quelle: { name: "die Produktion", dienst: serviceId, version },
  });
  const trennungMs = schnitt(Date.parse(seit));
  const [davor, danach, letzterWert] = await Promise.all([
    antwortenJeRoute(zugangFuer(vorher), { vonMs: trennungMs - S_JE_TAG * MS_JE_S, bisMs: trennungMs }),
    antwortenJeRoute(zugangFuer(commit), { vonMs: trennungMs, bisMs: endeMs }),
    leseEndwert({ ...zugangFuer(commit), zeitpunktS: endeMs / MS_JE_S }, ANTWORTEN, SENDET_NOCH_FENSTER_S),
  ]);
  return { ausgang: letzterWert === undefined ? SENDET_NICHT_MEHR : GEPRUEFT, betroffen: neueFehler({ davor, danach }) };
}

export async function nachschau({ einstellungen, ausgabe, uhr = ECHTE_UHR }) {
  const stand = JSON.parse(einstellungen.ausrollenStand);
  const endeMs = schnitt(uhr.jetzt() + NACHSCHAU_TAKTE.dauerMs);
  await uhr.warten(endeMs + NACHSCHAU_TAKTE.sendeverzugMs - uhr.jetzt());
  const { wert: gemessen = { ausgang: NICHT_LESBAR, betroffen: [] } } = await abwarten({ uhr, ...NACHSCHAU_TAKTE.lesen }, () =>
    messwerteLesen(einstellungen, stand, endeMs).catch(() => undefined),
  );
  const { serverUrl, repository } = einstellungen;
  const vorlageUrl = `${serverUrl}/${repository}/issues/new?template=vorfall.yml`;
  const text = abschlussText({ ...gemessen, commit: stand.commit, laufUrl: laufAdresse(einstellungen), vorlageUrl });
  return slackSenden({ einstellungen, text, gesendet: "slack_nachschau_gesendet", ausgabe });
}
