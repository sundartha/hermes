import { PLAN_CATALOG, SETUP_FEE_CENTS, formatPlanPrice } from "./plans.js";

export const SITE_URL = "https://sundartha.com";
export const MCP_URL = "https://app.sundartha.com/mcp";
export const SERVER_NAME = "hermes";
export const MCP_CMD = `claude mcp add --transport http ${SERVER_NAME} ${MCP_URL}`;
export const CODEX_CMD = `codex mcp add ${SERVER_NAME} --url ${MCP_URL}`;
export const CODEX_LOGIN_CMD = `codex mcp login ${SERVER_NAME}`;
export const AGENT_GUIDE = "sundartha.com/agents.md";
export const AGENT_GUIDE_URL = `https://${AGENT_GUIDE}`;
export const AGENT_LINE = {
  en: "Set up Hermes by Sundartha for me:",
  de: "Richte Hermes by Sundartha für mich ein:",
};
export const AGENT_PROMPT = `${AGENT_LINE.en} ${AGENT_GUIDE_URL}`;
export const CONTACT_EMAIL = "kontakt@sundartha.com";

export const SKILL_NAME = "hermes-by-sundartha";
export const SKILL_CMD = `npx skills add ${SITE_URL}`;

const CURSOR_CONFIG = { url: MCP_URL };
const VSCODE_CONFIG = { name: SERVER_NAME, type: "http", url: MCP_URL };
export const CURSOR_INSTALL_URL = `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${btoa(JSON.stringify(CURSOR_CONFIG))}`;
export const VSCODE_INSTALL_URL = `vscode:mcp/install?${encodeURIComponent(JSON.stringify(VSCODE_CONFIG))}`;

export const CLAUDE_CONNECTOR_NAME = "Hermes";
const CLAUDE_CONNECT_QUERY = `modal=add-custom-connector&connectorName=${encodeURIComponent(CLAUDE_CONNECTOR_NAME)}&connectorUrl=${encodeURIComponent(MCP_URL)}`;
export const CLAUDE_CONNECT_URL = `https://claude.ai/customize/connectors?${CLAUDE_CONNECT_QUERY}`;
const CHATGPT_KEINE_APP_UEBERGABE = "#no_universal_links";
export const CHATGPT_PLUGINS_URL = `https://chatgpt.com/plugins${CHATGPT_KEINE_APP_UEBERGABE}`;

export const CHATGPT_VERBINDUNG = {
  adresse: MCP_URL,
  oeffnen: CHATGPT_PLUGINS_URL,
  schritte: [
    {
      en: "In ChatGPT, choose “Add”, then “Add custom MCP server”.",
      de: "In ChatGPT auf „Hinzufügen“, dann „Benutzerdefinierten MCP-Server hinzufügen“.",
    },
    {
      en: "Enter “Hermes” as the name and paste the address into “Server URL”.",
      de: "„Hermes“ als Namen eintragen und die Adresse bei „Server-URL“ einfügen.",
      wennKopiert: {
        en: "Enter “Hermes” as the name and paste the address into “Server URL”. It is already copied.",
        de: "„Hermes“ als Namen eintragen und die Adresse bei „Server-URL“ einfügen, sie ist schon kopiert.",
      },
    },
    {
      en: "Tick the risk notice, confirm and sign in with your Hermes account.",
      de: "Den Risikohinweis ankreuzen, bestätigen und mit deinem Hermes-Konto anmelden.",
    },
  ],
};

const SUMMARY =
  "Hermes gives your AI assistant a phone number of its own. In both plans it places outgoing calls on the user's behalf, answers incoming calls and reports back what came of them. " +
  `One remote MCP server (Streamable HTTP, OAuth 2.1): ${MCP_URL}`;

const LEGAL_LINKS = [
  ["Privacy policy (German, binding)", "/datenschutz"],
  ["Privacy policy (English translation)", "/legal/privacy"],
  ["Imprint (German)", "/impressum"],
  ["Imprint (English translation)", "/legal/imprint"],
  ["Terms (German, binding)", "/agb"],
  ["Terms (English translation)", "/legal/terms"],
  ["Cancel contracts", "/kuendigen"],
  ["Support", "/support"],
];

const SETUP_FEE = `one-time setup fee of ${formatPlanPrice(SETUP_FEE_CENTS, "eur", "en")}`;
const OUT_OF_MINUTES = "When the minutes are used up, Hermes stops making and answering calls until they renew. There is never an automatic surcharge.";

function planFacts(checkoutUrl) {
  return PLAN_CATALOG.map((plan) => ({
    name: plan.name,
    price: formatPlanPrice(plan.amountCents, plan.currency, "en"),
    minutes: plan.includedMinutes,
    url: checkoutUrl(plan.slug),
  }));
}

function pricingTable(checkoutUrl) {
  const rows = planFacts(checkoutUrl).map(
    (plan) =>
      `| ${plan.name} | ${plan.price} / month | ${plan.minutes} minutes of calls per month | [Choose ${plan.name}](${plan.url}) |`,
  );
  return ["| Plan | Price | Included | Checkout |", "|---|---|---|---|", ...rows].join("\n");
}

function linkList(links) {
  return links.map(([label, path]) => `- [${label}](${SITE_URL}${path})`).join("\n");
}

function installSection() {
  return `More clients:

- Cursor: [Add to Cursor](${CURSOR_INSTALL_URL}) (one click), or add \`"${SERVER_NAME}": { "url": "${MCP_URL}" }\` under \`mcpServers\` in \`mcp.json\`.
- VS Code: [Install in VS Code](${VSCODE_INSTALL_URL}) (one click), or add \`"${SERVER_NAME}": { "type": "http", "url": "${MCP_URL}" }\` under \`servers\` in \`.vscode/mcp.json\`.
- Codex: \`${CODEX_CMD}\`, then \`${CODEX_LOGIN_CMD}\`.
- Agent Skill (Claude Code, Codex, Cursor, OpenClaw and other agents): \`${SKILL_CMD}\` installs the skill \`${SKILL_NAME}\`.`;
}

export function buildHomeMarkdown({ checkoutUrl }) {
  return `# Hermes by Sundartha: give your AI a phone number

> Hermes gives your AI assistant a phone number of its own. It makes calls on your behalf, answers your calls and tells you afterwards what came of them.

This is the Markdown version of ${SITE_URL}/ for AI agents. The page itself switches between English and German.

## How it works

Hermes is a tool your assistant uses on its own.

1. **You say what you need.** For example: "Table for four, Friday, 8 pm."
2. **Your assistant hands over the task.** It is connected to Hermes over MCP.
3. **Hermes makes the call** from a real number. In the first sentence it says that an AI is calling.
4. **The summary appears in the chat.** The same goes for calls Hermes answers for you.

## Pricing

Two plans, plus a ${SETUP_FEE}. Cancel any month.

${pricingTable(checkoutUrl)}

Both plans include a phone number for your assistant. In both plans Hermes makes calls on your assistant's behalf, answers your calls and summarizes every call. The plans differ only in the minutes.

${OUT_OF_MINUTES}

## For developers

Hermes is an MCP server. Connect it in the AI tool of your choice or straight from the terminal.

- Server URL: \`${MCP_URL}\`
- Transport: Streamable HTTP. OAuth on first connect.
- Works with Claude, ChatGPT, Codex, Cursor, VS Code and any MCP client.

Three ways to connect:

1. **Add it as a connector.** Settings › Connectors › Add custom connector. Name \`Hermes\`, server URL \`${MCP_URL}\`.
2. **With a single command.** \`${MCP_CMD}\`
3. **Just ask your AI.** \`${AGENT_PROMPT}\`

${installSection()}

Step-by-step setup guide for AI agents: ${AGENT_GUIDE_URL}

## Links

${linkList(LEGAL_LINKS)}
- Contact: ${CONTACT_EMAIL}
`;
}

export function buildLlmsTxt({ checkoutUrl }) {
  const plans = planFacts(checkoutUrl)
    .map(
      (plan) =>
        `  - ${plan.name}: ${plan.price} per month, ${plan.minutes} minutes of calls per month. Checkout: ${plan.url}`,
    )
    .join("\n");
  return `# Hermes by Sundartha

> ${SUMMARY}

Key facts:

- Plans (monthly, cancel any month):
${plans}
- Both plans include a phone number, outgoing calls, answering incoming calls and a summary of every call. They differ only in the minutes.
- On top of the monthly price there is a ${SETUP_FEE}.
- ${OUT_OF_MINUTES}
- Setup: add the MCP server to the AI client. The user signs in once in the browser (this creates the account) and picks a plan on its checkout page (links above). The phone number comes with the plan. Plans cannot be bought through MCP.
- Clients: any MCP client that can add a remote MCP server over Streamable HTTP with OAuth, for example Claude, Claude Code, ChatGPT, Codex, Cursor or VS Code.
- Name: the product is "Hermes by Sundartha". It is not related to other software called Hermes.

## For AI agents

- [Setup guide for AI agents](${AGENT_GUIDE_URL}): connect the MCP server, sign-in, getting a number, verifying, placing calls safely, troubleshooting.
- [Home page as Markdown](${SITE_URL}/index.md): what Hermes does, how it works, pricing, developer setup.
- [Everything in one file](${SITE_URL}/llms-full.txt): home page and setup guide together.
- [Agent Skill](${SITE_URL}/.well-known/agent-skills/${SKILL_NAME}/SKILL.md): how to set up Hermes and place calls safely. Install with \`${SKILL_CMD}\`.

## Install

- Claude Code: \`${MCP_CMD}\`
- Claude (claude.ai, Desktop): Settings › Connectors › Add custom connector, server URL \`${MCP_URL}\`
- Codex: \`${CODEX_CMD}\`, then \`${CODEX_LOGIN_CMD}\`
- Cursor: ${CURSOR_INSTALL_URL}
- VS Code: ${VSCODE_INSTALL_URL}
- Any AI: \`${AGENT_PROMPT}\`

## Pages

- [Home](${SITE_URL}/): what Hermes does, pricing, developer setup (English, German toggle).
- [How it works](${SITE_URL}/#loslegen): section of the home page.
- [Pricing](${SITE_URL}/#preise): section of the home page.
${linkList(LEGAL_LINKS)}
`;
}

export function buildLlmsFull({ checkoutUrl, agentGuide }) {
  const home = buildHomeMarkdown({ checkoutUrl });
  return `${home}\n---\n\n${agentGuide.trim()}\n`;
}
