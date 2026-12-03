// The computer-use loop: observe the active window -> model -> batched actions -> observe.
import { executeActions, describeAction } from "./actions.mjs";
import { createResponse, outputText } from "./openai.mjs";
import { renderView } from "./screen/view.mjs";

export const SYSTEM_INSTRUCTIONS = [
  "You are operating a real computer for the user, who is watching the screen.",
  "You never get a picture. After every step you get a structural view of the active",
  "window: its title and process, plus its UI elements as",
  '[index] Role "name" @x,y,width,height with values for text fields.',
  "Treat that view as the screen. Address elements by name or by index; use raw",
  "coordinates only when an element has no name.",
  "",
  "Answer ONLY with a JSON object, no prose around it:",
  '{"summary":"what you see and what you are doing","done":false,"actions":[...]}',
  "",
  "Available actions:",
  '{"type":"click_element","name":"Save"}      click a named element (preferred)',
  '{"type":"click_element","index":42}         click a named element by its index',
  '{"type":"click","x":10,"y":20}              raw pixel click, last resort',
  '{"type":"double_click","x":10,"y":20}',
  '{"type":"type","text":"Hello"}              types into the focused element',
  '{"type":"keypress","keys":["Control","s"]}',
  '{"type":"scroll","x":10,"y":20,"scroll_y":-300}',
  '{"type":"wait","ms":500}',
  "",
  "The window you see is kept in front for you. If the user brings another window",
  "forward, it is pushed back before your next action, so your coordinates always",
  "belong to the window you observed. To work in another app, use Alt+Tab or click",
  "its taskbar entry: that switch is allowed and followed.",
  "",
  "Batch related actions in one reply, keep them short, and set done:true as soon as",
  "the task is finished. Never open the user's private data unless the task needs it.",
].join("\n");

export class SafetyCheckError extends Error {
  constructor(checks) {
    super(`The model asked for confirmation before continuing: ${checks.map((c) => c.code ?? c.message ?? "safety_check").join(", ")}`);
    this.name = "SafetyCheckError";
    this.checks = checks;
  }
}

export class MaxStepsError extends Error {
  constructor(steps) {
    super(`Stopped after ${steps} steps without finishing`);
    this.name = "MaxStepsError";
  }
}

export class AbortedError extends Error {
  constructor() {
    super("Stopped by the user");
    this.name = "AbortedError";
  }
}

function assertRunning(signal) {
  if (signal?.aborted) throw new AbortedError();
}

export function parseReply(text) {
  if (typeof text !== "string") return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function observationContent(prefix, view) {
  const parts = [{ type: "input_text", text: `${prefix}
${renderView(view)}` }];
  if (view?.fallbackImage) {
    parts.push({ type: "input_image", image_url: `data:image/jpeg;base64,${view.fallbackImage}` });
  }
  return parts;
}

export async function runComputerUse(options) {
  const {
    task,
    computer,
    model = process.env.OPENAI_COMPUTER_MODEL || "gpt-5",
    maxSteps = 40,
    onStep,
    onAction,
    afterAction,
    signal,
  } = options;

  if (!task) throw new Error("a task is required");
  if (!computer) throw new Error("a computer is required");
  if (typeof computer.observe !== "function") throw new Error("this platform cannot observe the screen yet");

  const request = { apiKey: options.apiKey, baseUrl: options.baseUrl, fetchImpl: options.fetchImpl, signal };

  const firstView = await computer.observe();
  let response = await createResponse(
    { model, input: observationContent(`${SYSTEM_INSTRUCTIONS}\n\nTask: ${task}\n\nCurrent screen:`, firstView) },
    request,
  );
  let steps = 0;

  for (;;) {
    assertRunning(signal);
    const reply = parseReply(outputText(response));
    if (!reply) {
      throw new Error(`The model did not answer with a JSON action object: ${String(outputText(response)).slice(0, 300)}`);
    }

    const actions = Array.isArray(reply.actions) ? reply.actions : [];
    if (reply.done === true || actions.length === 0) {
      return { text: reply.summary ?? "", steps, responseId: response.id };
    }
    if (steps >= maxSteps) throw new MaxStepsError(steps);

    steps += 1;
    onStep?.({ step: steps, actions, summary: reply.summary ?? actions.map(describeAction).join(", ") });
    await executeActions(computer, actions, {
      onAction: async (action) => {
        assertRunning(signal);
        if (onAction) await onAction(action);
      },
      afterAction,
    });

    assertRunning(signal);
    const view = await computer.observe();
    response = await createResponse(
      { model, previous_response_id: response.id, input: observationContent("Observation after your actions:", view) },
      request,
    );
  }
}
