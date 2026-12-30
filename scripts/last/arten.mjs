import { GESPRAECH_MS_HOECHSTENS } from "./bestand-stufen.mjs";

export const ART_KURZ = "kurz";
export const ART_STRESS = "stress";
const ART_AUFRAEUMEN = "aufraeumen";
export const ART_SKALIEREN = "skalieren";
export const STAGING_ARTEN = Object.freeze([ART_KURZ, "last", "spitze", ART_STRESS, "dauer", "ausfall", ART_AUFRAEUMEN, "grenzen", ART_SKALIEREN]);
export const REIHE_NACHT = "nacht";
const ART_NACHBAU = "vergleich";
export const ART_ANSTURM = "ansturm";
export const STUFE_DAUER = "3m";
export const GRENZ_VERSUCHE = 10;
export const BROWSER_VERBINDUNGEN = 6;
export const KAUFSEITEN = Object.freeze({ bezahlen: "/app/bezahlen", konto: "/app" });
export const UNVERAENDERLICHER_ORDNER = "/_astro/";
const JE_GRENZE = Object.freeze({ kunden: 3, versuche: GRENZ_VERSUCHE });
const KURZES_GESPRAECH_MS = 10_000;
export const GRENZEN = Object.freeze([
  Object.freeze({ ...JE_GRENZE, name: "gleichzeitig", szenario: "grenze_gleichzeitig", exec: "grenzeGleichzeitig", grund: "gleichzeitig_limit", stoesse: 1, gespraechMs: 60_000 }),
  Object.freeze({ ...JE_GRENZE, name: "stunde", szenario: "grenze_stunde", exec: "grenzeStunde", grund: "stundenlimit", einstellung: "MAX_CALLS_PER_HOUR", stoesse: 1, gespraechMs: KURZES_GESPRAECH_MS }),
  Object.freeze({ ...JE_GRENZE, name: "ziel", szenario: "grenze_ziel", exec: "grenzeZiel", grund: "ziel_limit", einstellung: "PER_TARGET_CALL_CAP", eineNummer: true, stoesse: 2, gespraechMs: KURZES_GESPRAECH_MS }),
]);
export const GRENZ_INSTANZEN = 2;
const SKALIER_RATE_START = 100;
const SKALIER_RATE_SCHRITT = 20;
const SKALIER_RATE_ENDE = 200;
export const SKALIERUNG = Object.freeze({
  serverMindestens: 2,
  serverHoechstens: 4,
  zielCpuProzent: 60,
  raten: Object.freeze(Array.from({ length: (SKALIER_RATE_ENDE - SKALIER_RATE_START) / SKALIER_RATE_SCHRITT + 1 }, (leer, nummer) => SKALIER_RATE_START + nummer * SKALIER_RATE_SCHRITT)),
  stufeDauer: "5m",
  stufenHoechstens: 8,
  datenbankCpuVollAbProzent: 80,
});
export const SCHRUMPFEN = Object.freeze({
  wartendeKunden: 8,
  anlaufDauer: "2m",
  dauer: "20m",
  verkleinernNachMs: 240_000,
  anrufProfil: Object.freeze({ gespraechMs: 120_000, anrufFristMs: 300_000 }),
});
export const RESTMINUTEN = Object.freeze({
  name: "minuten",
  szenario: "grenze_minuten",
  exec: "grenzeMinuten",
  kunden: 3,
  gespraeche: 4,
  eingehende: 2,
  gespraechMs: 300_000,
});
export const GRENZ_PLATZ_BEDARF = 60;
export const KUNDEN_GRENZEN = Object.freeze(["stundenlimit", "ziel_limit", "gleichzeitig_limit", "minutes"]);

const NEUKUNDEN_PROZENT_ANNAHME_OHNE_NUTZUNGSDATEN = 5;
export const ANTEILE = Object.freeze({ neukundenProzent: NEUKUNDEN_PROZENT_ANNAHME_OHNE_NUTZUNGSDATEN, eingehendProzent: 20, rueckfrageProzent: 10, webBesucheJeKundeJe10Min: 1 });

export const ERSATZ_WERTE_LASTLAUF = Object.freeze({ fehlerquote: 0, rueckfrageAnteil: ANTEILE.rueckfrageProzent, gespraechMs: 50_000, wartezeiten: "echt", stripeGrenzen: "aus" });
const ERSATZ_WERTE_JE_ART = Object.freeze({
  [ART_AUFRAEUMEN]: Object.freeze({ ...ERSATZ_WERTE_LASTLAUF, fehlerquote: 5 }),
  [ART_ANSTURM]: Object.freeze({ ...ERSATZ_WERTE_LASTLAUF, stripeGrenzen: "echt" }),
});
export const ERSATZ_WERTE_BESTAND = Object.freeze({ ...ERSATZ_WERTE_LASTLAUF, gespraechMs: GESPRAECH_MS_HOECHSTENS, wartezeiten: "aus" });

const KUNDE = "kunde";
const WEB = "web";
const NEUKUNDEN = "neukunden";
const WEB_START_MIN = 1;
const RAMPEN_ENDEN = 2;
const WEB_ZEITEINHEIT_MIN = 10;
const NEUKUNDEN_ANZAHL = 200;
const NEUKUNDEN_START = "5m";
const JE_MINUTE = "1m";
const AUSLAUF = "10m";
const ART_GRENZEN = "grenzen";
const GRENZ_START = "5m";
const GRENZ_HOECHSTDAUER = "26m";
const AUSLAUF_JE_ART = Object.freeze({ ausfall: "13m" });
const NACHSCHAU_GLEICHZEITIG = 10;
const NACHSCHAU_HOECHSTDAUER = "5m";
const KAUFFENSTER_S = 60;
const KAEUFER_HOECHSTDAUER = "62m";
const ADRESSEN_JE_BLOCK = 256;
const LASTTEST_NETZ = "198.18";
export const NUMMER_TAKT_S = 4;
export const NUMMER_VERSUCHE = 90;
const NUMMER_TAKT_SPAETER_S = 30;
export const NUMMER_FRIST_MIN = 60;
const MIN_VUS = 10;
const VORAB_FAKTOR = 2;
const HOECHST_FAKTOR = 8;

const KONSTANT = Object.freeze({
  kurz: { rate: 1, duration: "2m" },
  last: { rate: 4, duration: "30m" },
  dauer: { rate: 4, duration: "120m" },
  ausfall: { rate: 4, duration: "35m" },
  aufraeumen: { rate: 15, duration: "15m" },
  grenzen: { rate: 4, duration: "30m" },
  vergleich: { rate: 30, duration: "2m" },
});

const ANRUF_PROFILE = Object.freeze({
  ausfall: Object.freeze({ gespraechMs: 150000, anrufFristMs: 240000, belege: true }),
  aufraeumen: Object.freeze({ aufraeumen: true }),
  grenzen: Object.freeze({ grenzen: true }),
  [ART_SKALIEREN]: Object.freeze({ gespraechMs: KURZES_GESPRAECH_MS, skalieren: true }),
  vergleich: Object.freeze({ gespraechMs: 5000 }),
});

const MINUTE_MS = 60_000;
const NEUSTART_NACH_MIN = 5;
const UMSCHALTEN_BIS_MIN = 10;
const DEPLOY_NACH_MIN = 15;
const DEPLOY_UMSCHALTEN_BIS_MIN = 15;
const WECHSEL_PLAENE = Object.freeze({
  ausfall: Object.freeze({
    neustart: Object.freeze({ nachMs: NEUSTART_NACH_MIN * MINUTE_MS, umschaltenBisMs: UMSCHALTEN_BIS_MIN * MINUTE_MS }),
    deploy: Object.freeze({ nachMs: DEPLOY_NACH_MIN * MINUTE_MS, umschaltenBisMs: DEPLOY_UMSCHALTEN_BIS_MIN * MINUTE_MS }),
  }),
});

const SPITZE_NORMAL = 4;
const SPITZE_HOCH = 15;
const SPITZE = Object.freeze({
  startRate: SPITZE_NORMAL,
  stages: [
    { duration: "5m", target: SPITZE_NORMAL },
    { duration: "1m", target: SPITZE_HOCH },
    { duration: "3m", target: SPITZE_HOCH },
    { duration: "1m", target: SPITZE_NORMAL },
    { duration: "5m", target: SPITZE_NORMAL },
  ],
});

export function waehleArt(art) {
  const name = art === undefined || art === "" ? ART_KURZ : art;
  if (name !== ART_NACHBAU && !STAGING_ARTEN.includes(name)) throw new Error("Staging-Lastlauf abgebrochen: art_unbekannt");
  return name;
}

export function vorabAnrufe({ einstellung }, grenzwerte) {
  return einstellung === undefined ? 0 : grenzwerte[einstellung] - 1;
}

export function anrufProfil(art) {
  return ANRUF_PROFILE[art] ?? {};
}

export function ersatzWerte(art) {
  return ERSATZ_WERTE_JE_ART[art] ?? ERSATZ_WERTE_LASTLAUF;
}

export function wechselPlan(art) {
  return WECHSEL_PLAENE[art];
}

function profilFuer(art, rate) {
  if (art === ART_STRESS) return { executor: "constant-arrival-rate", rate, duration: STUFE_DAUER };
  if (art === ART_SKALIEREN) return { executor: "constant-arrival-rate", rate, duration: SKALIERUNG.stufeDauer };
  if (art === "spitze") return { executor: "ramping-arrival-rate", ...SPITZE };
  return { executor: "constant-arrival-rate", ...KONSTANT[art] };
}

function verlaufVon(profil) {
  const stufen = profil.stages ?? [{ duration: profil.duration, target: profil.rate }];
  return { startRate: profil.startRate ?? profil.rate, stufen };
}

export function niedrigsteKundenRate(art, rate) {
  const { startRate, stufen } = verlaufVon(profilFuer(waehleArt(art), rate));
  return Math.min(startRate, ...stufen.map((stufe) => stufe.target));
}

function besucheJe10Min(kunden) {
  return Math.round(kunden * ANTEILE.webBesucheJeKundeJe10Min);
}

function webProfil({ startRate, stufen }) {
  let rate = startRate;
  let ende = 0;
  let kunden = 0;
  let webEnde = WEB_START_MIN;
  const stages = [];
  for (const stufe of stufen) {
    const dauer = Number.parseInt(stufe.duration, 10);
    ende += dauer;
    kunden += ((rate + stufe.target) / RAMPEN_ENDEN) * dauer;
    rate = stufe.target;
    if (ende > webEnde) {
      stages.push({ duration: `${ende - webEnde}m`, target: besucheJe10Min(kunden) });
      webEnde = ende;
    }
  }
  return { startRate: besucheJe10Min(startRate * WEB_START_MIN), stages };
}

function hoechsteRate(startRate, stufen) {
  return Math.max(startRate, ...stufen.map((stufe) => stufe.target));
}

function vusFuer(jeMinute) {
  return {
    preAllocatedVUs: Math.max(MIN_VUS, Math.ceil(jeMinute * VORAB_FAKTOR)),
    maxVUs: Math.max(MIN_VUS, Math.ceil(jeMinute * HOECHST_FAKTOR)),
  };
}

export function nachschauSzenario(anzahl) {
  return { executor: "shared-iterations", iterations: anzahl, vus: Math.min(NACHSCHAU_GLEICHZEITIG, anzahl), maxDuration: NACHSCHAU_HOECHSTDAUER, exec: "nachschau" };
}

export function kaeuferSzenario(kaeufer) {
  return { executor: "per-vu-iterations", vus: kaeufer, iterations: 1, maxDuration: KAEUFER_HOECHSTDAUER, exec: "kaeufer" };
}

export function startNachS(nummer, kaeufer) {
  return (nummer * KAUFFENSTER_S) / kaeufer;
}

export function absenderAdresse(nummer) {
  return `${LASTTEST_NETZ}.${Math.floor(nummer / ADRESSEN_JE_BLOCK)}.${nummer % ADRESSEN_JE_BLOCK}`;
}

export function pauseBisNaechsteAbfrageS(versuch) {
  return versuch <= NUMMER_VERSUCHE ? NUMMER_TAKT_S : NUMMER_TAKT_SPAETER_S;
}

function gleichbleibendeKunden(anzahl) {
  const { anlaufDauer, dauer } = SCHRUMPFEN;
  const stages = [anlaufDauer, dauer].map((duration) => ({ duration, target: anzahl }));
  return { [KUNDE]: { executor: "ramping-vus", startVUs: 0, stages, gracefulStop: AUSLAUF, exec: KUNDE } };
}

export function kundenSzenarien(art, rate, gleichzeitigeKunden) {
  if (gleichzeitigeKunden !== undefined) return gleichbleibendeKunden(gleichzeitigeKunden);
  const name = waehleArt(art);
  const profil = profilFuer(name, rate);
  const verlauf = verlaufVon(profil);
  const web = webProfil(verlauf);
  const webStart = `${WEB_START_MIN}m`;
  const auslauf = AUSLAUF_JE_ART[name] ?? AUSLAUF;
  const szenarien = {
    [KUNDE]: {
      ...profil,
      timeUnit: JE_MINUTE,
      ...vusFuer(hoechsteRate(verlauf.startRate, verlauf.stufen)),
      gracefulStop: auslauf,
      exec: KUNDE,
    },
    [WEB]: {
      executor: "ramping-arrival-rate",
      startTime: webStart,
      timeUnit: `${WEB_ZEITEINHEIT_MIN}m`,
      ...web,
      ...vusFuer(hoechsteRate(web.startRate, web.stages) / WEB_ZEITEINHEIT_MIN),
      gracefulStop: auslauf,
      exec: WEB,
    },
    web_erster: { executor: "shared-iterations", vus: 1, iterations: 1, startTime: webStart, gracefulStop: auslauf, exec: WEB },
  };
  if (name === "spitze") {
    szenarien[NEUKUNDEN] = {
      executor: "per-vu-iterations",
      vus: NEUKUNDEN_ANZAHL,
      iterations: 1,
      startTime: NEUKUNDEN_START,
      gracefulStop: auslauf,
      exec: NEUKUNDEN,
    };
  }
  if (name === ART_GRENZEN) {
    for (const { szenario, kunden, exec } of [...GRENZEN, RESTMINUTEN]) {
      szenarien[szenario] = {
        executor: "per-vu-iterations",
        vus: kunden,
        iterations: 1,
        startTime: GRENZ_START,
        maxDuration: GRENZ_HOECHSTDAUER,
        gracefulStop: auslauf,
        exec,
      };
    }
  }
  return szenarien;
}
