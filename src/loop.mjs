// The computer-use loop: screenshot -> model -> batched actions -> screenshot.
import { executeActions, describeAction } from "./actions.mjs";
import { createResponse, findComputerCall, outputText } from "./openai.mjs";

export const SYSTEM_INSTRUCTIONS = [
  "You are operating a real computer for the user, who is watching the screen.",
  "You see a screenshot of the full desktop. Return computer calls with batched",
  "actions (click, double_click, drag, move, scroll, keypress, type, wait).",
  "Coordinates are pixels of the screenshot you were given.",
  "Work step by step, verify each result on the next screenshot, and stop as soon",
  "as the task is done. Never open the user's private data unless the task needs it.",
].join(" ");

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

export async function runComputerUse(options) {
  const {
    task,
    computer,
    model = process.env.OPENAI_COMPUTER_MODEL || "computer-use-preview",
    maxSteps = 40,
    acknowledgeSafety = false,
    onStep,
    onAction,
    signal,
  } = options;

  if (!task) throw new Error("a task is required");
  if (!computer) throw new Error("a computer is required");

  const request = { apiKey: options.apiKey, baseUrl: options.baseUrl, fetchImpl: options.fetchImpl, signal };
  let response = await createResponse(
    { model, tools: [{ type: "computer" }], input: `${SYSTEM_INSTRUCTIONS}\n\nTask: ${task}` },
    request,
  );
  let steps = 0;

  for (;;) {
    assertRunning(signal);
    const call = findComputerCall(response);
    if (!call) return { text: outputText(response), steps, responseId: response.id };

    if (steps >= maxSteps) throw new MaxStepsError(steps);

    const actions = call.actions ?? (call.action ? [call.action] : []);
    if (actions.length === 0) throw new Error("The model returned a computer call without actions");

    const checks = call.pending_safety_checks ?? [];
    if (checks.length > 0 && !acknowledgeSafety) throw new SafetyCheckError(checks);

    steps += 1;
    onStep?.({ step: steps, actions, summary: actions.map(describeAction).join(", ") });
    await executeActions(computer, actions, {
      onAction: async (action) => {
        assertRunning(signal);
        if (onAction) await onAction(action);
      },
    });

    assertRunning(signal);
    const shot = await computer.screenshot();

    const output = {
      type: "computer_call_output",
      call_id: call.call_id,
      output: {
        type: "computer_screenshot",
        image_url: `data:image/png;base64,${shot.toString("base64")}`,
        detail: "original",
      },
    };
    if (checks.length > 0) output.acknowledged_safety_checks = checks;

    response = await createResponse(
      { model, tools: [{ type: "computer" }], previous_response_id: response.id, input: [output] },
      request,
    );
  }
}
