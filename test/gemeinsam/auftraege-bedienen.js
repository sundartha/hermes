import { messuhrAnhalten, messuhrVorstellen } from "./simulierte-messuhr.js";

export function auftraegeBedienen(auftraege, umfeld) {
  process.on("message", ({ id, art, ...auftrag }) => {
    auftraege[art](umfeld, auftrag).then(
      (ergebnis) => process.send({ id, ergebnis }),
      (fehler) => process.send({ id, fehler: fehler.message }),
    );
  });
}

async function uhrSteuern(...schritte) {
  const { jetztMs, steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
  for (const schritt of schritte) steuereTestUhr(schritt(jetztMs()));
}

const anhalten = () => ({ art: "anhalten" });

export const uhrAuftraege = ({ vorDemSprung = async () => {} } = {}) =>
  Object.freeze({
    uhrAnhalten: () => uhrSteuern(anhalten),
    async uhrVorstellen(_umfeld, { ms, auchMittenImZugriff }) {
      if (!auchMittenImZugriff) await vorDemSprung();
      await uhrSteuern(() => ({ art: "vorstellen", ms }));
    },
    messuhrAnhalten: async () => messuhrAnhalten(),
    messuhrVorstellen: async (_umfeld, { ms }) => messuhrVorstellen(ms),
    async uhrStellen(_umfeld, { zeitpunkt, auchMittenImZugriff }) {
      if (!auchMittenImZugriff) await vorDemSprung();
      await uhrSteuern(anhalten, (jetzt) => ({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetzt }));
    },
  });

const hintergrundarbeit = () => import("../../src/utils/eingang.ts");

export const hintergrundAuftraege = Object.freeze({
  async lauftakteAnhalten() {
    const { halteLauftakteAn } = await hintergrundarbeit();
    await halteLauftakteAn();
  },
  async laufStarten(_umfeld, { name }) {
    const { starteGeplantenLauf } = await hintergrundarbeit();
    await starteGeplantenLauf(name);
  },
  async offeneArbeitAbwarten() {
    const { offeneArbeitAbwarten } = await hintergrundarbeit();
    await offeneArbeitAbwarten();
  },
});

export const messAuftraege = Object.freeze({
  speicherSpitzeKiB: async () => process.resourceUsage().maxRSS,
});
