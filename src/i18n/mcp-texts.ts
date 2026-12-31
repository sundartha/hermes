import { PREISUEBERSICHT_URL } from "../begriffe/eingang.ts";
import { MCP_DENIAL_TEXTS } from "./mcp-denial-texts.ts";

function countedText(lang: string, singular: (count: number) => string, plural: (count: number) => string) {
  return (count: number) => (new Intl.PluralRules(lang).select(count) === "one" ? singular(count) : plural(count));
}

const minutes = countedText(
  "en",
  (count) => `${String(count)} minute`,
  (count) => `${String(count)} minutes`,
);

const areLeft = countedText(
  "en",
  (count) => `${String(count)} is left`,
  (count) => `${String(count)} are left`,
);

function joinWithAnd(items: string[], and: string) {
  const front = items.slice(0, -1);
  return front.length === 0 ? items.join("") : `${front.join(", ")} ${and} ${items.slice(-1).join()}`;
}

const ohneTarif = (folge: string, grund: string) =>
  `${folge}: this Hermes account has no active plan, and ${grund}. ` +
  `The plans are described at ${PREISUEBERSICHT_URL}`;

export const MCP_ERROR_CODE = Object.freeze({
  UPSTREAM_INVALID: "upstream_invalid",
  UPSTREAM_INCOMPLETE: "upstream_incomplete",
  UPSTREAM_UNREACHABLE: "upstream_unreachable",
  CALL_START_UNCONFIRMED: "call_start_unconfirmed",
  HOP_TIMEOUT: "hop_timeout",
  NO_TENANT_LINKED: "no_tenant_linked",
  NO_PLAN: "no_plan",
  DENIAL_UNKNOWN: "denial_unknown",
  NOT_FOUND: "not_found",
  NOT_PERMITTED: "not_permitted",
  REQUEST_REJECTED: "request_rejected",
  TOO_MANY_REQUESTS: "too_many_requests",
  FEEDBACK_LIMIT: "feedback_limit",
  CALL_START_REJECTED: "call_start_rejected",
  RESTRICTED_PAYMENT_CARD: "restricted_payment_card",
  RESTRICTED_GOVERNMENT_ID: "restricted_government_id",
  RESTRICTED_CREDENTIAL: "restricted_credential",
});

export const MCP_TEXTS = Object.freeze({
  en: Object.freeze({
    permissionLabels: Object.freeze({
      summaries: "Summaries",
      personalData: "PersonalData",
      bankData: "BankData",
    }),
    errors: Object.freeze({
      [MCP_ERROR_CODE.UPSTREAM_INVALID]:
        "The phone agent did not return a valid response. Please try again later.",
      [MCP_ERROR_CODE.UPSTREAM_INCOMPLETE]:
        "The phone agent returned an incomplete response. Please try again later.",
      [MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]:
        "The phone agent is currently unavailable. Please try again later.",
      [MCP_ERROR_CODE.CALL_START_UNCONFIRMED]:
        "Timed out while starting the call - the call may already be running. Do NOT call " +
        "place_call again blindly: check list_calls or get_call_status instead to see the " +
        "current state.",
      [MCP_ERROR_CODE.HOP_TIMEOUT]:
        "Timed out while waiting for a response - the action may have completed anyway. Please " +
        "check the current status instead of blindly retrying the action.",
      [MCP_ERROR_CODE.NO_TENANT_LINKED]:
        "You're connected, but this sign-in has no Hermes plan yet, so this tool is not available. " +
        "Already a Hermes customer? Don't buy again, sign in with the account you use for Hermes. " +
        `New here? The plans are described at ${PREISUEBERSICHT_URL} . If you decide on one, sign in on ` +
        "the website with the same email address before you pay, then this connection works without " +
        "reconnecting.",
      [MCP_ERROR_CODE.NO_PLAN]: ohneTarif("No call was placed", "outbound calls need one"),
      [MCP_ERROR_CODE.DENIAL_UNKNOWN]:
        "The call was refused by a safety or account check. No call was placed. Details are " +
        "shown in the Hermes dashboard.",
      [MCP_ERROR_CODE.NOT_FOUND]:
        "No call with this ID was found for your account. list_calls shows the recent calls.",
      [MCP_ERROR_CODE.NOT_PERMITTED]: "This action is not available for your Hermes account.",
      [MCP_ERROR_CODE.REQUEST_REJECTED]:
        "The request was rejected. Please check the input and try again.",
      [MCP_ERROR_CODE.TOO_MANY_REQUESTS]:
        "Too many requests in a short time. Please try again in a minute.",
      [MCP_ERROR_CODE.FEEDBACK_LIMIT]:
        "Not sent: a lot of feedback has already arrived today. Please try again tomorrow.",
      [MCP_ERROR_CODE.CALL_START_REJECTED]:
        "The call could not be started. Please check the status with list_calls before " +
        "calling again.",
      [MCP_ERROR_CODE.RESTRICTED_PAYMENT_CARD]: (field: string) =>
        `Not sent: the field ${field} contains what looks like a payment card number. ` +
        "Hermes does not accept payment card data - remove it and try again.",
      [MCP_ERROR_CODE.RESTRICTED_GOVERNMENT_ID]: (field: string) =>
        `Not sent: the field ${field} contains what looks like a government identifier ` +
        "(such as a social security, tax, or passport number). Hermes does not accept such " +
        "numbers - remove it and try again.",
      [MCP_ERROR_CODE.RESTRICTED_CREDENTIAL]: (field: string) =>
        `Not sent: the field ${field} contains what looks like a credential (password, PIN, ` +
        "one-time code, key, or token). Hermes does not accept credentials - remove it and " +
        "try again.",
    }),
    denials: MCP_DENIAL_TEXTS.en,
    noNumberWithoutPlan: ohneTarif("No phone number", "a phone number needs one"),
    emptyCalls: "No calls yet.",
    emptyInbox: "No new calls.",
    resultPending: "Result is still being evaluated",
    reached: "Reached",
    nextSteps: "Next steps",
    noNextSteps: "No next steps",
    callStillRunning: "Call is still running. Please poll get_call_status and try again later.",
    consultNotReleasedHint: (tore: string[]) =>
      `Note: the consult question to the principal is NOT released for this call (closed: ${tore.map((tor: string) => `[${tor}]`).join(", ")}). Hermes cannot ask the principal if a problem comes up during the call.`,
    consultPermissionHint:
      "Note: live questions during the call only reach this chat if the connector's tool " +
      "permission is granted.",
    callAlreadyRunningHint:
      "This call was already running - the running call is returned, no second call was started.",
    notEnoughMinutes: (planMinutesPerCallMinute: number, planMinutesLeft: number) =>
      `Each minute to this destination uses ${String(planMinutesPerCallMinute)} plan minutes, but only ${areLeft(planMinutesLeft)}. No call was placed. You can add call minutes in the Hermes dashboard under “Add minutes”.`,
    planMinutesHint: (planMinutesPerCallMinute: number, maxCallMinutes: number) =>
      `Each minute of this call uses ${minutes(planMinutesPerCallMinute)} of the user's plan, so it can last up to ${minutes(maxCallMinutes)}. Tell the user.`,
    consultAnswerAccepted: countedText(
      "en",
      (count: number) => `${String(count)} detail passed on to the call.`,
      (count: number) => `${String(count)} details passed on to the call.`,
    ),
    consultAckAccepted: "Consult acknowledged - the answer is expected next.",
    consultAnswerRejected:
      "Answer rejected (format or length). The question stays open - please answer more briefly.",
    consultNoLongerOpen: "This question is no longer open (already answered or the call ended).",
    emptyActionItems: "No open action items.",
    feedback: Object.freeze({
      received: "The Hermes team has received the feedback.",
      replyByEmail: "They may answer to the email address of the user's Hermes account.",
      noReply: "They cannot answer, because no email address was passed on.",
    }),
    appointmentPrefix: "(Appointment) ",
    agentStatus: Object.freeze({
      number: "Agent number",
      owner: "Owner",
      calls: "Calls so far",
      permissions: "Permissions",
      permissionItems: Object.freeze({
        summaries: "summaries",
        personalData: "personal data",
        bankData: "bank data",
      }),
      permissionsAllowed: (items: string[]) => `May share ${joinWithAnd(items, "and")}`,
      permissionsNone: "Shares no data",
      planUsage: (percent: number) => `Monthly usage: ${String(percent)}% of your included minutes`,
      planUsageUnknown: "Monthly usage: no plan quota on file",
    }),
  }),
});

export const STATUS_ANSICHT_TEXTE = Object.freeze({
  de: Object.freeze({
    permissionItems: Object.freeze({
      summaries: "Zusammenfassungen",
      personalData: "persönliche Daten",
      bankData: "Bankdaten",
    }),
    permissionsAllowed: (items: string[]) => `Darf ${joinWithAnd(items, "und")} weitergeben`,
    permissionsNone: "Gibt keine Daten weiter",
  }),
  en: Object.freeze({
    permissionItems: MCP_TEXTS.en.agentStatus.permissionItems,
    permissionsAllowed: MCP_TEXTS.en.agentStatus.permissionsAllowed,
    permissionsNone: MCP_TEXTS.en.agentStatus.permissionsNone,
  }),
  fr: Object.freeze({
    permissionItems: Object.freeze({
      summaries: "les résumés",
      personalData: "les données personnelles",
      bankData: "les données bancaires",
    }),
    permissionsAllowed: (items: string[]) => `Peut partager ${joinWithAnd(items, "et")}`,
    permissionsNone: "Ne partage aucune donnée",
  }),
});
