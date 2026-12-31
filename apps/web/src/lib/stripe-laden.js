const STRIPE_JS = "https://js.stripe.com/dahlia/stripe.js";

const SCHRIFT = "/assets/fonts/V8mDoQDjQSkFtoMM3T6r8E7mPbF4C_k3HqU.woff2";
const SCHRIFTSTAERKEN = ["400", "500", "600"];

export const ZAHLUNGSFELD_OPTIONEN = {
  wallets: { applePay: "never", googlePay: "never", link: "never" },
  fields: { card: { billingDetails: { name: "always" } } },
};

let geladen = null;

export function stripeAussehen() {
  const stil = getComputedStyle(document.documentElement);
  const wert = (name) => stil.getPropertyValue(name).trim();
  const src = `url(${new URL(SCHRIFT, location.origin)})`;
  return {
    appearance: {
      variables: {
        colorText: wert("--tinte"),
        colorBackground: wert("--papier"),
        colorPrimary: wert("--aubergine"),
        colorDanger: wert("--rot"),
        fontFamily: wert("--sans"),
        borderRadius: "2px",
      },
    },
    fonts: SCHRIFTSTAERKEN.map((weight) => ({ family: "Space Grotesk", src, weight })),
  };
}

export function ladeStripe() {
  geladen ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = STRIPE_JS;
    script.addEventListener("load", () => resolve(window.Stripe));
    script.addEventListener("error", () => {
      script.remove();
      geladen = null;
      reject(new Error("Stripe.js lädt nicht"));
    });
    document.head.append(script);
  });
  return geladen;
}
