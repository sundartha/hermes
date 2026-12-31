import { legeDatenbankAn, lokaleDatenbank } from "../datenbank.mjs";
import {
  legeDatenVerzeichnisAn,
  messeHealthz,
  mitKind,
  raeumeDatenVerzeichnisAuf,
  starteKind,
  stoppeKind,
  warteBereit,
} from "../hermes-kind.mjs";
import { BEREIT_FRIST_MS } from "../schwellen.mjs";
import { starteAnbieterWeiche, starteDatenbankWeiche, starteMessweiche } from "../weiche.mjs";

const HTTP_OK = 200;
const KIND_AUSGABE_ZEILEN = 20;
const warte = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function letzteZeilen(text) {
  const zeilen = text.trimEnd().split("\n");
  return zeilen.slice(-KIND_AUSGABE_ZEILEN).join("\n");
}

function rot(schwelle, grund, extra = {}) {
  return { ergebnis: "rot", schwelle: schwelle.wiederBereitMs, gemessen: null, grund, ...extra };
}

export async function warteAufWiederkehr(kind, url, optionen) {
  const {
    schwelle,
    messe = messeHealthz,
    jetzt = () => performance.now(),
    pause = warte,
    letzte = {},
  } = optionen;
  const start = jetzt();
  while (jetzt() - start < schwelle.wiederBereitMs) {
    if (kind.prozess.exitCode !== null) return null;
    const messung = await messe(url);
    letzte.messungen = (letzte.messungen ?? 0) + 1;
    letzte.antwort = { status: messung.status, schaden: messung.schaden };
    if (messung.status === HTTP_OK) {
      const gemessen = Math.round(jetzt() - start);
      return gemessen <= schwelle.wiederBereitMs ? gemessen : null;
    }
    await pause(schwelle.messTaktMs);
  }
  return null;
}

export function rotOhneWiederkehr(kind, schwelle, { beleg, letzte }) {
  return mitKind(
    kind,
    rot(schwelle, "/healthz kam nach dem Neustart nicht zurueck", {
      beleg: {
        ...beleg,
        letzteAntwort: letzte.antwort ?? null,
        messungen: letzte.messungen ?? 0,
        wiederbereitNachStoerungMs: null,
        kindAusgabe: letzteZeilen(kind.ausgabe.text),
      },
    }),
  );
}

export async function baueAuf(kontext, url, { anzahl = 1, mitRolle = false, zaehlt } = {}) {
  const datenbank = await legeDatenbankAn(url, { mitRolle });
  kontext.aufraeumer.push(() => datenbank.loesche());
  const weiche = await starteDatenbankWeiche({
    zielHost: datenbank.host,
    zielPort: datenbank.port,
  });
  kontext.aufraeumer.push(() => weiche.beende());
  const anbieter = await starteAnbieterWeiche({ zaehlt });
  kontext.aufraeumer.push(() => anbieter.beende());
  const datenVerzeichnis = legeDatenVerzeichnisAn();
  kontext.aufraeumer.push(() => raeumeDatenVerzeichnisAuf(datenVerzeichnis));
  const kinder = [];
  for (let i = 0; i < anzahl; i += 1) {
    const kind = await starteKind({
      weicheUrl: anbieter.url,
      datenVerzeichnis,
      datenbankUrl: datenbank.adresseUeber(weiche.port),
    });
    kontext.aufraeumer.push(() => stoppeKind(kind));
    kinder.push(kind);
    if (anzahl > 1 && !(await warteBereit(kind))) break;
  }
  return { kind: kinder[0], kinder, weiche, anbieter };
}

export async function pruefeErsteVerbindung({ kind, weiche }, schwelle, fristMs = BEREIT_FRIST_MS) {
  let frist;
  const abgelaufen = new Promise((resolve) => void (frist = setTimeout(resolve, fristMs, false)));
  const gesehen = await Promise.race([weiche.ersteVerbindung.then(() => true), abgelaufen]);
  clearTimeout(frist);
  if (gesehen) return null;
  return mitKind(
    kind,
    rot(schwelle, "Die Weiche sah keine Datenbankverbindung", { beleg: { ...weiche.zaehler } }),
  );
}

export async function postgresNeustart(kontext, SCHWELLE) {
  if (!kontext.postgresUrl) return rot(SCHWELLE, "HERMES_TEST_POSTGRES_URL fehlt");
  const url = lokaleDatenbank(kontext.postgresUrl);
  if (!url) return rot(SCHWELLE, "Postgres ist nicht lokal (nur 127.0.0.1 oder localhost)");
  const { kind, weiche } = await baueAuf(kontext, url);
  if (!(await warteBereit(kind))) return mitKind(kind, rot(SCHWELLE, "Hermes wurde nicht bereit"));
  const ohneVerbindung = await pruefeErsteVerbindung({ kind, weiche }, SCHWELLE);
  if (ohneVerbindung) return ohneVerbindung;
  const messweiche = await starteMessweiche({
    zielPort: kind.port,
    verzugMs: kontext.messVerzugMs,
  });
  kontext.aufraeumer.push(() => messweiche.beende());
  await weiche.stoere(SCHWELLE.abweisenMs);
  const beleg = { beleg: { ...weiche.zaehler, abweisenMs: SCHWELLE.abweisenMs } };
  if (weiche.zaehler.gekappt === 0)
    return mitKind(kind, rot(SCHWELLE, "Die Weiche kappte keine Verbindung", beleg));
  const letzte = {};
  const gemessen = await warteAufWiederkehr(kind, messweiche.url, { schwelle: SCHWELLE, letzte });
  if (kind.prozess.exitCode !== null)
    return mitKind(kind, rot(SCHWELLE, "Hermes beendete sich", beleg));
  if (gemessen === null) return rotOhneWiederkehr(kind, SCHWELLE, { beleg: beleg.beleg, letzte });
  return {
    ergebnis: "gruen",
    schwelle: SCHWELLE.wiederBereitMs,
    gemessen,
    grund: "/healthz war nach dem Postgres-Neustart wieder 200",
    ...beleg,
  };
}
