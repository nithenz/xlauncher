import Anthropic from '@anthropic-ai/sdk';
import { beforeEach, describe, expect, it } from 'vitest';
import { CutOff, type Listener } from '../src/main/core/studio/agent';
import { checkKey, explain, openModel } from '../src/main/core/studio/anthropic';
import { STUDIO_TOOLS } from '../src/shared/types';

/**
 * Anthropic itself is never asked here. A stand-in answers in its place, in the same words: the
 * library is real, and only the network under it isn't.
 */

const KEY = 'sk-ant-api03-not-a-real-key-0123456789abcd';
const MODEL = 'claude-opus-5-6';

interface Sent {
  path: string;
  headers: Headers;
  body: Record<string, unknown> | undefined;
}
let sent: Sent[];
/** What the stand-in answers to each request for an answer, one after the other. The last one is given again. */
let replies: (() => Response)[];
/** What it says about the model, or the error it gives when asked. */
let about: () => Response;

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_1' } });
const refuses = (status: number, type: string, message: string) => () => json(status, { type: 'error', error: { type, message } });
const knows = (max_tokens: number | null) => () => json(200, { type: 'model', id: MODEL, display_name: 'Claude Opus 5.6', max_tokens, max_input_tokens: 1_000_000 });

const event = (data: { type: string; [more: string]: unknown }) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const opening = event({
  type: 'message_start',
  message: { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 900, output_tokens: 1, cache_read_input_tokens: 800, cache_creation_input_tokens: 50 } },
});
const closing = (stop_reason: string) => event({ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 42 } }) + event({ type: 'message_stop' });
const says = (index: number, ...pieces: string[]) => event({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
  + pieces.map((text) => event({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })).join('')
  + event({ type: 'content_block_stop', index });
const calls = (index: number, id: string, name: string, ...pieces: string[]) => event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } })
  + pieces.map((partial_json) => event({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } })).join('')
  + event({ type: 'content_block_stop', index });
const streams = (...parts: string[]) => () => new Response(parts.join(''), { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_1' } });

const network: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
  sent.push({ path: url.pathname, headers: new Headers(init?.headers), body });
  if (url.pathname.startsWith('/v1/models/')) return about();
  const asked = sent.filter((request) => request.path === '/v1/messages').length;
  return replies[Math.min(asked, replies.length) - 1]!();
};

beforeEach(() => {
  sent = [];
  replies = [streams(opening, says(0, 'Done.'), closing('end_turn'))];
  about = knows(128_000);
});

const question = { system: 'What the AI is told.', messages: [{ role: 'user' as const, content: 'Add a ruby.' }] };
function listening(signal = new AbortController().signal) {
  const heard = { text: [] as string[], calls: [] as Parameters<Listener['onCall']>[0][] };
  const listener: Listener = { signal, onText: (text) => heard.text.push(text), onCall: (call) => heard.calls.push(call) };
  return { heard, listener };
}
const requests = () => sent.filter((request) => request.path === '/v1/messages');

describe('asking Claude', () => {
  it("sends the player's key, the same instructions and tools every time, and asks for what the model can do", async () => {
    replies = [streams(
      opening,
      says(0, 'I start ', 'with the item.'),
      calls(1, 'toolu_1', 'write_file', '{"path": "src/', 'A.java", "content": "class', ' A {}\\n"}'),
      calls(2, 'toolu_2', 'build'),
      closing('tool_use'),
    )];
    // A sign-in that happens to be in the environment is somebody else's, and isn't used.
    process.env.ANTHROPIC_AUTH_TOKEN = 'a-token-from-the-environment';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-a-key-from-the-environment';
    const model = openModel({ key: KEY, model: MODEL, fetch: network });
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_API_KEY;
    const { heard, listener } = listening();
    const { message, broken } = await model.ask(question, listener);

    expect(sent.map((request) => request.path)).toEqual([`/v1/models/${MODEL}`, '/v1/messages']);
    const [{ headers, body }] = requests() as [Sent];
    expect([headers.get('authorization'), headers.get('x-api-key')].filter(Boolean)).toEqual([`Bearer ${KEY}`]);
    expect(sent.every((request) => !JSON.stringify([...request.headers]).includes('from-the-environment'))).toBe(true);
    expect(headers.get('anthropic-beta')!.split(',').sort()).toEqual(['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18']);
    expect(body).toMatchObject({
      model: MODEL,
      max_tokens: 128_000,
      stream: true,
      system: [{ type: 'text', text: 'What the AI is told.', cache_control: { type: 'ephemeral' } }],
      cache_control: { type: 'ephemeral' },
      messages: question.messages,
      thinking: { type: 'adaptive', display: 'updates' },
      output_config: { effort: 'medium' },
      fallbacks: 'default',
    });
    // The AI's tools are the whole list and nothing else: nothing that Anthropic would run, and no way of forcing a call.
    const tools = body!.tools as { name: string; type?: string; eager_input_streaming?: boolean }[];
    expect(tools.map((tool) => tool.name)).toEqual([...STUDIO_TOOLS]);
    expect(tools.every((tool) => tool.type === undefined && tool.eager_input_streaming === true)).toBe(true);
    for (const left of ['betas', 'tool_choice', 'temperature', 'top_p', 'top_k']) expect(body).not.toHaveProperty(left);

    expect(message).toMatchObject({
      stop_reason: 'tool_use',
      usage: { input_tokens: 900, output_tokens: 42, cache_read_input_tokens: 800, cache_creation_input_tokens: 50 },
      content: [
        { type: 'text', text: 'I start with the item.' },
        { type: 'tool_use', id: 'toolu_1', name: 'write_file', input: { path: 'src/A.java', content: 'class A {}\n' } },
        { type: 'tool_use', id: 'toolu_2', name: 'build', input: {} },
      ],
    });
    expect(broken.size).toBe(0);
    // What it says arrives as it grows. A call is told once a field of it is there in full, and again when all of it is.
    expect(heard.text).toEqual(['I start ', 'I start with the item.']);
    expect(heard.calls.filter((call) => !call.whole).every((call) => JSON.stringify(call.input) === '{"path":"src/A.java"}')).toBe(true);
    expect(heard.calls.some((call) => !call.whole)).toBe(true);
    expect(heard.calls.filter((call) => call.whole)).toEqual([
      { id: 'toolu_1', name: 'write_file', input: { path: 'src/A.java', content: 'class A {}\n' }, whole: true },
      { id: 'toolu_2', name: 'build', input: {}, whole: true },
    ]);
  });

  it('asks for less room where the model has less, a set amount when Anthropic does not say, and takes the effort it is given', async () => {
    about = knows(32_000);
    await openModel({ key: KEY, model: MODEL, effort: 'xhigh', fetch: network }).ask(question, listening().listener);
    expect(requests()[0]!.body).toMatchObject({ max_tokens: 32_000, output_config: { effort: 'xhigh' } });

    about = refuses(404, 'not_found_error', 'model: claude-opus-5-6');
    const model = openModel({ key: KEY, model: MODEL, fetch: network });
    await model.ask(question, listening().listener);
    await model.ask(question, listening().listener);
    expect(requests().slice(1).map((request) => request.body!.max_tokens)).toEqual([64_000, 64_000]);
    // What the model can do is asked once for a run, not before every answer.
    expect(sent.filter((request) => request.path.startsWith('/v1/models/'))).toHaveLength(2);
  });

  it('marks a call whose input did not arrive as whole JSON, so that nothing is done for it', async () => {
    replies = [streams(opening, calls(0, 'toolu_1', 'write_file', '{"path": "src/A.java", "content": "class A {'), calls(1, 'toolu_2', 'build', '{}'), closing('tool_use'))];
    const asked = openModel({ key: KEY, model: MODEL, fetch: network }).ask(question, listening().listener);
    // The library either gives what it could read of it, or says that it couldn't. Neither way is the call carried out.
    const outcome = await asked.then((answer) => [...answer.broken], (error: unknown) => error);
    if (Array.isArray(outcome)) expect(outcome).toEqual(['toolu_1']);
    else expect(outcome).toBeInstanceOf(CutOff);
  });

  it('goes on without the newer parts of the API once Anthropic turns them down', async () => {
    replies = [
      refuses(400, 'invalid_request_error', 'Unexpected value(s) `thinking-display-updates-2026-08-18` for the `anthropic-beta` header.'),
      streams(opening, says(0, 'Done.'), closing('end_turn')),
    ];
    const model = openModel({ key: KEY, model: MODEL, fetch: network });
    expect((await model.ask(question, listening().listener)).message.stop_reason).toBe('end_turn');
    await model.ask(question, listening().listener);
    const [first, second, third] = requests();
    expect(first!.body).toMatchObject({ fallbacks: 'default', thinking: { display: 'updates' } });
    for (const plain of [second!, third!]) {
      expect(plain.headers.get('anthropic-beta')).toBeNull();
      expect(plain.body).not.toHaveProperty('fallbacks');
      expect(plain.body).toMatchObject({ model: MODEL, thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'medium' } });
    }

    // A request that is wrong either way is said to be, in Anthropic's words, after the one more try.
    sent = [];
    replies = [refuses(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.')];
    await expect(openModel({ key: KEY, model: MODEL, fetch: network }).ask(question, listening().listener))
      .rejects.toThrow("Anthropic didn't take the request: Your credit balance is too low to access the Anthropic API.");
    expect(requests()).toHaveLength(2);
  });

  it('says that the key is wrong before it sends anything that costs', async () => {
    about = refuses(401, 'authentication_error', 'invalid x-api-key');
    const asked = openModel({ key: KEY, model: MODEL, fetch: network }).ask(question, listening().listener);
    await expect(asked).rejects.toThrow("Anthropic didn't accept the API key.");
    await expect(asked).rejects.not.toBeInstanceOf(CutOff);
    expect(requests()).toEqual([]);

    expect(await checkKey({ key: KEY, model: MODEL, fetch: network })).toEqual({ ok: false, model: MODEL, problem: expect.stringContaining("didn't accept the API key") });
    about = refuses(404, 'not_found_error', 'model: claude-opus-9');
    expect(await checkKey({ key: KEY, model: 'claude-opus-9', fetch: network })).toEqual({ ok: false, model: 'claude-opus-9', problem: "Anthropic doesn't know a model called claude-opus-9. Pick another one." });
    about = knows(128_000);
    expect(await checkKey({ key: KEY, model: MODEL, fetch: network })).toEqual({ ok: true, model: MODEL });
    // Asking whether it works runs no model.
    expect(requests()).toEqual([]);
  });

  it('takes an answer that broke off on the way for one worth asking for again', async () => {
    const half = new TextEncoder().encode(opening + says(0, 'I start'));
    replies = [() => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(half);
        controller.error(new TypeError('terminated'));
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } })];
    await expect(openModel({ key: KEY, model: MODEL, fetch: network }).ask(question, listening().listener)).rejects.toBeInstanceOf(CutOff);

    // And so is an answer in which Anthropic says, part of the way through, that it is too busy.
    replies = [streams(opening, says(0, 'I start'), event({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }))];
    const busy = openModel({ key: KEY, model: MODEL, fetch: network }).ask(question, listening().listener);
    await expect(busy).rejects.toBeInstanceOf(CutOff);
    await expect(busy).rejects.toThrow('Anthropic is too busy right now.');
  });

  it('stops listening when it is told to', async () => {
    const stop = new AbortController();
    const waits: typeof fetch = async (input, init) => {
      if (String(input).includes('/v1/models/')) return knows(128_000)();
      setTimeout(() => stop.abort(new Error('Stopped')), 10);
      return new Promise((_, fail) => init!.signal!.addEventListener('abort', () => fail(new DOMException('This operation was aborted', 'AbortError'))));
    };
    await expect(openModel({ key: KEY, model: MODEL, fetch: waits }).ask(question, listening(stop.signal).listener)).rejects.toThrow('Stopped');
  });
});

describe('what went wrong at Anthropic', () => {
  const failure = (status: number | undefined, type: string, message = 'as Anthropic puts it') =>
    Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, undefined, new Headers());

  it('is said in words a player can act on', () => {
    expect(explain(failure(401, 'authentication_error'), MODEL)).toContain("didn't accept the API key");
    expect(explain(failure(403, 'permission_error', 'Not on this plan.'), MODEL)).toBe(`This API key isn't allowed to use ${MODEL}: Not on this plan.`);
    expect(explain(failure(404, 'not_found_error'), MODEL)).toContain(`doesn't know a model called ${MODEL}`);
    expect(explain(failure(429, 'rate_limit_error'), MODEL)).toContain('reached its limit for now');
    expect(explain(failure(413, 'request_too_large'), MODEL)).toContain('too long to send');
    expect(explain(failure(529, 'overloaded_error'), MODEL)).toContain('too busy');
    expect(explain(failure(500, 'api_error'), MODEL)).toContain('Something went wrong at Anthropic');
    expect(explain(failure(400, 'invalid_request_error', 'messages: too many.'), MODEL)).toBe("Anthropic didn't take the request: messages: too many.");
    expect(explain(new Anthropic.APIConnectionError({ message: 'getaddrinfo ENOTFOUND' }), MODEL)).toContain("Couldn't reach Anthropic");
    expect(explain(new Anthropic.APIConnectionTimeoutError(), MODEL)).toContain("didn't answer in time");
    expect(explain(new Error('Something else.'), MODEL)).toBe('Something else.');
    // The key is in none of them.
    expect(explain(failure(401, 'authentication_error', `invalid x-api-key ${KEY}`), MODEL)).not.toContain(KEY);
  });
});
