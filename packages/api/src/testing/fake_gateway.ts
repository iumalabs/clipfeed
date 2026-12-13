import "../env.d.ts";

// Bridges existing HTTP-shaped inference fixtures to the Worker binding.
// The reserved test origin is intercepted by the test's fetch stub.
export const fakeGatewayAi: Ai = {
  async run(model, input, options) {
    if (options?.gateway.metadata?.route === "faithfulness") {
      throw new Error("No judge fixture configured for this test");
    }
    const data = input as Record<string, unknown>;
    const openAi = Array.isArray(data.input);
    const messages = (openAi ? data.input : data.messages) as
      | Array<{ role: string; content: string }>
      | undefined;
    const system = data.system ?? messages?.find((message) => message.role === "system")?.content;
    const response = await fetch("https://gateway.example.test/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model,
        ...data,
        system,
        messages: messages?.filter((message) => message.role !== "system"),
        max_tokens: data.max_tokens ?? data.max_output_tokens,
      }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const reply = await response.json();
    return openAi ? fakeSummaryReply(model, reply.content[0].text) : reply;
  },
};

export function fakeSummaryReply(model: string, text: string): unknown {
  return model.startsWith("openai/")
    ? {
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    }
    : { content: [{ type: "text", text }] };
}

export function fakeGatewayWithJudge(judge: () => Promise<unknown>): Ai {
  return {
    run(model, input, options) {
      return options?.gateway.metadata?.route === "faithfulness"
        ? judge()
        : fakeGatewayAi.run(model, input, options);
    },
  };
}
