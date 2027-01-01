export const STRIPE_JS = "https://js.stripe.com/dahlia/stripe.js";
const STRIPE_FRAME = "https://js.stripe.com/attrappe/zahlungsfeld.html";
const APPLE_PAY_FRAME = "https://js.stripe.com/attrappe/apple-pay.html";
const STRIPE_SESSION = "https://api.stripe.com/attrappe/sitzung";
const STRIPE_PROMOTION = "https://api.stripe.com/attrappe/gutschein";
const RECORD = "__stripeAttrappe";
const LONGEST_NAME = 150;
const FOCUS_IS_REPORTED_LATE_MS = 100;
export const STRIPE_CONFIRMATION = "https://api.stripe.com/attrappe/bestaetigung";
export const PROMOTION_REFUSAL = "Stripe: this promotion code was refused.";
export const CARD_INCOMPLETE = "Die Kartennummer ist unvollständig.";
export const CARD_INCOMPLETE_IN = Object.freeze({ de: CARD_INCOMPLETE, en: "Your card number is incomplete." });

function stripeSessionActions({ seen, handlers, clientSecret, confirmationUrl, sessionUrl, promotionUrl, longestName, cardIncomplete }) {
  const sessionEnded = "Stripe: diese Sitzung ist beendet";
  let session = null;
  let totalWasRead = false;
  let individualName = null;
  let billingAddress = null;
  let promotionCode = null;

  function take(next) {
    const { amount: text, ...total } = next.total.total;
    Object.defineProperty(total, "amount", {
      enumerable: true,
      get() {
        totalWasRead = true;
        return text;
      },
    });
    session = { ...next, total: { ...next.total, total } };
  }
  const refuse = (message) => ({ type: "error", error: { message, code: null } });
  const isEnded = () => seen.endedSecrets.includes(clientSecret);
  function refusalOfPayment({ email, expressCheckoutConfirmEvent }) {
    if (isEnded()) return refuse(sessionEnded);
    if (!email) return refuse("Stripe: die E-Mail fehlt");
    return seen.cardComplete || expressCheckoutConfirmEvent ? null : refuse(cardIncomplete);
  }
  const readWithCode = async (url, code) => (await fetch(code === null ? url : `${url}?code=${encodeURIComponent(code)}`)).json();
  async function load() {
    const next = await readWithCode(sessionUrl, promotionCode);
    take(isEnded() ? { ...next, status: { type: "expired" } } : next);
  }
  const change = (next) => {
    take(next);
    for (const handler of handlers) handler(session);
  };
  async function usePromotionCode(code) {
    seen.promotionRequests.push(code);
    if (isEnded()) return refuse(sessionEnded);
    const { error, session: next } = await readWithCode(promotionUrl, code);
    if (error) return { type: "error", error };
    promotionCode = code;
    change(next);
    return { type: "success", session };
  }

  const actions = {
    applyPromotionCode: (code) => usePromotionCode(code),
    removePromotionCode: () => usePromotionCode(null),
    getSession: () => session,
    async validateElements() {
      if (seen.cardComplete) return { type: "success", session };
      const validationErrors = [{ message: cardIncomplete, element: "payment" }];
      return { type: "error", error: { code: "validation_error", message: cardIncomplete, validation_errors: validationErrors } };
    },
    async updateIndividualName(name) {
      if (!session.nameCollection) throw new Error("Stripe: name_collection.individual ist an dieser Sitzung nicht eingeschaltet");
      if (name?.length > longestName) throw new Error(`Stripe: der Name hat mehr als ${longestName} Zeichen`);
      if (isEnded()) return refuse(sessionEnded);
      individualName = name;
      return { type: "success", session };
    },
    async updateBillingAddress(address) {
      billingAddress = address;
      return { type: "error", error: { message: "Stripe: mit automatischer Steuer kommt die Adresse aus dem Payment Element", code: null } };
    },
    async runServerUpdate(update) {
      try {
        await update();
      } catch {
        seen.serverUpdates.push("error");
        return { type: "error", error: { message: "Stripe: die Aktualisierung über den Server ist gescheitert", code: null } };
      }
      await load();
      for (const handler of handlers) handler(session);
      seen.serverUpdates.push("success");
      return { type: "success", session };
    },
    async confirm(options = {}) {
      if (!totalWasRead) throw new Error("Stripe: total.total.amount wurde nicht gelesen");
      if (options.billingAddress && !options.billingAddress.address?.country) throw new Error("Stripe: billingAddress ohne address.country");
      const wallet = seen.applePay.paidWith(options, clientSecret);
      const refusal = refusalOfPayment(options);
      if (refusal) return refusal;
      seen.confirmations.push({
        email: options.email,
        name: individualName,
        billingAddress: options.billingAddress ?? billingAddress,
        total: session.total.total.amount,
        serverUpdates: [...seen.serverUpdates],
        ...(options.returnUrl && { returnUrl: options.returnUrl }),
        ...wallet,
      });
      seen.confirmedSecrets.push(clientSecret);
      await fetch(confirmationUrl, { method: "POST" });
      if (seen.declineMessage) return { type: "error", error: { message: seen.declineMessage, code: "paymentFailed", paymentFailed: { declineCode: "generic_decline" } } };
      const browserLeavesForReturnUrl = new Promise(() => {});
      return browserLeavesForReturnUrl;
    },
  };

  return { load, change, actions };
}

function applePaySheetOf() {
  const applePay = { paymentMethods: undefined, sheet: "closed", secret: null, confirmEvent: null, live: null, owner: null, reachable: true, awaitsSetup: false, closedByStripe: false };

  applePay.paidWith = ({ expressCheckoutConfirmEvent: event }, clientSecret) => {
    if (!event) return {};
    if (event !== applePay.confirmEvent || applePay.secret !== clientSecret) throw new Error("Stripe: expressCheckoutConfirmEvent gehört nicht zur offenen Bestätigung dieser Sitzung");
    return { paidWith: "apple_pay" };
  };
  applePay.announce = (paymentMethods) => {
    applePay.paymentMethods = paymentMethods;
    applePay.live?.report("availablepaymentmethodschange", { paymentMethods });
  };
  applePay.failToLoad = () => applePay.live?.report("loaderror", { error: { type: "api_connection_error", message: "Stripe: der Apple-Pay-Knopf lädt nicht" } });

  function answerToClick(button) {
    let answer = null;
    const decide = (next) => () => {
      if (answer) throw new Error("Stripe: die Antwort auf den Klick kam doppelt oder zu spät");
      answer = next;
    };
    button.report("click", { expressPaymentType: "apple_pay", resolve: decide("open"), reject: decide("rejected") });
    if (!answer) {
      answer = "zu spät";
      throw new Error("Stripe: resolve() oder reject() kam nicht sofort beim Klick");
    }
    return answer;
  }

  applePay.click = () => {
    const button = applePay.live;
    if (!button) throw new Error("Stripe: auf der Seite steht kein Apple-Pay-Knopf");
    const answer = button.opensWithoutAsking ? "open" : answerToClick(button);
    if (answer === "open") Object.assign(applePay, { sheet: "open", owner: button, secret: button.clientSecret, confirmEvent: null, reachable: true });
    return answer;
  };

  applePay.confirm = () => {
    if (applePay.sheet !== "open") throw new Error(`Stripe: in Apple Pay lässt sich nichts bestätigen, das Fenster ist „${applePay.sheet}“`);
    Object.assign(applePay, { sheet: "processing", awaitsSetup: true, closedByStripe: false });
    applePay.confirmEvent = {
      expressPaymentType: "apple_pay",
      paymentFailed() {
        if (applePay.closedByStripe) {
          Promise.reject(new Error("Stripe: Unexpected call to paymentFailed(), confirmSetup hat Apple Pay schon geschlossen"));
          return;
        }
        applePay.awaitsSetup = false;
        if (applePay.sheet === "processing" && applePay.reachable) applePay.sheet = "failed";
      },
    };
    applePay.owner.report("confirm", applePay.confirmEvent);
  };

  applePay.confirmsSetupOf = (element) => applePay.awaitsSetup && Boolean(element) && applePay.owner.element === element;
  applePay.closeAfterSetup = ({ failed }) => {
    Object.assign(applePay, { awaitsSetup: false, closedByStripe: true });
    if (applePay.sheet === "processing") applePay.sheet = failed ? "failed" : "done";
  };

  applePay.cancel = () => {
    if (!["open", "processing"].includes(applePay.sheet)) throw new Error(`Stripe: Apple Pay lässt sich nicht abbrechen, das Fenster ist „${applePay.sheet}“`);
    applePay.sheet = "cancelled";
    applePay.owner.report("cancel", {});
  };

  applePay.buttonStands = (button) => {
    applePay.live = button;
  };
  applePay.buttonIsGone = (button) => {
    if (applePay.owner === button && applePay.sheet === "processing") applePay.reachable = false;
    if (applePay.live === button) applePay.live = null;
  };
  return applePay;
}

function stripeExpressCheckout({ applePay, expressElements, frameUrl }) {
  const LOWEST_BUTTON_PX = 40;
  const HIGHEST_BUTTON_PX = 55;
  const DEFAULT_BUTTON_PX = 44;
  const SHADOW_BOTH_SIDES_PX = 8;

  function buttonFrame(buttonHeight) {
    if (!(buttonHeight >= LOWEST_BUTTON_PX && buttonHeight <= HIGHEST_BUTTON_PX)) throw new Error(`Stripe: buttonHeight muss zwischen ${LOWEST_BUTTON_PX} und ${HIGHEST_BUTTON_PX} liegen, nicht ${buttonHeight}`);
    const frame = document.createElement("iframe");
    frame.title = "Apple Pay";
    frame.src = frameUrl;
    Object.assign(frame.style, { border: "0", margin: "-4px", width: `calc(100% + ${SHADOW_BOTH_SIDES_PX}px)`, height: `${buttonHeight + SHADOW_BOTH_SIDES_PX}px` });
    return frame;
  }

  return function makeExpressCheckoutElement(options, { clientSecret, opensWithoutAsking, whenDestroyed = () => {} }) {
    const frame = buttonFrame(options?.buttonHeight ?? DEFAULT_BUTTON_PX);
    expressElements.push(options ?? {});
    let destroyed = false;
    const listeners = [];
    const listen = (event, handler) => {
      listeners.push({ event, handler });
      return element;
    };
    const button = {
      clientSecret,
      opensWithoutAsking,
      report(event, details) {
        for (const listener of listeners) if (listener.event === event) listener.handler(Object.assign(details, { elementType: "expressCheckout" }));
      },
    };
    frame.addEventListener("load", () => button.report("availablepaymentmethodschange", { paymentMethods: applePay.paymentMethods }));
    addEventListener("message", ({ source, data }) => {
      if (!frame.isConnected || source !== frame.contentWindow) return;
      if (data.fieldEvent === "click") applePay.click();
      else button.report(data.fieldEvent, {});
    });
    const leave = () => {
      frame.remove();
      applePay.buttonIsGone(button);
    };
    const element = {
      mount(target) {
        const place = typeof target === "string" ? document.querySelector(target) : target;
        if (!place?.isConnected) throw new Error("Stripe: der Platz für den Apple-Pay-Knopf fehlt auf der Seite");
        place.replaceChildren(frame);
        applePay.buttonStands(button);
      },
      unmount: leave,
      destroy() {
        if (destroyed) throw new Error("Stripe: This Element has already been destroyed.");
        destroyed = true;
        leave();
        whenDestroyed();
      },
      focus: () => frame.focus(),
      on: listen,
      once: listen,
      off: () => element,
      update: () => element,
    };
    button.element = element;
    return element;
  };
}

function stripeSetupActions({ seen, makePaymentElement, makeExpressCheckoutElement, cardIncompleteIn, locale: instanceLocale = "auto" }) {
  const fields = new WeakMap();
  const languageOf = (locale) => (locale === "auto" ? navigator.language : locale).split("-")[0];
  const cardIncomplete = cardIncompleteIn[languageOf(instanceLocale)];

  function elements({ clientSecret, appearance, fonts, locale = instanceLocale } = {}) {
    if (!/^seti_\w+_secret_\w+$/.test(clientSecret ?? "")) throw new Error("Stripe: für das Zahlungsfeld fehlt das client_secret der Einrichtung");
    seen.setupElements.push({ clientSecret, appearance, fonts, language: languageOf(locale) });
    function createExpressCheckout(options) {
      if (fields.get(group).express) throw new Error("Stripe: es gibt hier schon ein Express Checkout Element");
      fields.get(group).express = makeExpressCheckoutElement(options, { clientSecret, opensWithoutAsking: false });
      return fields.get(group).express;
    }
    const group = {
      create(type, options) {
        if (type === "expressCheckout") return createExpressCheckout(options);
        if (type !== "payment") throw new Error(`Stripe: das Element ${type} bildet die Attrappe nicht nach`);
        if (fields.get(group).element) throw new Error("Stripe: es gibt hier schon ein Payment Element");
        fields.get(group).element = makePaymentElement(options);
        return fields.get(group).element;
      },
      getElement: () => fields.get(group).element ?? null,
      submit: async () => (seen.cardComplete ? {} : { error: { type: "validation_error", message: cardIncomplete } }),
    };
    fields.set(group, { clientSecret });
    return group;
  }

  function leaveFor(returnUrl, clientSecret, redirectStatus) {
    const target = new URL(returnUrl);
    target.searchParams.set("setup_intent", clientSecret.split("_secret_")[0]);
    target.searchParams.set("setup_intent_client_secret", clientSecret);
    target.searchParams.set("redirect_status", redirectStatus);
    location.assign(target);
    return new Promise(() => {});
  }

  function secretOfVisibleField(group) {
    const { element, clientSecret } = fields.get(group) ?? {};
    if (!element?.isMounted()) throw new Error("Stripe: confirmSetup braucht elements mit einem sichtbaren Payment Element");
    return clientSecret;
  }

  function refusalOfSetup(withApplePay) {
    if (!withApplePay && !seen.cardComplete) return { type: "validation_error", message: cardIncomplete };
    return seen.declineMessage ? { type: "card_error", code: "card_declined", message: seen.declineMessage } : null;
  }

  async function answerToSetup(withApplePay) {
    seen.setupsPaidWith.push(withApplePay ? "apple_pay" : "card");
    await seen.setupAnswer?.promise;
    const error = refusalOfSetup(withApplePay);
    if (withApplePay) seen.applePay.closeAfterSetup({ failed: Boolean(error) });
    return error;
  }

  async function confirmSetup({ elements: group, confirmParams, redirect = "always" }) {
    const clientSecret = secretOfVisibleField(group);
    const returnUrl = confirmParams?.return_url ?? "";
    if (!URL.canParse(returnUrl)) throw new Error("Stripe: confirmParams.return_url fehlt oder ist keine vollständige Adresse");
    if (seen.setupBreaksWith) throw new Error(seen.setupBreaksWith);
    seen.setupConfirmations.push(clientSecret);
    const error = await answerToSetup(seen.applePay.confirmsSetupOf(fields.get(group).express));
    if (error) return { error };
    if (seen.redirectStatus || redirect !== "if_required") return leaveFor(returnUrl, clientSecret, seen.redirectStatus ?? "succeeded");
    return { setupIntent: { id: clientSecret.split("_secret_")[0], status: "succeeded" } };
  }

  return { elements, confirmSetup };
}

function installStripe({ record, frameUrl, applePayFrameUrl, confirmationUrl, sessionUrl, promotionUrl, longestName, cardIncomplete, cardIncompleteIn }) {
  const seen = { keys: [], clientSecrets: [], elementsOptions: [], paymentElements: [], expressElements: [], refusesNextExpressElement: false, applePay: applePaySheetOf(), confirmations: [], confirmedSecrets: [], endedSecrets: [], serverUpdates: [], promotionRequests: [], approvals: [], setupElements: [], setupConfirmations: [], setupsPaidWith: [], setupAnswer: null, setupBreaksWith: null, redirectStatus: null, finishApproval: null, cardComplete: true, declineMessage: null, change: null, failToLoad: null };
  window[record] = seen;
  const makeExpressCheckoutElement = stripeExpressCheckout({ applePay: seen.applePay, expressElements: seen.expressElements, frameUrl: applePayFrameUrl });

  function makePaymentElement(options) {
    seen.paymentElements.push(options ?? {});
    const listeners = [];
    const listen = (event, handler) => {
      listeners.push({ event, handler });
      return element;
    };
    const report = (event, details) => {
      for (const listener of listeners) if (listener.event === event) listener.handler({ elementType: "payment", ...details });
    };
    seen.failToLoad = () => report("loaderror", { error: { type: "api_connection_error", message: "Stripe: das Zahlungsfeld lädt nicht" } });
    const frame = document.createElement("iframe");
    frame.title = "Stripe";
    frame.src = frameUrl;
    frame.style.margin = "-4px";
    frame.style.width = "calc(100% + 8px)";
    addEventListener("message", ({ source, data }) => {
      if (frame.isConnected && source === frame.contentWindow) report(data.fieldEvent);
    });
    const element = {
      mount(target) {
        const place = typeof target === "string" ? document.querySelector(target) : target;
        if (!place?.isConnected) throw new Error("Stripe: der Platz für das Payment Element fehlt auf der Seite");
        place.replaceChildren(frame);
      },
      unmount: () => frame.remove(),
      destroy: () => frame.remove(),
      focus: () => frame.focus(),
      isMounted: () => frame.isConnected,
      on: listen,
      once: listen,
      off: () => element,
    };
    return element;
  }

  function initCheckoutElementsSdk({ clientSecret, elementsOptions = {} }) {
    seen.elementsOptions.push(elementsOptions);
    const handlers = [];
    let hasPaymentElement = false;
    let hasExpressCheckoutElement = false;
    const { load, change, actions } = stripeSessionActions({ seen, handlers, clientSecret, confirmationUrl, sessionUrl, promotionUrl, longestName, cardIncomplete });
    seen.change = change;
    const loaded = Promise.resolve(clientSecret).then(async (secret) => {
      seen.clientSecrets.push(secret);
      await load();
    });

    return {
      on(event, handler) {
        if (event !== "change") throw new Error(`Stripe: unbekanntes Ereignis ${event}`);
        handlers.push(handler);
      },
      createPaymentElement(options) {
        if (hasPaymentElement) throw new Error("Stripe: es gibt an dieser Sitzung schon ein Payment Element");
        hasPaymentElement = true;
        return makePaymentElement(options);
      },
      createExpressCheckoutElement(options) {
        if (hasExpressCheckoutElement) throw new Error("Stripe: es gibt an dieser Sitzung schon ein Express Checkout Element");
        if (seen.refusesNextExpressElement) {
          seen.refusesNextExpressElement = false;
          throw new Error("Stripe: das Express Checkout Element lässt sich nicht anlegen");
        }
        hasExpressCheckoutElement = true;
        return makeExpressCheckoutElement(options, {
          clientSecret,
          opensWithoutAsking: true,
          whenDestroyed: () => {
            hasExpressCheckoutElement = false;
          },
        });
      },
      loadActions: () =>
        loaded.then(
          () => ({ type: "success", actions }),
          (error) => ({ type: "error", error: { message: error.message, code: null } }),
        ),
    };
  }

  async function handleNextAction({ clientSecret } = {}) {
    if (!/^pi_\w+_secret_\w+$/.test(clientSecret ?? "")) throw new Error("Stripe: für die Freigabe fehlt das client_secret der Zahlung");
    seen.approvals.push(clientSecret);
    const approved = await new Promise((resolve) => {
      seen.finishApproval = resolve;
    });
    if (approved) return { paymentIntent: { status: "succeeded" } };
    return { error: { type: "invalid_request_error", code: "payment_intent_authentication_failure", message: "Stripe: die Bank hat nicht freigegeben" } };
  }

  window.Stripe = (key, { locale } = {}) => {
    if (typeof key !== "string" || !key.startsWith("pk_")) throw new Error("Stripe: kein veröffentlichbarer Schlüssel");
    seen.keys.push(key);
    return { initCheckoutElementsSdk, handleNextAction, ...stripeSetupActions({ seen, makePaymentElement, makeExpressCheckoutElement, cardIncompleteIn, locale }) };
  };
}

function reportFocus(lateMs) {
  const input = document.querySelector("input");
  for (const type of ["focus", "blur"]) {
    input.addEventListener(type, () => setTimeout(() => parent.postMessage({ fieldEvent: type }, "*"), lateMs));
  }
  addEventListener("focus", () => input.focus());
}
const PAYMENT_FIELD = `<!doctype html><title>Stripe</title><style>input { position: fixed; inset: 0; width: 100%; }</style><input aria-label="Kartennummer"><script>(${reportFocus})(${FOCUS_IS_REPORTED_LATE_MS})</script>`;

function reportButton() {
  const button = document.querySelector("button");
  for (const type of ["click", "focus", "blur"]) button.addEventListener(type, () => parent.postMessage({ fieldEvent: type }, "*"));
  addEventListener("focus", () => button.focus());
}
const APPLE_PAY_BUTTON = `<!doctype html><title>Apple Pay</title><style>button { position: fixed; inset: 4px; border: 0; background: #000; color: #fff; forced-color-adjust: none; }</style><button>Apple Pay</button><script>(${reportButton})()</script>`;

const CORS = { "Access-Control-Allow-Origin": "*" };
const asJson = (value) => ({ headers: { ...CORS, "Content-Type": "application/json" }, body: JSON.stringify(value) });
export const promotionAccepted = (session) => asJson({ session });
export const promotionRefused = (code) => asJson({ error: { code, message: PROMOTION_REFUSAL } });

function answerWithSession({ session, code, promotionCodes = {} }) {
  return asJson(promotionCodes[code?.toUpperCase()] ?? session);
}

function answerToPromotion({ session, code, promotionCodes = {}, promotionReply }) {
  if (promotionReply) return promotionReply;
  const next = code === null ? session : promotionCodes[code.toUpperCase()];
  return next ? promotionAccepted(next) : promotionRefused("invalidCode");
}

const STRIPE_SETUP = { record: RECORD, frameUrl: STRIPE_FRAME, applePayFrameUrl: APPLE_PAY_FRAME, confirmationUrl: STRIPE_CONFIRMATION, sessionUrl: STRIPE_SESSION, promotionUrl: STRIPE_PROMOTION, longestName: LONGEST_NAME, cardIncomplete: CARD_INCOMPLETE, cardIncompleteIn: CARD_INCOMPLETE_IN };
const STRIPE_ANSWERS = {
  [STRIPE_JS]: () => ({
    headers: { ...CORS, "Content-Type": "text/javascript; charset=utf-8" },
    body: `(() => { ${stripeSessionActions}\n${applePaySheetOf}\n${stripeExpressCheckout}\n${stripeSetupActions}\n(${installStripe})(${JSON.stringify(STRIPE_SETUP)}); })();`,
  }),
  [STRIPE_FRAME]: () => ({ headers: { "Content-Type": "text/html; charset=utf-8" }, body: PAYMENT_FIELD }),
  [APPLE_PAY_FRAME]: () => ({ headers: { "Content-Type": "text/html; charset=utf-8" }, body: APPLE_PAY_BUTTON }),
  [STRIPE_SESSION]: answerWithSession,
  [STRIPE_PROMOTION]: answerToPromotion,
  [STRIPE_CONFIRMATION]: ({ confirmationReply }) => confirmationReply ?? { headers: CORS },
};

export function answerAsStripe({ url }, session, promotion) {
  const { origin, pathname, searchParams } = new URL(url);
  return STRIPE_ANSWERS[`${origin}${pathname}`]?.({ ...promotion, session, code: searchParams.get("code") }) ?? null;
}

export function seenByStripe(tab) {
  return tab.evaluate(
    `(({ keys, clientSecrets, elementsOptions, paymentElements, expressElements, confirmations, confirmedSecrets, serverUpdates, promotionRequests, approvals, setupElements, setupConfirmations, setupsPaidWith } = {}) => ({ keys, clientSecrets, elementsOptions, paymentElements, expressElements, confirmations, confirmedSecrets, serverUpdates, promotionRequests, approvals, setupElements, setupConfirmations, setupsPaidWith }))(window.${RECORD})`,
  );
}

const APPLE_PAY = `window.${RECORD}.applePay`;
export const APPLE_PAY_BUTTONS = `[...document.querySelectorAll("iframe")].filter(({ src }) => src === ${JSON.stringify(APPLE_PAY_FRAME)})`;

export function applePayAtStripe(tab, { available }) {
  const paymentMethods = { applePay: { available } };
  return tab.evaluate(`${APPLE_PAY}.announce(${JSON.stringify(paymentMethods)})`);
}

export function noExpressPaymentAtStripe(tab) {
  return tab.evaluate(`${APPLE_PAY}.announce(undefined)`);
}

export function failApplePayButton(tab) {
  return tab.evaluate(`${APPLE_PAY}.failToLoad()`);
}

export function refuseNextApplePayButton(tab) {
  return tab.evaluate(`void (window.${RECORD}.refusesNextExpressElement = true)`);
}

export function clickApplePay(tab) {
  return tab.evaluate(`${APPLE_PAY}.click()`);
}

export function confirmInApplePay(tab) {
  return tab.evaluate(`${APPLE_PAY}.confirm()`);
}

export function cancelApplePay(tab) {
  return tab.evaluate(`${APPLE_PAY}.cancel()`);
}

export function applePaySheet(tab) {
  return tab.evaluate(`${APPLE_PAY}.sheet`);
}

export async function applePaySheetIs(tab, state) {
  await tab.until(`Das Apple-Pay-Fenster ist „${state}“`, `${APPLE_PAY}.sheet === ${JSON.stringify(state)}`);
}

export function cardAtStripe(tab, { complete }) {
  return tab.evaluate(`void (window.${RECORD}.cardComplete = ${JSON.stringify(complete)})`);
}

export function declineAtStripe(tab, message) {
  return tab.evaluate(`void (window.${RECORD}.declineMessage = ${JSON.stringify(message)})`);
}

export function redirectAtStripe(tab, redirectStatus) {
  return tab.evaluate(`void (window.${RECORD}.redirectStatus = ${JSON.stringify(redirectStatus)})`);
}

export function holdSetupAtStripe(tab) {
  return tab.evaluate(`void (window.${RECORD}.setupAnswer = Promise.withResolvers())`);
}

export function answerSetupAtStripe(tab) {
  return tab.evaluate(`void window.${RECORD}.setupAnswer.resolve()`);
}

export function breakSetupAtStripe(tab, message) {
  return tab.evaluate(`void (window.${RECORD}.setupBreaksWith = ${JSON.stringify(message)})`);
}

export async function bankAsksForApproval(tab, times = 1) {
  await tab.until("Die Freigabe der Bank ist offen", `window.${RECORD}.approvals.length === ${times} && window.${RECORD}.finishApproval !== null`);
  return (await seenByStripe(tab)).approvals;
}

export function finishApproval(tab, { approved }) {
  return tab.evaluate(`void window.${RECORD}.finishApproval(${JSON.stringify(approved)})`);
}

export function endSessionAtStripe(tab) {
  return tab.evaluate(`void window.${RECORD}.endedSecrets.push(...window.${RECORD}.clientSecrets)`);
}

export function failPaymentField(tab) {
  return tab.evaluate(`window.${RECORD}.failToLoad()`);
}

export function changeAtStripe(tab, session) {
  return tab.evaluate(`window.${RECORD}.change(${JSON.stringify(session)})`);
}

export function amount(text) {
  return { amount: text.replace(" ", "\u00a0"), minorUnitsAmount: Number(text.replace(/\D/g, "")) };
}

const NO_AMOUNT = amount("0,00 €");
export const TAX_NEEDS_ADDRESS = "requires_billing_address";
export const TAX_READY = "ready";

export function discountAmount(value, recurring) {
  return { ...value, displayName: "Gutschein von König Midas", promotionCode: "MIDAS", recurring, percentOff: null };
}

const amountOff = (discount) => (discount ? { amount: discount.amount, minorUnitsAmount: discount.minorUnitsAmount } : NO_AMOUNT);

export function lineItem({ name, net, tax, gross, discount = null, recurring = false }) {
  return {
    id: `li_${name}`,
    name,
    quantity: 1,
    unitAmount: net,
    subtotal: net,
    discount: amountOff(discount),
    discountAmounts: discount && [discount],
    taxExclusive: tax ?? NO_AMOUNT,
    taxInclusive: NO_AMOUNT,
    total: gross ?? net,
    recurring: recurring ? { interval: "month", intervalCount: 1, usageType: "licensed" } : null,
  };
}

function monthlyBilling(lineItems, dueNext) {
  const monthly = lineItems.find((item) => item.recurring);
  if (!monthly) return null;
  const { interval, intervalCount } = monthly.recurring;
  return { interval, intervalCount, dueNext: { total: dueNext ?? monthly.total }, trial: null };
}

export function stripeSession(lineItems, { total, subtotal = total, discount = null, dueNext, taxStatus = TAX_NEEDS_ADDRESS, taxExclusive = NO_AMOUNT, taxInclusive = NO_AMOUNT }) {
  return {
    id: "cs_test_attrappe",
    currency: "eur",
    canConfirm: false,
    status: { type: "open" },
    email: null,
    nameCollection: { individualName: null, businessName: null },
    lineItems,
    discountAmounts: discount && [discount],
    recurring: monthlyBilling(lineItems, dueNext),
    tax: { status: taxStatus },
    total: { subtotal, discount: amountOff(discount), taxExclusive, taxInclusive, total },
  };
}
