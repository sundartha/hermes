import { ladeStripe } from "../../../lib/stripe-laden.js";

export async function bankGibtFrei(publishableKey, clientSecret) {
  try {
    const Stripe = await ladeStripe();
    const { error } = await Stripe(publishableKey).handleNextAction({ clientSecret });
    if (error) console.error("[bezahlen]", error);
    return !error;
  } catch (fehler) {
    console.error("[bezahlen]", fehler);
    return false;
  }
}
