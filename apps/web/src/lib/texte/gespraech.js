const EN = [
  "Hello, this is Hermes.",
  "I make phone calls for your assistant.",
  "I book tables and check in with the doctor’s office.",
  "I pick up when someone calls back.",
  "Afterwards, your chat shows what came of it.",
];
const DE = [
  "Guten Tag, hier ist Hermes.",
  "Ich telefoniere für deinen Assistenten.",
  "Ich reserviere Tische und frage beim Arzt nach.",
  "Ich gehe ran, wenn jemand zurückruft.",
  "Danach steht in deinem Chat, was dabei herauskam.",
];

const vorschau = (saetze, auf, zu) => Object.fromEntries(saetze.map((satz, i) => [`ruf.vorschau${i + 1}`, `${auf}${satz}${zu}`]));

export default {
  en: {
    "ruf.annehmen": "Answer call",
    "ruf.auflegen": "Hang up",
    "ruf.ohneTon": "Preview without sound",
    "ruf.beendet": "Call ended",
    ...vorschau(EN, "“", "”"),
  },
  de: {
    "ruf.annehmen": "Anruf annehmen",
    "ruf.auflegen": "Auflegen",
    "ruf.ohneTon": "Vorschau ohne Ton",
    "ruf.beendet": "Anruf beendet",
    ...vorschau(DE, "„", "“"),
  },
};
