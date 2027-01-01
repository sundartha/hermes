import { zeigeApplePayKnopf } from "./apple-pay-knopf.js";

const zahlungsmittelAus = (fenster) => ({
  pruefe: async () => ({ type: "success" }),
  abgebrochen: fenster.abgebrochen,
  bestaetige: (actions, angaben) =>
    fenster.bestaetige((ereignis) => actions.confirm({ ...angaben, expressCheckoutConfirmEvent: ereignis }), {
      mussNochGeschlossenWerden: (ergebnis) => ergebnis.type !== "success",
    }),
});

export function zeigeApplePay({ checkout, formular, gezeigt, bezahle, beiVeralteterBestaetigung, beiVerfuegbar }) {
  return zeigeApplePayKnopf({
    erzeuge: (optionen) => checkout.createExpressCheckoutElement(optionen),
    art: "buy",
    nachbarknopf: document.getElementById("kaufen"),
    auftragBeginntBei: "confirm",
    beginne: () => {
      const angaben = formular.beginne();
      return angaben && { angaben, gezeigt };
    },
    fuehreAus: (auftrag, fenster) => formular.fuehreAus(() => bezahle({ ...auftrag, zahlungsmittel: zahlungsmittelAus(fenster) })),
    beiVeralteterBestaetigung,
    beiVerfuegbar,
  });
}
