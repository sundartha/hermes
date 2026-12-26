import { buildHomeMarkdown } from "../lib/agent-docs.js";
import { planCheckoutUrl } from "../lib/routes.js";

export function GET() {
  return new Response(buildHomeMarkdown({ checkoutUrl: planCheckoutUrl }), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
}
