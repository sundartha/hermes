const NIEDRIGSTER_KNOPF_PX = 44;
const HOECHSTER_KNOPF_BEI_STRIPE_PX = 55;

const element = (id) => document.getElementById(id);

const hoeheWieDerKaufknopf = () => Math.min(Math.max(element("kaufen").offsetHeight, NIEDRIGSTER_KNOPF_PX), HOECHSTER_KNOPF_BEI_STRIPE_PX);

function zahlungAusDemFenster(ereignis) {
  let abgebrochen = false;
  let buchtAbOderHatAbgebucht = false;
  let geschlossen = false;
  return {
    brichAb: () => {
      abgebrochen = true;
    },
    schliesseAlsGescheitert: () => {
      if (buchtAbOderHatAbgebucht || geschlossen) return;
      geschlossen = true;
      ereignis.paymentFailed();
    },
    zahlungsmittel: {
      pruefe: async () => ({ type: "success" }),
      abgebrochen: () => abgebrochen,
      bestaetige: async (actions, angaben) => {
        let ergebnis = null;
        buchtAbOderHatAbgebucht = true;
        try {
          ergebnis = await actions.confirm({ ...angaben, expressCheckoutConfirmEvent: ereignis });
          return ergebnis;
        } finally {
          buchtAbOderHatAbgebucht = ergebnis?.type === "success";
        }
      },
    },
  };
}

export function zeigeApplePay({ checkout, formular, gezeigterPreis, bezahle }) {
  const zeige = (verfuegbar) => element("applePay").classList.toggle("verfuegbar", verfuegbar);
  let offen = null;
  let laufend = null;

  const knopf = checkout.createExpressCheckoutElement({
    paymentMethods: { applePay: "always", amazonPay: "never", googlePay: "never", klarna: "never", link: "never", paypal: "never" },
    buttonType: { applePay: "buy" },
    buttonHeight: hoeheWieDerKaufknopf(),
  });
  knopf.on("availablepaymentmethodschange", ({ paymentMethods }) => zeige(paymentMethods?.applePay?.available === true));
  knopf.on("loaderror", ({ error }) => {
    console.error("[bezahlen]", error);
    zeige(false);
  });
  knopf.on("click", ({ resolve, reject }) => {
    const angaben = formular.beginne();
    if (!angaben) {
      reject();
      return;
    }
    offen = { angaben, gezeigt: gezeigterPreis() };
    resolve();
  });
  knopf.on("confirm", async (ereignis) => {
    const auftrag = offen;
    offen = null;
    if (!auftrag) {
      ereignis.paymentFailed();
      return;
    }
    const zahlung = zahlungAusDemFenster(ereignis);
    laufend = zahlung;
    await formular.fuehreAus(async () => {
      try {
        return await bezahle({ ...auftrag, zahlungsmittel: zahlung.zahlungsmittel });
      } finally {
        zahlung.schliesseAlsGescheitert();
        laufend = null;
      }
    });
  });
  knopf.on("cancel", () => {
    laufend?.brichAb();
    if (!offen) return;
    offen = null;
    formular.beende({ bezahlt: false });
  });
  knopf.mount(element("applePayKnopf"));

  return {
    verwirf() {
      offen = null;
      laufend?.schliesseAlsGescheitert();
      zeige(false);
      knopf.destroy();
    },
  };
}
