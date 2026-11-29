import type { renderDirectives } from "./adapters/telnyx/render.ts";
import { voiceRenderer } from "./registry.ts";

export function makeVoiceRender() {
  const render = (directives: Parameters<typeof renderDirectives>[0], provider: string) => voiceRenderer(provider).renderDirectives(directives);
  return { render };
}
