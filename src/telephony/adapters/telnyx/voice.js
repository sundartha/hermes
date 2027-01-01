import { z } from "zod";
import { config } from "../../../config.ts";
import { assertTelnyxOk } from "./errors.ts";
import { ANRUF_STEUERN_FRIST_MS } from "../../../begriffe/eingang.ts";
import { HTTP_NOT_FOUND, anfrage } from "../../../utils/eingang.ts";

const TEXML_BASE = "/v2/texml";
const CALL_CONTROL_BASE = "/v2/calls";
const FORM_HEADERS_TYPE = "application/x-www-form-urlencoded";
const JSON_HEADERS_TYPE = "application/json";
const HANGUP_ACTION = "hangup";
const PLAYBACK_START_ACTION = "playback_start";
const BRIDGE_ACTION = "bridge";
const CALL_ALREADY_ENDED_CODE = "90018";
const CALL_UNKNOWN_CODE = "90015";

const TEXML_STATUS_COMPLETED = "completed";
const TEXML_STATUS_LEBT = Object.freeze(["ringing", "in-progress"]);
const TEXML_STATUS_BEENDET = Object.freeze([TEXML_STATUS_COMPLETED, "failed", "busy", "no-answer", "canceled"]);
const REDIRECT_URL_METHOD = "POST";

const ATTACH_STATUS = { attachStatus: true };

const LEITUNG = z.object({
  data: z.unknown(),
  call_control_id: z.unknown(),
  is_alive: z.unknown(),
  status: z.unknown(),
  end_time: z.unknown(),
});
const RESSOURCE = LEITUNG.or(
  z
    .unknown()
    .refine((wert) => wert !== null, "Telnyx: Antwort ist JSON null")
    .transform(() => LEITUNG.parse({})),
);

function headers(contentType = FORM_HEADERS_TYPE) {
  return { Authorization: `Bearer ${config.telephony.telnyxApiKey}`, "Content-Type": contentType };
}

function logCallControlOk(op, status, ccidPresent) {
  console.log(`[telnyx/voice] ${op} ok status=${String(status)} ccid=${String(ccidPresent)}`);
}

async function parseTelnyxResource(res) {
  const json = await res.json().catch(() => ({}));
  const antwort = RESSOURCE.parse(json);
  return antwort.data ? RESSOURCE.parse(antwort.data) : antwort;
}

async function postCallControlAction(callControlId, { action, body, op }) {
  const res = await anfrage(
    `${config.telephony.telnyxApiBase}${CALL_CONTROL_BASE}/${callControlId}/actions/${action}`,
    {
      method: "POST",
      headers: headers(JSON_HEADERS_TYPE),
      body: JSON.stringify(body),
      fristMs: ANRUF_STEUERN_FRIST_MS,
    },
  );
  await assertTelnyxOk(res, op, ATTACH_STATUS);
  logCallControlOk(op, res.status, Boolean(callControlId));
}

function dialCallControlBody(wahl) {
  return {
    connection_id: wahl.connectionId,
    to: wahl.to,
    from: wahl.from,
    webhook_url: wahl.webhookUrl,
    time_limit_secs: wahl.timeLimitS,
    command_id: wahl.commandId,
    timeout_secs: wahl.timeoutS,
    link_to: wahl.linkTo,
    custom_headers: wahl.customHeaders,
    sip_auth_username: wahl.sipAuthUsername,
    sip_auth_password: wahl.sipAuthPassword,
    sip_transport_protocol: wahl.sipTransportProtocol,
  };
}

async function texmlAnfrage(callSid, { op, ...optionen }) {
  if (!config.telephony.telnyxApiKey) throw new Error(`Telnyx ${op}: TELNYX_API_KEY fehlt`);
  if (!config.telephony.telnyxAccountSid)
    throw new Error(`Telnyx ${op}: TELNYX_ACCOUNT_SID fehlt`);
  const res = await anfrage(
    `${config.telephony.telnyxApiBase}${TEXML_BASE}/Accounts/${config.telephony.telnyxAccountSid}/Calls/${callSid}`,
    { headers: headers(), fristMs: ANRUF_STEUERN_FRIST_MS, ...optionen },
  );
  await assertTelnyxOk(res, op, ATTACH_STATUS);
  return res;
}

const fehlerMerkmal = (err, name) => Reflect.get(Object(err), name);

const updateTexmlCall = (callSid, { form, op }) => texmlAnfrage(callSid, { op, method: "POST", body: form });

function standNachEnde(ende) {
  const endeMs = Date.parse(String(ende));
  return Number.isNaN(endeMs) ? { stand: "unbekannt" } : { stand: "beendet", endeUm: new Date(endeMs).toISOString() };
}

export const telnyxVoice = {
  async endCall(callSid) {
    try {
      await updateTexmlCall(callSid, {
        form: new URLSearchParams({ Status: TEXML_STATUS_COMPLETED }),
        op: "endCall",
      });
      return "angenommen";
    } catch (err) {
      if (fehlerMerkmal(err, "providerStatus") === HTTP_NOT_FOUND) return "unbekannt";
      throw err;
    }
  },

  async redirectCall(callSid, url) {
    if (!callSid) throw new Error("Telnyx redirectCall: callSid fehlt");
    await updateTexmlCall(callSid, {
      form: new URLSearchParams({ Url: url, Method: REDIRECT_URL_METHOD }),
      op: "redirectCall",
    });
  },

  async endCallViaCallControl(callControlId) {
    if (!config.telephony.telnyxApiKey)
      throw new Error("Telnyx endCallViaCallControl: TELNYX_API_KEY fehlt");
    if (!callControlId) throw new Error("Telnyx endCallViaCallControl: callControlId fehlt");
    try {
      await postCallControlAction(callControlId, {
        action: HANGUP_ACTION,
        body: {},
        op: "endCallViaCallControl",
      });
      return "angenommen";
    } catch (err) {
      const code = fehlerMerkmal(err, "providerCode");
      if (code === CALL_ALREADY_ENDED_CODE) return "beendet";
      if (code === CALL_UNKNOWN_CODE) return "unbekannt";
      throw err;
    }
  },

  async leitungsstand(callControlId) {
    if (!config.telephony.telnyxApiKey) throw new Error("Telnyx leitungsstand: TELNYX_API_KEY fehlt");
    const res = await anfrage(`${config.telephony.telnyxApiBase}${CALL_CONTROL_BASE}/${callControlId}`, {
      headers: headers(JSON_HEADERS_TYPE),
      fristMs: ANRUF_STEUERN_FRIST_MS,
    });
    try {
      await assertTelnyxOk(res, "leitungsstand", ATTACH_STATUS);
    } catch (err) {
      const code = fehlerMerkmal(err, "providerCode");
      if (code === CALL_ALREADY_ENDED_CODE || code === CALL_UNKNOWN_CODE) return { stand: "unbekannt" };
      throw err;
    }
    const { is_alive: lebt, end_time: ende } = await parseTelnyxResource(res);
    if (typeof lebt !== "boolean") throw new Error("Telnyx leitungsstand: Antwort ohne is_alive");
    return lebt ? { stand: "lebt" } : standNachEnde(ende);
  },

  async texmlStand(callSid) {
    let res;
    try {
      res = await texmlAnfrage(callSid, { op: "texmlStand" });
    } catch (err) {
      if (fehlerMerkmal(err, "providerStatus") === HTTP_NOT_FOUND) return { stand: "unbekannt" };
      throw err;
    }
    const { status: gemeldet, end_time: ende } = await parseTelnyxResource(res);
    if (TEXML_STATUS_LEBT.some((bekannt) => bekannt === gemeldet)) return { stand: "lebt" };
    const status = TEXML_STATUS_BEENDET.find((bekannt) => bekannt === gemeldet);
    if (status === undefined) throw new Error("Telnyx texmlStand: Antwort ohne bekannten Status");
    return { ...standNachEnde(ende), status };
  },

  async dialCallControl(wahl) {
    const res = await anfrage(`${config.telephony.telnyxApiBase}${CALL_CONTROL_BASE}`, {
      method: "POST",
      headers: headers(JSON_HEADERS_TYPE),
      body: JSON.stringify(dialCallControlBody(wahl)),
      fristMs: ANRUF_STEUERN_FRIST_MS,
    });
    await assertTelnyxOk(res, "dialCallControl", ATTACH_STATUS);
    const { call_control_id: callControlId } = await parseTelnyxResource(res);
    logCallControlOk("dialCallControl", res.status, Boolean(callControlId));
    return { callControlId };
  },

  async playbackStart(callControlId, { audioUrl }) {
    await postCallControlAction(callControlId, {
      action: PLAYBACK_START_ACTION,
      body: { audio_url: audioUrl },
      op: "playbackStart",
    });
  },

  async bridge(callControlId, { zielId }) {
    await postCallControlAction(callControlId, {
      action: BRIDGE_ACTION,
      body: { call_control_id: zielId },
      op: "bridge",
    });
  },
};
