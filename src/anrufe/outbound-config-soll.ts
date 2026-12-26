import { anfrage } from "../utils/eingang.ts";
import { elevenlabsConvai, elevenlabsNummernKonto, type ConvaiKonto } from "../elevenlabs/registry.ts";

export function makeElConfigRead(config: { voice: { elevenLabsOutbound: ConvaiKonto } }): {
  fetchPhoneNumber: (phoneNumberId: string, optionen?: { timeoutMs: number }) => ReturnType<ReturnType<typeof elevenlabsConvai>["fetchPhoneNumber"]>;
  listPhoneNumbers: () => ReturnType<ReturnType<typeof elevenlabsNummernKonto>["listPhoneNumbers"]>;
} {
  return {
    fetchPhoneNumber: (phoneNumberId: string, optionen?: { timeoutMs: number }) =>
      elevenlabsConvai().fetchPhoneNumber({ fetchImpl: anfrage, account: config.voice.elevenLabsOutbound, phoneNumberId, ...optionen }),
    listPhoneNumbers: () => elevenlabsNummernKonto().listPhoneNumbers({ fetchImpl: anfrage, account: config.voice.elevenLabsOutbound }),
  };
}
