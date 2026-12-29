const hinweisStaging = (gesagt: string): string => `You have already said: "${gesagt}" Carry on from there, in that language.`;

const hinweisProduktion = (gesagt: string): string =>
  [
    `The other party has already heard this greeting, spoken for you: "${gesagt}"`,
    `So never open with a greeting, their name or "this is Hermes", and do not give the reason for the call again. Start with the substance, for example "Two quick things: first, ...". If the greeting asked a question, respond to the answer.`,
    "If they stay silent after the greeting, go on yourself: tell them what your task says, or wait if the greeting asked a question.",
  ].join("\n");

export function begruessungHinweis({ umgebung, agentBegruesst, gesagt }: { umgebung: string | undefined; agentBegruesst: boolean; gesagt: string }): string {
  if (agentBegruesst) return "";
  return umgebung === "staging" ? hinweisStaging(gesagt) : hinweisProduktion(gesagt);
}
