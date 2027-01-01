import { config } from "../../../config.ts";
import { assertTelnyxOk } from "./errors.ts";
import { anfrage } from "../../../utils/eingang.ts";

const MESSAGES_PATH = "/v2/messages";
const SMS_SENDEN_FRIST_MS = 10_000;

export const telnyxMessaging = {
  async sendSms({ from, to, body }: { from: string; to: string; body: string }): Promise<void> {
    if (!config.telephony.telnyxApiKey) throw new Error("Telnyx sendSms: TELNYX_API_KEY fehlt");
    const res = await anfrage(config.telephony.telnyxApiBase + MESSAGES_PATH, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.telephony.telnyxApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to, text: body }),
      fristMs: SMS_SENDEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "sendSms", { attachStatus: true });
  },
};
