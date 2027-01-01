const NIEDRIGSTER_KNOPF_PX = 44;
const HOECHSTER_KNOPF_BEI_STRIPE_PX = 55;

const element = (id) => document.getElementById(id);

const zeige = (verfuegbar) => element("applePay").classList.toggle("verfuegbar", verfuegbar);

export const istApplePayVerfuegbar = () => element("applePay").classList.contains("verfuegbar");

const hoeheWie = (nachbarknopf) => Math.min(Math.max(nachbarknopf.offsetHeight, NIEDRIGSTER_KNOPF_PX), HOECHSTER_KNOPF_BEI_STRIPE_PX);

function offenesFenster(ereignis) {
  let abgebrochen = false;
  let schliessbar = true;
  return {
    abgebrochen: () => abgebrochen,
    brichAb: () => {
      abgebrochen = true;
    },
    schliesseAlsGescheitert: () => {
      if (!schliessbar) return;
      schliessbar = false;
      ereignis.paymentFailed();
    },
    bestaetige: async (beiStripe, { mussNochGeschlossenWerden }) => {
      schliessbar = false;
      try {
        const ergebnis = await beiStripe(ereignis);
        schliessbar = mussNochGeschlossenWerden(ergebnis);
        return ergebnis;
      } catch (fehler) {
        schliessbar = true;
        throw fehler;
      }
    },
  };
}

export function zeigeApplePayKnopf({ erzeuge, art, nachbarknopf, auftragBeginntBei, beginne, fuehreAus, beiAbbruch, beiVeralteterBestaetigung, beiVerfuegbar }) {
  let offen = null;
  let laufend = null;
  let verworfen = false;

  const knopf = erzeuge({
    paymentMethods: { applePay: "always", amazonPay: "never", googlePay: "never", klarna: "never", link: "never", paypal: "never" },
    buttonType: { applePay: art },
    buttonHeight: hoeheWie(nachbarknopf),
  });
  knopf.on("availablepaymentmethodschange", ({ paymentMethods }) => {
    zeige(paymentMethods?.applePay?.available === true);
    if (istApplePayVerfuegbar()) beiVerfuegbar?.();
  });
  knopf.on("loaderror", ({ error }) => {
    console.error("[bezahlen]", error);
    zeige(false);
  });
  if (auftragBeginntBei === "click") {
    knopf.on("click", ({ resolve, reject }) => {
      const auftrag = beginne();
      if (!auftrag) {
        reject();
        return;
      }
      offen = auftrag;
      resolve();
    });
  }
  knopf.on("confirm", async (ereignis) => {
    const auftrag = auftragBeginntBei === "confirm" && !verworfen ? beginne() : offen;
    offen = null;
    const fenster = offenesFenster(ereignis);
    if (!auftrag) {
      fenster.schliesseAlsGescheitert();
      if (verworfen) beiVeralteterBestaetigung?.();
      return;
    }
    laufend = fenster;
    try {
      await fuehreAus(auftrag, fenster);
    } finally {
      fenster.schliesseAlsGescheitert();
      laufend = null;
    }
  });
  knopf.on("cancel", () => {
    laufend?.brichAb();
    if (!offen) return;
    offen = null;
    beiAbbruch?.();
  });
  knopf.mount(element("applePayKnopf"));

  return {
    fokussiere: () => knopf.focus(),
    verwirf() {
      verworfen = true;
      offen = null;
      laufend?.schliesseAlsGescheitert();
      zeige(false);
      knopf.destroy();
    },
  };
}
