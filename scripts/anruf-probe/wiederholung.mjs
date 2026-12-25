import { urteilen } from "./urteil.mjs";

export const ABSTAND_MS = 120000;

const SCHREIBWEISE = /[\s\-().]/g;

export function normalisiert(nummer) {
  return String(nummer).replace(SCHREIBWEISE, "");
}

const GRUND_MAX = 60;
const GRUNDCODE = /^[A-Za-z_]+$/;
const MELDUNGSCODE = /^[a-z]+(_[a-z]+)+(_\d{3})?$/;

const kleinbuchstabeOderStrich = (zeichen) => zeichen === "_" || (zeichen >= "a" && zeichen <= "z");

function detailSuffix(fehler, meldung) {
  const gueltig = meldung !== null && typeof fehler.detail === "string" && [...fehler.detail].every(kleinbuchstabeOderStrich);
  return gueltig ? `:${fehler.detail}` : "";
}

export function fehlercode(fehler) {
  const kandidaten = [fehler?.code, fehler?.cause?.code, fehler?.name];
  return kandidaten.find((wert) => typeof wert === "string" && GRUNDCODE.test(wert)) ?? "unbekannt";
}

function bereinigt(fehler) {
  if (fehler === null || fehler === undefined) return "";
  const meldung = typeof fehler.message === "string" && MELDUNGSCODE.test(fehler.message) ? fehler.message : null;
  return `${meldung ?? fehlercode(fehler)}${detailSuffix(fehler, meldung)}`.slice(0, GRUND_MAX);
}

const textAngabe = (fehler) => (typeof fehler?.text === "string" && fehler.text !== "" ? { text: fehler.text } : {});

async function messenOderNichts(messen) {
  try {
    return urteilen(await messen());
  } catch (fehler) {
    const grund = bereinigt(fehler);
    return grund === "" ? urteilen(null) : { ...urteilen(null), grund, ...textAngabe(fehler) };
  }
}

export async function probeLaufen({ messen, uhr }) {
  const erst = await messenOderNichts(messen);
  if (erst.gruen) return { ausgang: "gruen", erst };
  const seit = new Date(uhr.jetzt()).toISOString();
  await uhr.warte(ABSTAND_MS);
  const zweit = await messenOderNichts(messen);
  if (zweit.gruen) return { ausgang: "wiederholung_gruen", erst, zweit };
  return { ausgang: "rot", seit, erst, zweit };
}
