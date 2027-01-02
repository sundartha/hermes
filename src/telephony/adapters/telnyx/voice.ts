import { z } from "zod";
import { config } from "../../../config.ts";
import { antwortJson, felder } from "./antwort.ts";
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

type Antwort = Awaited<ReturnType<typeof anfrage>>;
type Ende = { stand: "unbekannt" } | { stand: "beendet"; endeUm: string };

export interface Wahl {
  to: string | null;
  from: string | null;
  connectionId?: string | undefined;
  webhookUrl?: string | undefined;
  timeLimitS?: number | undefined;
  commandId?: string | undefined;
  timeoutS?: number | undefined;
  linkTo?: string | null | undefined;
  customHeaders?: { name: string; value: string | undefined }[] | undefined;
  sipAuthUsername?: string | undefined;
  sipAuthPassword?: string | undefined;
  sipTransportProtocol?: string | undefined;
}

interface TexmlAuftrag {
  op: string;
  method?: string;
  body?: URLSearchParams;
}

const RESSOURCE = felder({
  data: z.unknown(),
  call_control_id: z.string().optional().catch(undefined),
  is_alive: z.unknown(),
  status: z.unknown(),
  end_time: z.unknown(),
});

function headers(contentType = FORM_HEADERS_TYPE): Record<string, string> {
  return { Authorization: `Bearer ${config.telephony.telnyxApiKey}`, "Content-Type": contentType };
}

function logCallControlOk(op: string, status: number, ccidPresent: boolean): void {
  console.log(`[telnyx/voice] ${op} ok status=${String(status)} ccid=${String(ccidPresent)}`);
}

async function parseTelnyxResource(res: Antwort): Promise<z.infer<typeof RESSOURCE>> {
  const antwort = RESSOURCE.parse(await antwortJson(res));
  return antwort.data ? RESSOURCE.parse(antwort.data) : antwort;
}

async function postCallControlAction(
  callControlId: string | null | undefined,
  { action, body, op }: { action: string; body: object; op: string },
): Promise<void> {
  if (!callControlId) throw new Error(`Telnyx ${op}: callControlId fehlt`);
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
  logCallControlOk(op, res.status, true);
}

function dialCallControlBody(wahl: Wahl): object {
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

async function texmlAnfrage(callSid: string, { op, ...optionen }: TexmlAuftrag): Promise<Antwort> {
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

const fehlerMerkmal = (err: unknown, name: "providerStatus" | "providerCode"): unknown => Reflect.get(Object(err), name);

const updateTexmlCall = (callSid: string, { form, op }: { form: URLSearchParams; op: string }): Promise<Antwort> =>
  texmlAnfrage(callSid, { op, method: "POST", body: form });

function standNachEnde(ende: unknown): Ende {
  const endeMs = Date.parse(String(ende));
  return Number.isNaN(endeMs) ? { stand: "unbekannt" } : { stand: "beendet", endeUm: new Date(endeMs).toISOString() };
}

export const telnyxVoice = {
  async endCall(callSid: string): Promise<"angenommen" | "unbekannt"> {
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

  async redirectCall(callSid: string | null | undefined, url: string): Promise<void> {
    if (!callSid) throw new Error("Telnyx redirectCall: callSid fehlt");
    await updateTexmlCall(callSid, {
      form: new URLSearchParams({ Url: url, Method: REDIRECT_URL_METHOD }),
      op: "redirectCall",
    });
  },

  async endCallViaCallControl(callControlId: string): Promise<"angenommen" | "beendet" | "unbekannt"> {
    if (!config.telephony.telnyxApiKey)
      throw new Error("Telnyx endCallViaCallControl: TELNYX_API_KEY fehlt");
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

  async leitungsstand(callControlId: string): Promise<{ stand: "lebt" } | Ende> {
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

  async texmlStand(callSid: string): Promise<{ stand: "lebt" } | (Ende & { status?: string })> {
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

  async dialCallControl(wahl: Wahl): Promise<{ callControlId: string | undefined }> {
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

  async playbackStart(callControlId: string | null | undefined, { audioUrl }: { audioUrl: string }): Promise<void> {
    await postCallControlAction(callControlId, {
      action: PLAYBACK_START_ACTION,
      body: { audio_url: audioUrl },
      op: "playbackStart",
    });
  },

  async bridge(callControlId: string | null | undefined, { zielId }: { zielId: string | null | undefined }): Promise<void> {
    if (callControlId && !zielId) throw new Error("Telnyx bridge: zielId fehlt");
    await postCallControlAction(callControlId, {
      action: BRIDGE_ACTION,
      body: { call_control_id: zielId },
      op: "bridge",
    });
  },
};
