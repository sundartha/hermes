import { UI_MIME, UI_META_KEY, makeUiRenderer } from "../contract.ts";

export const mcpNativeRenderer = makeUiRenderer({
  mimeType: UI_MIME,
  metaKey: UI_META_KEY,
  buildMeta: (uri: string) => ({ resourceUri: uri }),
});
