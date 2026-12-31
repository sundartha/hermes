import { zeigeApplePayKnopf } from "./apple-pay-knopf.js";

const zahlungsmittelAus = (fenster) => ({
  pruefe: async () => ({ type: "success" }),
  abgebrochen: fenster.abgebrochen,
  bestaetige: (actions, angaben) =>
    fenster.bestaetige((ereignis) => actions.confirm({ ...angaben, expressCheckoutConfirmEvent: ereignis }), {
      mussNochGeschlossenWerden: (ergebnis) => ergebnis.type !== "success",
    }),
});

export function zeigeApplePay({ checkout, formular, gezeigterPreis, bezahle }) {
  return zeigeApplePayKnopf({
    erzeuge: (optionen) => checkout.createExpressCheckoutElement(optionen),
    art: "buy",
    nachbarknopf: document.getElementById("kaufen"),
    beginne: () => {
      const angaben = formular.beginne();
      return angaben && { angaben, gezeigt: gezeigterPreis() };
    },
    fuehreAus: (auftrag, fenster) => formular.fuehreAus(() => bezahle({ ...auftrag, zahlungsmittel: zahlungsmittelAus(fenster) })),
    beiAbbruch: () => formular.beende({ bezahlt: false }),
  });
}
