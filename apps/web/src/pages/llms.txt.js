import { buildLlmsTxt } from "../lib/agent-docs.js";
import { planCheckoutUrl } from "../lib/routes.js";

export function GET() {
  return new Response(buildLlmsTxt({ checkoutUrl: planCheckoutUrl }), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
