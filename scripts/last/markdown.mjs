const MARKDOWN_ZEICHEN = /[\\`*_~<[\]|]/g;

const tabellenzeile = (zellen) => `| ${zellen.join(" | ")} |`;

export const alsText = (text) => String(text).replace(/\s+/g, " ").replace(MARKDOWN_ZEICHEN, String.raw`\$&`);
export const tabelle = (spalten, inhalt) => [spalten, spalten.map(() => "---"), ...inhalt].map(tabellenzeile).join("\n");
export const hervorgehoben = (zellen) => zellen.map((zelle) => `**${zelle}**`);
