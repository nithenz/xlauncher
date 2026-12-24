import Anthropic from '@anthropic-ai/sdk';
import type { StudioEffort, StudioKeyCheck } from '@shared/types';
import { CutOff, type Answer, type Listener, type Model, type Question } from './agent';
import { TOOLS } from './tools';

/**
 * The model Studio's AI runs on: Claude, asked over Anthropic's API with the player's own key.
 * Only this file talks to Anthropic. The loop it serves is in agent.ts.
 */

export interface ModelOptions {
  key: string;
  /** The model's id, as Anthropic names it. */
  model: string;
  effort?: StudioEffort;
  /** Another way of reaching the network, for tests. */
  fetch?: typeof fetch;
}

/**
 * Newer parts of the API that the launcher asks for by name. With the first, Anthropic passes a
 * request that its safeguards hold back on to another model instead of refusing it. With the
 * second, the model's short remarks between its steps come back, to show the player.
 */
const BETAS = ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'];
/** How long an answer may be when Anthropic doesn't say what the model can do, and the most that is ever asked for. */
const ROOM = 64_000;
const MOST_ROOM = 128_000;

function client({ key, fetch }: Pick<ModelOptions, 'key' | 'fetch'>): Anthropic {
  // Only the player's key is used. A sign-in that happens to be in the environment is not.
  return new Anthropic({ apiKey: key, authToken: null, maxRetries: 4, ...(fetch ? { fetch } : {}) });
}

/** Why a request to Anthropic didn't work, in words meant for the player. */
export function explain(error: unknown, model: string): string {
  if (error instanceof Anthropic.AuthenticationError) return "Anthropic didn't accept the API key. Check it at console.anthropic.com, or add a new one.";
  if (error instanceof Anthropic.PermissionDeniedError) return `This API key isn't allowed to use ${model}${error.apiMessage ? `: ${error.apiMessage}` : '.'}`;
  if (error instanceof Anthropic.NotFoundError) return `Anthropic doesn't know a model called ${model}. Pick another one.`;
  if (error instanceof Anthropic.RateLimitError) return 'This API key has reached its limit for now. Wait a minute, then ask again.';
  if (error instanceof Anthropic.PaymentRequiredError) return 'The Anthropic account this key belongs to has no credit left. Add some at console.anthropic.com.';
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "Anthropic didn't answer in time. Ask again in a moment.";
  if (error instanceof Anthropic.APIConnectionError) return "Couldn't reach Anthropic. Check the internet connection, then ask again.";
  if (error instanceof Anthropic.APIError) {
    // An error in the middle of an answer has no status of its own, only a kind.
    if (error.status === 529 || error.type === 'overloaded_error') return 'Anthropic is too busy right now. Ask again in a moment.';
    if (error.status === 413) return 'This got too long to send to Anthropic in one piece. What was made so far is in the project: ask again to carry on from there.';
    if ((error.status ?? 0) >= 500 || error.type === 'api_error') return 'Something went wrong at Anthropic. Ask again in a moment.';
    return `Anthropic didn't take the request: ${error.apiMessage ?? error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Asks Anthropic whether the key works and the model is there. Costs nothing: no model is run. */
export async function checkKey(options: Pick<ModelOptions, 'key' | 'model' | 'fetch'>): Promise<StudioKeyCheck> {
  try {
    await client(options).models.retrieve(options.model);
    return { ok: true, model: options.model };
  } catch (error) {
    return { ok: false, model: options.model, problem: explain(error, options.model) };
  }
}

/** Whether what went wrong in the middle of an answer is worth asking again for. */
function passing(error: unknown): boolean {
  if (!(error instanceof Anthropic.APIError)) return true;
  if (error instanceof Anthropic.APIConnectionError) return true;
  return error.status === undefined && (error.type === 'overloaded_error' || error.type === 'api_error');
}

const said = (message: Anthropic.Beta.BetaMessage) => message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');

/** Opens the model for one run. */
export function openModel(options: ModelOptions): Model {
  const { model, effort = 'medium' } = options;
  const anthropic = client(options);
  /** Whether Anthropic turned down the newer parts of the API, so the rest of the run goes without them. */
  let plain = false;
  let room: number | undefined;

  async function ask(question: Question, listener: Listener): Promise<Answer> {
    const { signal } = listener;
    if (room === undefined) {
      // Also the first sign of a key that doesn't work, before anything is sent that costs.
      const about = await anthropic.models.retrieve(model, {}, { signal }).catch((error: unknown) => {
        if (signal.aborted) throw signal.reason;
        if (error instanceof Anthropic.AuthenticationError) throw new Error(explain(error, model), { cause: error });
        return undefined;
      });
      room = Math.min(MOST_ROOM, about?.max_tokens ?? ROOM);
    }

    const stream = anthropic.beta.messages.stream({
      model,
      max_tokens: room,
      // The same text and the same tools every time, so that Anthropic keeps them, and the talk so far, in its cache.
      system: [{ type: 'text', text: question.system, cache_control: { type: 'ephemeral' } }],
      cache_control: { type: 'ephemeral' },
      tools: TOOLS,
      messages: question.messages,
      thinking: { type: 'adaptive', display: plain ? 'summarized' : 'updates' },
      output_config: { effort },
      ...(plain ? {} : { betas: BETAS, fallbacks: 'default' as const }),
    }, { signal });

    // What each call asks for is put together here as it arrives, to check afterwards that all of it did.
    const calls = new Map<number, { id: string; name: string; json: string }>();
    stream.on('streamEvent', (event, snapshot) => {
      if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
        calls.set(event.index, { id: event.content_block.id, name: event.content_block.name, json: '' });
      } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        listener.onText(said(snapshot));
      } else if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
        const call = calls.get(event.index);
        const block = snapshot.content[event.index];
        if (!call) return;
        call.json += event.delta.partial_json;
        // The library reads what has arrived so far. Its last field may be half a value, so that one is left out.
        const sure = block?.type === 'tool_use' && typeof block.input === 'object' && block.input !== null ? Object.entries(block.input).slice(0, -1) : [];
        if (sure.length) listener.onCall({ id: call.id, name: call.name, input: Object.fromEntries(sure), whole: false });
      } else if (event.type === 'content_block_stop') {
        const call = calls.get(event.index);
        const block = snapshot.content[event.index];
        if (call && block?.type === 'tool_use') listener.onCall({ id: call.id, name: call.name, input: block.input, whole: true });
      }
    });

    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await stream.finalMessage();
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      // A launcher outlives the names of what was new when it was made. Without them the request is an ordinary one.
      if (error instanceof Anthropic.BadRequestError && !plain) {
        plain = true;
        return ask(question, listener);
      }
      if (passing(error)) {
        throw new CutOff(error instanceof Anthropic.APIError ? explain(error, model) : "The AI's answer broke off on the way, more than once. Ask again in a moment.", { cause: error });
      }
      throw new Error(explain(error, model), { cause: error });
    }

    // The library reads what it can of a call that broke off and doesn't say so. This does.
    const broken = new Set<string>();
    for (const call of calls.values()) {
      try {
        const input: unknown = JSON.parse(call.json || '{}');
        if (typeof input !== 'object' || input === null || Array.isArray(input)) broken.add(call.id);
      } catch {
        broken.add(call.id);
      }
    }
    return { message, broken };
  }

  return { ask };
}
