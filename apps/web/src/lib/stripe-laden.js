const STRIPE_JS = "https://js.stripe.com/dahlia/stripe.js";

let geladen = null;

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
