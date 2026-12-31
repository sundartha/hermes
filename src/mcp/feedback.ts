import { FEEDBACK_PATH } from "../begriffe/eingang.ts";
import { MCP_ERROR_CODE, MCP_TEXTS } from "../i18n/eingang.ts";
import { SEND_FEEDBACK_DESCRIPTION } from "./beschreibungen.ts";
import { rejectRestrictedData } from "./eingabe.ts";
import { feld, ToolError } from "./fehler.ts";
import { requireFields } from "./gateway.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { SEND_FEEDBACK_OUTPUT, sendFeedbackInputSchema } from "./schemata.ts";

const NICHT_EINGERICHTET_STATUS = 404;
const GRENZE_ERREICHT_STATUS = 429;

interface FeedbackArgumente {
  feedback: string;
  language: string;
  reply_by_email?: boolean;
}

interface Eingang {
  received: boolean;
  reply_by_email: boolean;
}

interface Ablage {
  call: (method: string, path: string, body: FeedbackArgumente) => Promise<Eingang>;
  uiTool: (name: string, config: Record<string, unknown>, handler: (args: FeedbackArgumente) => Promise<unknown>) => void;
}

function alsFeedbackFehler(err: unknown): unknown {
  const status = feld(err, "httpStatus");
  if (status === GRENZE_ERREICHT_STATUS) return new ToolError(MCP_ERROR_CODE.FEEDBACK_LIMIT);
  if (status === NICHT_EINGERICHTET_STATUS) return new ToolError(MCP_ERROR_CODE.UPSTREAM_UNREACHABLE);
  return err;
}

export function registerSendFeedback({ call, uiTool }: Ablage): void {
  uiTool(
    "send_feedback",
    {
      description: SEND_FEEDBACK_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.send_feedback,
      inputSchema: sendFeedbackInputSchema(),
      outputSchema: SEND_FEEDBACK_OUTPUT,
    },
    async (args) => {
      rejectRestrictedData(args, ["language"]);
      const eingang = await call("POST", FEEDBACK_PATH, args).catch((err: unknown) => {
        throw alsFeedbackFehler(err);
      });
      requireFields(eingang, { received: "boolean", reply_by_email: "boolean" });
      const { received, reply_by_email: antwortMoeglich } = eingang;
      const texte = MCP_TEXTS.en.feedback;
      return {
        content: [{ type: "text", text: `${texte.received} ${antwortMoeglich ? texte.replyByEmail : texte.noReply}` }],
        structuredContent: { received, reply_by_email: antwortMoeglich },
      };
    },
  );
}
