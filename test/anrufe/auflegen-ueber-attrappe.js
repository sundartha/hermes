export function auflegenUeber(voiceControl) {
  return {
    legeAuf: async ({ call, leitung, weg }) => {
      const steuerung = voiceControl(call.provider);
      await (weg === "texml" ? steuerung.endCall(leitung) : steuerung.endCallViaCallControl(leitung));
    },
    bestaetige: async () => {},
    beiLeitungsende: () => {},
    meldeLeitungsende: async () => {},
    takt: async () => {},
  };
}
