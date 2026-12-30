import { legeDatenbankAn, lokaleDatenbank } from "../datenbank.mjs";
import {
  legeDatenVerzeichnisAn,
  messeHealthz,
  mitKind,
  raeumeDatenVerzeichnisAuf,
  saeFaelligeNummernpruefung,
  starteKind,
  stoppeKind,
  warteBereit,
} from "../hermes-kind.mjs";
import { istElevenLabsAufruf, starteAnbieterWeiche, starteMessweiche } from "../weiche.mjs";

const HTTP_OK = 200;
const warte = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rot(schwelle, grund, beleg = {}) {
  return { ergebnis: "rot", schwelle: schwelle.healthzMs, gemessen: null, grund, ...beleg };
}

async function warteAufAnbieterAufruf(weiche, SCHWELLE) {
  const frist = Date.now() + SCHWELLE.anbieterAufrufFristMs;
  while (Date.now() < frist && weiche.gesehen.length === 0) await warte(SCHWELLE.messTaktMs);
  return weiche.gesehen.length > 0;
}

export async function messeWaehrendDerStoerung(url, SCHWELLE, optionen = {}) {
  const { messe = messeHealthz, pause = warte } = optionen;
  const messungen = [];
  for (let i = 0; i < SCHWELLE.messungen; i += 1) {
    let messung = await messe(url);
    if (messung.status === HTTP_OK && messung.ms > SCHWELLE.healthzMs) messung = await messe(url);
    messungen.push(messung);
    if (messung.status !== HTTP_OK || messung.ms > SCHWELLE.healthzMs) break;
    await pause(SCHWELLE.messTaktMs);
  }
  return messungen;
}

export function urteile(messungen, SCHWELLE, beleg = {}) {
  const gemessen = Math.max(...messungen.map((messung) => messung.ms));
  if (messungen.some((messung) => messung.status === null))
    return rot(SCHWELLE, "Keine Antwort von /healthz", beleg);
  if (messungen.some((messung) => messung.status !== HTTP_OK))
    return rot(SCHWELLE, "/healthz war nicht 200", beleg);
  if (gemessen > SCHWELLE.healthzMs)
    return { ...rot(SCHWELLE, "/healthz zu langsam", beleg), gemessen };
  return {
    ergebnis: "gruen",
    schwelle: SCHWELLE.healthzMs,
    gemessen,
    grund: "/healthz blieb waehrend der Anbieter-Stoerung 200",
    ...beleg,
  };
}

async function startePhaseEins({ weiche, datenVerzeichnis, datenbankUrl }) {
  const kind = await starteKind({ weicheUrl: weiche.url, datenVerzeichnis, datenbankUrl });
  const bereit = await warteBereit(kind);
  await stoppeKind(kind);
  return { kind, bereit };
}

export async function anbieterStoerung(kontext, SCHWELLE) {
  if (!kontext.postgresUrl) return rot(SCHWELLE, "HERMES_TEST_POSTGRES_URL fehlt");
  const url = lokaleDatenbank(kontext.postgresUrl);
  if (!url) return rot(SCHWELLE, "Postgres ist nicht lokal (nur 127.0.0.1 oder localhost)");
  const datenbank = await legeDatenbankAn(url);
  kontext.aufraeumer.push(() => datenbank.loesche());
  const datenbankUrl = datenbank.adresseUeber(datenbank.port);
  const weiche = await starteAnbieterWeiche({ verzugMs: SCHWELLE.antwortVerzugMs, zaehlt: istElevenLabsAufruf });
  kontext.aufraeumer.push(() => weiche.beende());
  const datenVerzeichnis = legeDatenVerzeichnisAn();
  kontext.aufraeumer.push(() => raeumeDatenVerzeichnisAuf(datenVerzeichnis));
  const phaseEins = await startePhaseEins({ weiche, datenVerzeichnis, datenbankUrl });
  if (!phaseEins.bereit) return mitKind(phaseEins.kind, rot(SCHWELLE, "Hermes wurde nicht bereit"));
  if (!kontext.ohneSaat) await saeFaelligeNummernpruefung(datenbankUrl);
  const kind = await starteKind({ weicheUrl: weiche.url, datenVerzeichnis, datenbankUrl });
  kontext.aufraeumer.push(() => stoppeKind(kind));
  if (!(await warteBereit(kind))) return mitKind(kind, rot(SCHWELLE, "Hermes wurde nicht bereit"));
  const messweiche = await starteMessweiche({
    zielPort: kind.port,
    verzugMs: kontext.messVerzugMs,
  });
  kontext.aufraeumer.push(() => messweiche.beende());
  if (!(await warteAufAnbieterAufruf(weiche, SCHWELLE)))
    return rot(SCHWELLE, "Die Weiche sah keinen Anbieter-Aufruf");
  const messungen = await messeWaehrendDerStoerung(messweiche.url, SCHWELLE);
  const beleg = {
    beleg: {
      anbieterAufrufe: weiche.gesehen.length,
      antwortVerzugMs: SCHWELLE.antwortVerzugMs,
      langsamsteAntwortMs: Math.max(
        0,
        ...weiche.gesehen.map((aufruf) => aufruf.beantwortetNachMs ?? 0),
      ),
      umgebung: kind.umgebung,
      schluessel: weiche.gesehen[0].schluessel,
    },
  };
  return urteile(messungen, SCHWELLE, beleg);
}
