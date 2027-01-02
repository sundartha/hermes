import type { renderDirectives } from "./adapters/telnyx/render.ts";
import { voiceRenderer } from "./registry.ts";

export function makeVoiceRender(): { render: (directives: Parameters<typeof renderDirectives>[0], provider: string | null | undefined) => ReturnType<typeof renderDirectives> } {
  const render = (directives: Parameters<typeof renderDirectives>[0], provider: string | null | undefined) => voiceRenderer(provider).renderDirectives(directives);
  return { render };
}
