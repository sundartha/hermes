export function auftraegeBedienen(auftraege, umfeld) {
  process.on("message", ({ id, art, ...auftrag }) => {
    auftraege[art](umfeld, auftrag).then(
      (ergebnis) => process.send({ id, ergebnis }),
      (fehler) => process.send({ id, fehler: fehler.message }),
    );
  });
}

export const UHR_AUFTRAEGE = Object.freeze({
  async uhrAnhalten() {
    const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "anhalten" });
  },
  async uhrVorstellen(_umfeld, { ms }) {
    const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "vorstellen", ms });
  },
  async uhrStellen(_umfeld, { zeitpunkt }) {
    const { jetztMs, steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
    steuereTestUhr({ art: "anhalten" });
    steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
  },
});
