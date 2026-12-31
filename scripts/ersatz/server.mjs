import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { exit } from "node:process";

import { erzeugeAnthropic } from "./anthropic.mjs";
import { erzeugeBestellungen } from "./bestellungen.mjs";
import { erzeugeBrevo } from "./brevo.mjs";
import { erzeugeElevenlabs } from "./elevenlabs.mjs";
import { erzeugeExa } from "./exa.mjs";
import { einstellbareWerte, erzeugeEinstellungsWeg, liesEinstellungen, wirksameWerte } from "./einstellungen.mjs";
import { antworteJson, antworteRoh, fangeAntwortAuf, fehlerVonHermes, HTTP_FEHLER, HTTP_NICHT_BERECHTIGT, HTTP_NICHT_UMGESETZT, HTTP_OK, HTTP_ZU_GROSS, passtAufWege, trifftEin, wartePause } from "./hilfe.mjs";
import { erzeugeMitschrift } from "./mitschrift.mjs";
import { erzeugeStripe } from "./stripe.mjs";
import { erzeugeTelnyx } from "./telnyx.mjs";
import { erzeugeVerzoegerung } from "./verzoegerung.mjs";
import { erzeugeWorkos } from "./workos.mjs";

const STARTKENNUNG = randomUUID();
const STATUS_PFAD = "/status";
const HILFSVORSATZ = "/ersatz/";
const PFADE_PFAD = "/ersatz/pfade";
const EIGENE_WEGE = [STATUS_PFAD, PFADE_PFAD].map((vorlage) => ({ dienst: "ersatz", methode: "GET", vorlage }));
const istSteuerweg = (pfad) => pfad === STATUS_PFAD || pfad.startsWith(HILFSVORSATZ);
const BYTES_JE_KIB = 1024;
const KOERPER_HOECHSTENS_BYTES = BYTES_JE_KIB * BYTES_JE_KIB;
const RUHENDE_VERBINDUNG_MS = 3_600_000;

const pruefsumme = (wert) => createHash("sha256").update(wert).digest();

const gleich = (kopf, erwartet) => timingSafeEqual(pruefsumme(kopf ?? ""), pruefsumme(erwartet));

const zugangGueltig = (art, kopf, zugang) => Boolean(zugang) && (art === "xi-api-key" ? gleich(kopf["xi-api-key"], zugang) : gleich(kopf.authorization, `Bearer ${zugang}`));

function liesKoerper(anfrage, { zuGross, fertig }) {
  if (Number(anfrage.headers["content-length"]) > KOERPER_HOECHSTENS_BYTES) return zuGross();
  let teile = [];
  let laenge = 0;
  anfrage.on("data", (teil) => {
    if (!teile) return;
    laenge += teil.length;
    if (laenge <= KOERPER_HOECHSTENS_BYTES) teile.push(teil);
    else {
      teile = null;
      anfrage.pause();
      zuGross();
    }
  });
  anfrage.on("end", () => {
    if (teile) fertig(Buffer.concat(teile).toString());
  });
}

function sicherFehler(antwort, fehler) {
  console.error("[ersatz] Anfrage fehlgeschlagen:", fehler.message);
  if (antwort.headersSent) antwort.end();
  else antworteJson(antwort, HTTP_FEHLER, { fehler: "Ersatz konnte die Anfrage nicht verarbeiten" });
}

function sicher(antwort, schritt) {
  try {
    schritt();
  } catch (fehler) {
    sicherFehler(antwort, fehler);
  }
}

const UNBEKANNT_HOECHSTENS = 100;
const PFAD_HOECHSTENS = 200;
const SAMMEL_EINTRAG = "(weitere)";
const CPU_FENSTER_MS = 1000;
const MIKROSEKUNDEN_JE_MS = 1000;
const NANOSEKUNDEN_JE_MS = 1_000_000n;
const PROZENT = 100;

function erzeugeZaehlung() {
  const eintraege = new Map();
  const sammel = { methode: "*", pfad: SAMMEL_EINTRAG, anzahl: 0 };
  return {
    zaehle(methode, pfad) {
      const kurz = pfad.slice(0, PFAD_HOECHSTENS);
      const schluessel = `${methode} ${kurz}`;
      const eintrag = eintraege.get(schluessel);
      if (eintrag) eintrag.anzahl += 1;
      else if (eintraege.size < UNBEKANNT_HOECHSTENS) eintraege.set(schluessel, { methode, pfad: kurz, anzahl: 1 });
      else sammel.anzahl += 1;
    },
    liste: () => [...eintraege.values(), ...(sammel.anzahl > 0 ? [sammel] : [])],
  };
}

function erzeugeZaehler() {
  let anzahl = 0;
  return {
    zaehle: () => (anzahl += 1),
    zaehleAb: () => (anzahl -= 1),
    beginneVonVorn: () => (anzahl = 0),
    anzahl: () => anzahl,
  };
}

const zaehlerStaende = (zaehler) => ({
  gescheiterteAuflegebefehle: zaehler.gescheitertesAuflegen.anzahl(),
  abgewieseneStripeAufrufe: zaehler.abgewieseneAufrufe.anzahl(),
  abgewieseneStripeMeldungen: zaehler.abgewieseneMeldungen.anzahl(),
  offeneStripeMeldungen: zaehler.offeneMeldungen.anzahl(),
  nummernabfragen: zaehler.nummernabfragen.anzahl(),
});

function messeCpu(cpuAnzahl) {
  const messung = { wert: 0, zeit: process.hrtime.bigint(), cpu: process.cpuUsage() };
  const takt = setInterval(() => {
    const jetzt = process.hrtime.bigint();
    const cpu = process.cpuUsage();
    const wandMs = Number((jetzt - messung.zeit) / NANOSEKUNDEN_JE_MS);
    const cpuMs = (cpu.user + cpu.system - messung.cpu.user - messung.cpu.system) / MIKROSEKUNDEN_JE_MS;
    messung.wert = Number(((cpuMs / (wandMs * cpuAnzahl)) * PROZENT).toFixed(1));
    Object.assign(messung, { zeit: jetzt, cpu });
  }, CPU_FENSTER_MS);
  takt.unref();
  return () => messung.wert;
}

function erzeugeAnbieter(umgebung, { werte, nummernabfragen, gescheitertesAuflegen, ...stripeZaehler }) {
  const elevenlabs = erzeugeElevenlabs(umgebung, { werte, nummernabfragen });
  const telnyx = erzeugeTelnyx(umgebung, { elevenlabs, werte, gescheitertesAuflegen });
  const stripe = erzeugeStripe(umgebung, { werte, ...stripeZaehler });
  return [telnyx, elevenlabs, erzeugeAnthropic(umgebung), erzeugeWorkos(umgebung), stripe, erzeugeExa(), erzeugeBrevo()];
}

function erzeugeBehandlung(umgebung) {
  const werte = wirksameWerte(umgebung);
  const verzoegerung = erzeugeVerzoegerung(werte);
  const zaehler = { nummernabfragen: erzeugeZaehler(), gescheitertesAuflegen: erzeugeZaehler(), abgewieseneAufrufe: erzeugeZaehler(), abgewieseneMeldungen: erzeugeZaehler(), offeneMeldungen: erzeugeZaehler() };
  const anbieter = erzeugeAnbieter(umgebung, { werte, ...zaehler });
  const passtZuAnbieter = passtAufWege(anbieter.flatMap(({ wege }) => wege));
  const kenntWeg = (methode, pfad) => typeof pfad === "string" && !pfad.includes("?") && !istSteuerweg(pfad) && passtZuAnbieter(methode, pfad);
  const bestellungen = erzeugeBestellungen(kenntWeg);
  const mitschrift = erzeugeMitschrift(werte, kenntWeg);
  const DIENSTE = [erzeugeEinstellungsWeg(werte, { verzoegerung, gescheitertesAuflegen: zaehler.gescheitertesAuflegen, mitschrift }), bestellungen, mitschrift, ...anbieter].map((dienst) => ({ ...dienst, passt: passtAufWege(dienst.wege) }));
  const unbekannt = erzeugeZaehlung();
  const offen = { anzahl: 0 };
  const cpu = messeCpu(werte.cpuAnzahl);

  const nichtUmgesetzt = ({ anfrage, antwort, pfad }) => {
    unbekannt.zaehle(anfrage.method, pfad);
    antworteJson(antwort, HTTP_NICHT_UMGESETZT, { fehler: "vom Ersatz nicht umgesetzt" });
  };

  const zeigeStatus = (antwort) =>
    antworteJson(antwort, HTTP_OK, {
      cpu: cpu(),
      cpuAnzahl: werte.cpuAnzahl,
      offeneAnfragen: offen.anzahl,
      gehalteneAnfragen: bestellungen.gehalteneAnfragen(),
      ...einstellbareWerte(werte),
      ...zaehlerStaende(zaehler),
      commit: umgebung.RENDER_GIT_COMMIT,
      unbekanntePfade: unbekannt.liste(),
      startkennung: STARTKENNUNG,
      fehlerVonHermes: fehlerVonHermes(),
    });

  const zeigePfade = (antwort) => antworteJson(antwort, HTTP_OK, [...EIGENE_WEGE, ...DIENSTE.flatMap((dienst) => dienst.wege.map(({ methode, vorlage }) => ({ dienst: dienst.name, methode, vorlage })))]);

  const verarbeite = (anfrage, antwort) => {
    const { pathname: pfad, searchParams: abfrage } = new URL(anfrage.url, "http://ersatz");
    const schreibeAuf = (inhalt) => {
      if (!istSteuerweg(pfad)) mitschrift.schreibeAuf({ anfrage, pfad, inhalt });
    };
    if (pfad === STATUS_PFAD && anfrage.method === "GET") return zeigeStatus(antwort);
    if (pfad === PFADE_PFAD && anfrage.method === "GET") return zeigePfade(antwort);
    const dienst = DIENSTE.find((kandidat) => kandidat.passt(anfrage.method, pfad));
    if (!dienst) {
      schreibeAuf(null);
      return nichtUmgesetzt({ anfrage, antwort, pfad });
    }
    const zugangsArt = dienst.zugang?.(anfrage.method, pfad);
    if (zugangsArt && !zugangGueltig(zugangsArt, anfrage.headers, umgebung.ERSATZ_ZUGANG)) {
      schreibeAuf(null);
      return antworteJson(antwort, HTTP_NICHT_BERECHTIGT, { fehler: "Zugang fehlt oder ist falsch" });
    }
    const behandle = (roh, { restMs = 0, ziel = antwort } = {}) => dienst.behandle({ methode: anfrage.method, anfrage, antwort: ziel, pfad, abfrage, roh, restMs, nichtUmgesetzt: () => nichtUmgesetzt({ anfrage, antwort: ziel, pfad }) });
    const fuehreAus = async (roh) => {
      const { auffang, beendet, gibWeiter } = fangeAntwortAuf();
      await behandle(roh, { ziel: auffang });
      await beendet;
      return gibWeiter;
    };
    const nachWartezeit = async (roh) => {
      const wartezeitMs = verzoegerung.naechsteMs(dienst.name, anfrage.method, pfad);
      const scheitert = trifftEin(werte.fehlerquote, Math.random());
      if (!scheitert && dienst.beginntSofort?.(pfad)) return behandle(roh, { restMs: wartezeitMs });
      await wartePause(wartezeitMs);
      if (antwort.destroyed) return;
      return scheitert ? dienst.fehler(antwort, { methode: anfrage.method, pfad, roh }) : behandle(roh);
    };
    const beantworte = async (roh) => {
      if (pfad.startsWith(HILFSVORSATZ)) return behandle(roh);
      const bestellt = bestellungen.nimmNaechste({ methode: anfrage.method, pfad, roh }, antwort);
      if (!bestellt) return nachWartezeit(roh);
      const vorher = bestellt.wirktSofort ? await fuehreAus(roh) : undefined;
      if (!bestellt.ausbleibt) return antworteRoh(antwort, bestellt.status, bestellt.inhalt);
      await bestellungen.halte(bestellt, antwort);
      const gibWeiter = bestellt.wirktBeimZuruecknehmen ? await fuehreAus(roh) : vorher;
      if (antwort.destroyed) return;
      return gibWeiter ? gibWeiter(antwort) : beantworte(roh);
    };
    return liesKoerper(anfrage, {
      zuGross: () => {
        schreibeAuf(null);
        antwort.once("finish", () => anfrage.destroy());
        antwort.setHeader("connection", "close");
        antworteJson(antwort, HTTP_ZU_GROSS, { fehler: "Koerper zu gross" });
      },
      fertig: (roh) => {
        schreibeAuf(roh);
        sicher(antwort, () => beantworte(roh).catch((fehler) => sicherFehler(antwort, fehler)));
      },
    });
  };

  return (anfrage, antwort) => {
    offen.anzahl += 1;
    let gezaehlt = true;
    const zaehleAb = () => {
      if (gezaehlt) offen.anzahl -= 1;
      gezaehlt = false;
    };
    antwort.once("finish", zaehleAb);
    antwort.once("close", zaehleAb);
    sicher(antwort, () => verarbeite(anfrage, antwort));
  };
}

const einstellungen = liesEinstellungen();
const bricheAb = (name) => {
  console.error(`[ersatz] Einstellung fehlt oder ist ungueltig: ${name}`);
  exit(1);
};
if (!einstellungen.ERSATZ_ZUGANG) bricheAb("ERSATZ_ZUGANG");
if (!einstellungen.ERSATZ_STRIPE_GEHEIMNIS) bricheAb("ERSATZ_STRIPE_GEHEIMNIS");
const port = einstellungen.PORT ? Number(einstellungen.PORT) : Number.NaN;
if (!Number.isInteger(port) || port < 0) bricheAb("PORT");
const server = http.createServer({ keepAliveTimeout: RUHENDE_VERBINDUNG_MS });
server.listen(port, () => {
  const belegt = server.address().port;
  server.on("request", erzeugeBehandlung({ ...einstellungen, PORT: String(belegt) }));
  console.log(`[ersatz] lauscht auf ${belegt}`);
});
