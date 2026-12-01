// Minimal Responses API client (fetch only, no SDK version drift).
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function defaultBaseUrl() {
  return (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
}

export async function createResponse(body, options = {}) {
  const {
    apiKey = process.env.OPENAI_API_KEY,
    baseUrl = defaultBaseUrl(),
    fetchImpl = globalThis.fetch,
    retries = 2,
    signal,
  } = options;

  if (!apiKey) throw new Error("OPENAI_API_KEY is not set");

  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/responses`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (attempt >= retries) throw error;
      await sleep(500 * (attempt + 1));
      continue;
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < retries) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw new Error(`OpenAI request failed (${response.status}): ${detail.slice(0, 600)}`);
    }
    return response.json();
  }
}

export function outputText(response) {
  if (typeof response?.output_text === "string" && response.output_text.trim()) return response.output_text;
  const parts = [];
  for (const item of response?.output ?? []) {
    if (item.type !== "message") continue;
    for (const chunk of item.content ?? []) {
      if (typeof chunk.text === "string") parts.push(chunk.text);
    }
  }
  return parts.join("\n").trim();
}

export function findComputerCall(response) {
  return (response?.output ?? []).find((item) => item.type === "computer_call") ?? null;
}
