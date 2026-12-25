export function auflegenUeber(voiceControl) {
  return {
    legeAuf: async ({ call, leitung }) => {
      await voiceControl(call.provider).endCallViaCallControl(leitung);
    },
    endeUeberSid: (provider, sid) => voiceControl(provider).endCall(sid),
    bestaetige: async () => {},
    takt: async () => {},
  };
}
