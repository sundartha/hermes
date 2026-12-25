export const MOCK_USAGE = { input_tokens: 10, output_tokens: 5 };

export const text = (value) => ({ type: "text", text: value });
export const toolUse = (name, input = {}) => ({ type: "tool_use", id: "tu1", name, input });
export const reply = (...blocks) => ({ blocks });

export function makeJsonMessage(messageId) {
  return function jsonMessage(blocks) {
    return {
      id: messageId,
      type: "message",
      role: "assistant",
      model: "claude-haiku-4-5",
      content: blocks,
      stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: MOCK_USAGE,
    };
  };
}
