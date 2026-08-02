import Anthropic from "@anthropic-ai/sdk";

export interface LlmCompleteParams {
  model: string;
  system?: string;
  messages: { role: "user" | "assistant"; content: string }[];
  maxTokens?: number;
  temperature?: number;
}

export class AnthropicLlmClient {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async complete({
    model,
    system,
    messages,
    maxTokens = 1024,
    temperature,
  }: LlmCompleteParams): Promise<string> {
    const response = await this.client.messages.create({
      model,
      system,
      messages,
      max_tokens: maxTokens,
      temperature,
    });

    return response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");
  }
}
