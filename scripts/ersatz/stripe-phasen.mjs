import { plusMonate } from "./stripe-bestand.mjs";

const OHNE_VERRECHNUNG = "none";
const KOPFFELDER = new Set(["end_behavior", "proration_behavior", "default_settings[automatic_tax][enabled]", "default_settings[default_payment_method]"]);
const ENDEN = new Set(["release", "cancel"]);
const WAHRHEITSWERTE = new Set(["true", "false"]);
const PHASENFELD = /^phases\[(\d+)\]\[(.+)\]$/;
const PHASENFELDER = new Set(["start_date", "end_date", "proration_behavior", "duration][interval", "duration][interval_count", "items][0][price", "items][0][quantity"]);

const istAnzahl = (wert) => Number.isInteger(wert) && wert > 0;

function angabenJePhase(form) {
  const phasen = new Map();
  for (const [name, wert] of form) {
    const [, stelle, feld] = PHASENFELD.exec(name) ?? [];
    if (stelle !== undefined) phasen.set(Number(stelle), { ...phasen.get(Number(stelle)), [feld]: wert });
  }
  return [...phasen.entries()].sort(([eine], [andere]) => eine - andere);
}

const istBekannt = (name) => KOPFFELDER.has(name) || PHASENFELDER.has(PHASENFELD.exec(name)?.[2]);

function hindernisImKopf(form) {
  const unbekannt = [...form.keys()].find((name) => !istBekannt(name));
  if (unbekannt) return `der Ersatz kennt das Feld ${unbekannt} am Zeitplan nicht`;
  if (form.get("proration_behavior") !== OHNE_VERRECHNUNG) return `der Ersatz kennt nur proration_behavior=${OHNE_VERRECHNUNG}`;
  if (!ENDEN.has(form.get("end_behavior") ?? "release")) return "end_behavior ist release oder cancel";
  return WAHRHEITSWERTE.has(form.get("default_settings[automatic_tax][enabled]") ?? "false") ? null : "automatic_tax[enabled] ist true oder false";
}

function phaseAus(angaben, anschluss) {
  const beginn = Number(angaben.start_date ?? anschluss);
  const monate = Number(angaben["duration][interval_count"] ?? 1);
  return {
    start_date: beginn,
    end_date: angaben["duration][interval"] ? plusMonate(beginn, monate) : Number(angaben.end_date),
    items: [{ price: angaben["items][0][price"], quantity: Number(angaben["items][0][quantity"] ?? 1) }],
  };
}

function hindernisFuerZeitraum(angaben, phase, anschluss) {
  const dauer = angaben["duration][interval"];
  if (Boolean(dauer) === Boolean(angaben.end_date)) return "eine Phase nennt entweder end_date oder duration";
  if (dauer && dauer !== "month") return "der Ersatz kennt nur duration[interval]=month";
  if (phase.start_date !== anschluss) return `die Phase muss bei ${anschluss} beginnen`;
  return Number.isInteger(phase.end_date) && phase.end_date > phase.start_date ? null : "eine Phase endet nach ihrem Beginn";
}

function hindernisFuerPhase({ angaben, phase, anschluss, istLaufende }) {
  const [{ price, quantity }] = phase.items;
  if (!price || !istAnzahl(quantity)) return "eine Phase braucht einen Posten mit Preis und Anzahl";
  const verrechnung = angaben.proration_behavior ?? (istLaufende ? OHNE_VERRECHNUNG : "create_prorations");
  if (verrechnung !== OHNE_VERRECHNUNG) return `der Ersatz kennt an einer Phase nur proration_behavior=${OHNE_VERRECHNUNG}`;
  return hindernisFuerZeitraum(angaben, phase, anschluss);
}

function phasenAus(form, beginn) {
  const genannt = angabenJePhase(form);
  if (genannt.length === 0 || genannt.some(([stelle], index) => stelle !== index)) return { hindernis: "die Phasen sind ab 0 lueckenlos zu nennen" };
  const phasen = [];
  let anschluss = beginn;
  for (const [stelle, angaben] of genannt) {
    const phase = phaseAus(angaben, anschluss);
    const hindernis = hindernisFuerPhase({ angaben, phase, anschluss, istLaufende: stelle === 0 });
    if (hindernis) return { hindernis };
    phasen.push(phase);
    anschluss = phase.end_date;
  }
  return { phasen };
}

function vorgabenAus(form) {
  const steuer = form.get("default_settings[automatic_tax][enabled]");
  const karte = form.get("default_settings[default_payment_method]");
  return { ...(steuer && { automatic_tax: { enabled: steuer === "true" } }), ...(karte && { default_payment_method: karte }) };
}

export function zeitplanAenderungAus(form, zeitplan) {
  const hindernis = hindernisImKopf(form);
  if (hindernis) return { hindernis };
  const gelesen = phasenAus(form, zeitplan.current_phase?.start_date);
  if (gelesen.hindernis) return gelesen;
  return {
    phasen: gelesen.phasen,
    angaben: {
      end_behavior: form.get("end_behavior") ?? zeitplan.end_behavior,
      default_settings: { ...zeitplan.default_settings, ...vorgabenAus(form) },
    },
  };
}
