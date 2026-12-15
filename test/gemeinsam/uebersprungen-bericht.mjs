import { relative } from "node:path";

const NO_SKIP_REASON = "ohne Grund";

export default async function* skippedTestsReporter(source) {
  for await (const { type, data } of source) {
    if (type !== "test:pass" || !data.skip) continue;
    const reason = data.skip === true ? NO_SKIP_REASON : String(data.skip);
    yield `${JSON.stringify({ file: relative(process.cwd(), data.file ?? ""), reason })}\n`;
  }
}
