export const STRIPE_JS = "https://js.stripe.com/dahlia/stripe.js";
const STRIPE_FRAME = "https://js.stripe.com/attrappe/zahlungsfeld.html";
const STRIPE_SESSION = "https://api.stripe.com/attrappe/sitzung";
const RECORD = "__stripeAttrappe";

function installStripe({ record, frameUrl, sessionUrl }) {
  const seen = { keys: [], clientSecrets: [], paymentElements: [], change: null };
  window[record] = seen;

  function makePaymentElement(options) {
    if (seen.paymentElements.length > 0) throw new Error("Stripe: es gibt schon ein Payment Element");
    seen.paymentElements.push(options ?? {});
    const frame = document.createElement("iframe");
    frame.title = "Stripe";
    frame.src = frameUrl;
    const element = {
      mount(target) {
        const place = typeof target === "string" ? document.querySelector(target) : target;
        if (!place?.isConnected) throw new Error("Stripe: der Platz für das Payment Element fehlt auf der Seite");
        place.replaceChildren(frame);
      },
      unmount: () => frame.remove(),
      destroy: () => frame.remove(),
      on: () => element,
      once: () => element,
      off: () => element,
    };
    return element;
  }

  function initCheckoutElementsSdk({ clientSecret }) {
    const handlers = [];
    let session = null;
    seen.change = (next) => {
      session = next;
      for (const handler of handlers) handler(session);
    };
    const loaded = Promise.resolve(clientSecret).then(async (secret) => {
      seen.clientSecrets.push(secret);
      session = await (await fetch(sessionUrl)).json();
    });
    return {
      on(event, handler) {
        if (event !== "change") throw new Error(`Stripe: unbekanntes Ereignis ${event}`);
        handlers.push(handler);
      },
      createPaymentElement: makePaymentElement,
      loadActions: () =>
        loaded.then(
          () => ({ type: "success", actions: { getSession: () => session } }),
          (error) => ({ type: "error", error: { message: error.message, code: null } }),
        ),
    };
  }

  window.Stripe = (key) => {
    if (typeof key !== "string" || !key.startsWith("pk_")) throw new Error("Stripe: kein veröffentlichbarer Schlüssel");
    seen.keys.push(key);
    return { initCheckoutElementsSdk };
  };
}

export function answerAsStripe({ url }, session) {
  const cors = { "Access-Control-Allow-Origin": "*" };
  switch (url) {
    case STRIPE_JS: {
      const setup = { record: RECORD, frameUrl: STRIPE_FRAME, sessionUrl: STRIPE_SESSION };
      return { headers: { ...cors, "Content-Type": "text/javascript; charset=utf-8" }, body: `(${installStripe})(${JSON.stringify(setup)});` };
    }
    case STRIPE_FRAME:
      return { headers: { "Content-Type": "text/html; charset=utf-8" }, body: "<!doctype html><title>Stripe</title><p>Payment Element</p>" };
    case STRIPE_SESSION:
      return { headers: { ...cors, "Content-Type": "application/json" }, body: JSON.stringify(session) };
    default:
      return null;
  }
}

export function seenByStripe(tab) {
  return tab.evaluate(`(({ keys, clientSecrets, paymentElements } = {}) => ({ keys, clientSecrets, paymentElements }))(window.${RECORD})`);
}

export function changeAtStripe(tab, session) {
  return tab.evaluate(`window.${RECORD}.change(${JSON.stringify(session)})`);
}

export function amount(text) {
  return { amount: text.replace(" ", "\u00a0"), minorUnitsAmount: Number(text.replace(/\D/g, "")) };
}

export function lineItem({ name, net, tax, gross, recurring = false }) {
  const none = amount("0,00 €");
  return {
    id: `li_${name}`,
    name,
    quantity: 1,
    unitAmount: net,
    subtotal: net,
    discount: none,
    taxExclusive: tax ?? none,
    taxInclusive: none,
    total: gross ?? net,
    recurring: recurring ? { interval: "month", intervalCount: 1, usageType: "licensed" } : null,
  };
}

export function stripeSession(lineItems, { total, subtotal = total }) {
  return {
    id: "cs_test_attrappe",
    currency: "eur",
    canConfirm: false,
    status: { type: "open" },
    email: null,
    lineItems,
    total: { subtotal, total },
  };
}
