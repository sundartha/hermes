export const ART_KURZ = "kurz";
export const ART_STRESS = "stress";
export const STUFE_DAUER = "3m";

const KUNDE = "kunde";
const JE_MINUTE = "1m";
const AUSLAUF = "12m";
const MIN_VUS = 10;
const VORAB_FAKTOR = 2;
const HOECHST_FAKTOR = 8;

const KONSTANT = Object.freeze({
  kurz: { rate: 1, duration: "2m" },
  last: { rate: 4, duration: "30m" },
  dauer: { rate: 4, duration: "120m" },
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
  const bekannt = name === ART_STRESS || name === "spitze" || Object.hasOwn(KONSTANT, name);
  if (!bekannt) throw new Error("Staging-Lastlauf abgebrochen: art_unbekannt");
  return name;
}

function profilFuer(art, rate) {
  if (art === ART_STRESS) return { executor: "constant-arrival-rate", rate, duration: STUFE_DAUER };
  if (art === "spitze") return { executor: "ramping-arrival-rate", ...SPITZE };
  return { executor: "constant-arrival-rate", ...KONSTANT[art] };
}

function hoechsteRate(profil) {
  return profil.stages === undefined ? profil.rate : Math.max(profil.startRate, ...profil.stages.map((stufe) => stufe.target));
}

export function kundenSzenarien(art, rate) {
  const name = waehleArt(art);
  const profil = profilFuer(name, rate);
  const spitze = hoechsteRate(profil);
  return {
    [KUNDE]: {
      ...profil,
      timeUnit: JE_MINUTE,
      preAllocatedVUs: Math.max(MIN_VUS, spitze * VORAB_FAKTOR),
      maxVUs: Math.max(MIN_VUS, spitze * HOECHST_FAKTOR),
      gracefulStop: AUSLAUF,
      exec: KUNDE,
    },
  };
}
