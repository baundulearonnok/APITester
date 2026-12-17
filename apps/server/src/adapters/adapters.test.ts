import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  NormalizedChatRequest,
  NormalizedStreamEvent,
} from '@apitester/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openSqliteDatabase, runMigrations } from '../db/index.js';
import { SqliteRequestLogRepository } from '../db/repositories/sqlite/log-repo.js';
import {
  ProviderAdapterError,
  buildAuthHeaders,
  classifyError,
  classifyHttpResponseError,
  detectProtocol,
  discoverModels,
  executeChat,
  getAdapterForProtocol,
  isDeadModelError,
  normalizeProviderBaseUrl,
  requestJson,
  runModelTest,
  streamChat,
} from './index.js';
import type { AdapterProviderConfig } from './types.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

type RouteHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string,
) => void | Promise<void>;

let server: http.Server;
let baseUrlRoot = '';
let recordedRequests: RecordedRequest[] = [];
let customHandler: RouteHandler | null = null;

function setRouteHandler(handler: RouteHandler) {
  customHandler = handler;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    recordedRequests.push({
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      headers: req.headers,
      body,
    });

    if (customHandler) {
      await customHandler(req, res, body);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not found' } }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrlRoot = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

beforeEach(() => {
  recordedRequests = [];
  customHandler = null;
});

function makeProvider(overrides: Partial<AdapterProviderConfig> = {}): AdapterProviderConfig {
  return {
    id: 'prov_test',
    name: 'Test Provider',
    protocol: 'openai_compatible',
    baseUrl: `${baseUrlRoot}/v1`,
    authScheme: 'bearer',
    apiKey: 'sk-test-super-secret-value-987654',
    allowPrivateNetwork: true,
    tlsVerify: true,
    timeoutMs: 5000,
    ...overrides,
  };
}

async function collectStream(
  iter: AsyncIterable<NormalizedStreamEvent>,
): Promise<NormalizedStreamEvent[]> {
  const events: NormalizedStreamEvent[] = [];
  for await (const ev of iter) {
    events.push(ev);
  }
  return events;
}

describe('adapters URL normalization & auth headers', () => {
  it('normalizes base URLs without duplicating /v1 or endpoint suffixes', () => {
    expect(normalizeProviderBaseUrl('https://api.openai.com')).toBe('https://api.openai.com/v1');
    expect(normalizeProviderBaseUrl('https://api.openai.com/')).toBe('https://api.openai.com/v1');
    expect(normalizeProviderBaseUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1');
    expect(normalizeProviderBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(normalizeProviderBaseUrl('https://api.openai.com/v1/chat/completions')).toBe(
      'https://api.openai.com/v1',
    );
    expect(normalizeProviderBaseUrl('https://api.openai.com/v1/responses')).toBe(
      'https://api.openai.com/v1',
    );
    expect(normalizeProviderBaseUrl('https://api.openai.com/v1/models')).toBe(
      'https://api.openai.com/v1',
    );
    expect(normalizeProviderBaseUrl('https://api.anthropic.com/v1/messages/')).toBe(
      'https://api.anthropic.com/v1',
    );
    expect(normalizeProviderBaseUrl('https://api.openai.com/v1/v1')).toBe(
      'https://api.openai.com/v1',
    );
    expect(normalizeProviderBaseUrl('https://openrouter.ai/api/v1/chat/completions')).toBe(
      'https://openrouter.ai/api/v1',
    );
  });

  it('builds isolated auth headers for every supported auth scheme', () => {
    expect(
      buildAuthHeaders(makeProvider({ authScheme: 'bearer', apiKey: 'secret-1' })),
    ).toEqual({ Authorization: 'Bearer secret-1' });

    expect(
      buildAuthHeaders(makeProvider({ authScheme: 'x_api_key', apiKey: 'secret-2' })),
    ).toEqual({ 'x-api-key': 'secret-2' });

    expect(
      buildAuthHeaders(makeProvider({ authScheme: 'api_key_header', apiKey: 'secret-3' })),
    ).toEqual({ 'api-key': 'secret-3' });

    expect(
      buildAuthHeaders(
        makeProvider({
          authScheme: 'custom_header',
          authHeaderName: 'X-Custom-Token',
          apiKey: 'secret-4',
        }),
      ),
    ).toEqual({ 'X-Custom-Token': 'secret-4' });

    expect(
      buildAuthHeaders(makeProvider({ authScheme: 'none', apiKey: 'secret-5' })),
    ).toEqual({});
  });
});

describe('adapters SSRF protection & HTTP transport', () => {
  it('blocks private network URLs unless allowPrivateNetwork=true and always blocks metadata IPs', async () => {
    const blockedProvider = makeProvider({
      allowPrivateNetwork: false,
      baseUrl: `${baseUrlRoot}/v1`,
    });

    await expect(
      executeChat(
        {
          providerId: blockedProvider.id,
          modelKey: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hi' }],
          parameters: { stream: false },
          saveToHistory: false,
        },
        { provider: blockedProvider },
      ),
    ).rejects.toMatchObject({
      normalized: {
        category: 'ssrf_blocked',
      },
    });

    const metadataProvider = makeProvider({
      allowPrivateNetwork: true,
      baseUrl: 'http://169.254.169.254/latest/meta-data',
    });

    const detection = await detectProtocol({
      baseUrl: metadataProvider.baseUrl,
      allowPrivateNetwork: true,
    });
    expect(detection.confidence).toBe('none');
    expect(detection.error?.category).toBe('ssrf_blocked');
  });

  it('retries idempotent GET with backoff but never auto-retries non-idempotent POST', async () => {
    let getCount = 0;
    let postCount = 0;

    setRouteHandler((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        getCount++;
        if (getCount < 2) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Temporary overload' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }));
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        postCount++;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Server busy' } }));
        return;
      }

      res.writeHead(404).end();
    });

    const provider = makeProvider();
    const discovery = await discoverModels({
      provider,
      maxRetries: 2,
      retryBaseDelayMs: 5,
    });
    expect(discovery.error).toBeNull();
    expect(discovery.models).toHaveLength(1);
    expect(getCount).toBe(2);

    await expect(
      executeChat(
        {
          providerId: provider.id,
          modelKey: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hi' }],
          parameters: { stream: false },
          saveToHistory: false,
        },
        { provider, maxRetries: 3, retryBaseDelayMs: 5 },
      ),
    ).rejects.toMatchObject({
      normalized: { category: 'server_error', statusCode: 503 },
    });
    expect(postCount).toBe(1);
  });

  it('enforces response size cap and parse_error on malformed JSON', async () => {
    setRouteHandler((req, res) => {
      if (req.url === '/v1/large') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: 'x'.repeat(2048) }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{not-valid-json');
    });

    await expect(
      requestJson({
        method: 'GET',
        url: `${baseUrlRoot}/v1/large`,
        allowPrivateNetwork: true,
        maxResponseBytes: 512,
        idempotentRetry: false,
      }),
    ).rejects.toMatchObject({
      normalized: { category: 'parse_error', code: 'RESPONSE_TOO_LARGE' },
    });

    await expect(
      requestJson({
        method: 'GET',
        url: `${baseUrlRoot}/v1/badjson`,
        allowPrivateNetwork: true,
        idempotentRetry: false,
      }),
    ).rejects.toMatchObject({
      normalized: { category: 'parse_error' },
    });
  });

  it('classifies timeout errors when server exceeds timeoutMs', async () => {
    setRouteHandler((_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200).end('{}');
        }
      }, 250);
    });

    const provider = makeProvider({ timeoutMs: 40 });
    await expect(
      executeChat(
        {
          providerId: provider.id,
          modelKey: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'slow' }],
          parameters: { stream: false },
          saveToHistory: false,
        },
        { provider },
      ),
    ).rejects.toMatchObject({
      normalized: { category: 'timeout' },
    });
  });
});

describe('OpenAI Chat Completions adapter', () => {
  it('executes non-streaming chat with reasoning_content, tool_calls, usage, and extraParams', async () => {
    setRouteHandler((req, res, body) => {
      if (req.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        expect(parsed['model']).toBe('deepseek-reasoner');
        expect(parsed['custom_flag']).toBe('enabled');
        expect(parsed['stream']).toBe(false);
        expect(req.headers['authorization']).toBe('Bearer sk-test-super-secret-value-987654');

        res.writeHead(200, { 'Content-Type': 'application/json', 'x-request-id': 'req_chat_1' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl_123',
            choices: [
              {
                index: 0,
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: 'Checking weather now.',
                  reasoning_content: 'User asked for weather; call tool.',
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'get_weather',
                        arguments: '{"city":"Tokyo"}',
                      },
                    },
                  ],
                },
              },
            ],
            usage: {
              prompt_tokens: 20,
              completion_tokens: 15,
              total_tokens: 35,
              completion_tokens_details: { reasoning_tokens: 8 },
            },
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const provider = makeProvider({ protocol: 'openai_compatible' });
    const req: NormalizedChatRequest = {
      providerId: provider.id,
      modelKey: 'deepseek-reasoner',
      systemPrompt: 'Be concise.',
      messages: [{ role: 'user', content: 'Weather in Tokyo?' }],
      tools: [
        {
          name: 'get_weather',
          description: 'Get weather',
          parameters: { type: 'object', properties: { city: { type: 'string' } } },
        },
      ],
      parameters: {
        stream: false,
        temperature: 0.2,
        extraParams: { custom_flag: 'enabled' },
      },
      saveToHistory: false,
    };

    const res = await executeChat(req, { provider });
    expect(res.id).toBe('chatcmpl_123');
    expect(res.content).toBe('Checking weather now.');
    expect(res.reasoningContent).toBe('User asked for weather; call tool.');
    expect(res.finishReason).toBe('tool_calls');
    expect(res.toolCalls).toEqual([
      { id: 'call_1', name: 'get_weather', argumentsJson: '{"city":"Tokyo"}' },
    ]);
    expect(res.usage).toEqual({
      inputTokens: 20,
      outputTokens: 15,
      totalTokens: 35,
      reasoningTokens: 8,
      cachedInputTokens: null,
    });
    expect(res.timing.totalLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it('streams SSE chunks until data: [DONE] and supports aborting mid-stream', async () => {
    setRouteHandler((req, res) => {
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_stream_1',
            choices: [{ index: 0, delta: { reasoning_content: 'Thinking...' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_stream_1',
            choices: [{ index: 0, delta: { content: 'Hello ' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_stream_1',
            choices: [{ index: 0, delta: { content: 'world!' }, finish_reason: 'stop' }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_stream_1',
            choices: [],
            usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    const provider = makeProvider({ protocol: 'openai_compatible' });
    const events = await collectStream(
      streamChat(
        {
          providerId: provider.id,
          modelKey: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Say hi' }],
          parameters: { stream: true },
          saveToHistory: false,
        },
        { provider },
      ),
    );

    expect(events[0]?.type).toBe('start');
    expect(events.some((e) => e.type === 'reasoning_delta' && e.text === 'Thinking...')).toBe(true);
    const deltas = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
    expect(deltas).toBe('Hello world!');
    const done = events.find((e) => e.type === 'done');
    expect(done?.type).toBe('done');
    if (done?.type === 'done') {
      expect(done.finishReason).toBe('stop');
      expect(done.usage?.totalTokens).toBe(14);
      expect(done.response?.content).toBe('Hello world!');
      expect(done.response?.reasoningContent).toBe('Thinking...');
      expect(done.timing.ttftMs).toBeGreaterThanOrEqual(0);
    }

    // Test mid-stream abort classification
    const ac = new AbortController();
    setRouteHandler((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 's2', choices: [{ index: 0, delta: { content: 'Part1' } }] })}\n\n`);
      setTimeout(() => ac.abort(), 15);
    });

    const abortedEvents = await collectStream(
      streamChat(
        {
          providerId: provider.id,
          modelKey: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'abort test' }],
          parameters: { stream: true },
          saveToHistory: false,
        },
        { provider, signal: ac.signal },
      ),
    );
    const errEvent = abortedEvents.find((e) => e.type === 'error');
    expect(errEvent?.type).toBe('error');
    if (errEvent?.type === 'error') {
      expect(errEvent.error.category).toBe('aborted');
    }
  });
});

describe('OpenAI Responses API adapter', () => {
  it('supports input/output structures, previous_response_id via extraParams, and streaming events', async () => {
    setRouteHandler((req, res, body) => {
      if (req.url === '/v1/responses') {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        expect(parsed['previous_response_id']).toBe('resp_prev_001');
        expect(parsed['instructions']).toBe('System guide');
        expect(Array.isArray(parsed['input'])).toBe(true);

        if (parsed['stream'] === false) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'resp_002',
              status: 'completed',
              output: [
                {
                  type: 'reasoning',
                  summary: [{ type: 'summary_text', text: 'Step 1.' }],
                },
                {
                  type: 'message',
                  role: 'assistant',
                  content: [{ type: 'output_text', text: 'Responses answer.' }],
                },
              ],
              usage: {
                input_tokens: 12,
                output_tokens: 6,
                total_tokens: 18,
                output_tokens_details: { reasoning_tokens: 2 },
              },
            }),
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `event: response.created\ndata: ${JSON.stringify({
            type: 'response.created',
            response: { id: 'resp_stream_9' },
          })}\n\n`,
        );
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: 'response.output_text.delta',
            output_index: 0,
            delta: 'Streamed ',
          })}\n\n`,
        );
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({
            type: 'response.output_text.delta',
            output_index: 0,
            delta: 'responses!',
          })}\n\n`,
        );
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: 'response.completed',
            response: {
              id: 'resp_stream_9',
              status: 'completed',
              usage: { input_tokens: 9, output_tokens: 3, total_tokens: 12 },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    const provider = makeProvider({ protocol: 'openai_responses' });
    const chatRes = await executeChat(
      {
        providerId: provider.id,
        modelKey: 'gpt-4.1',
        systemPrompt: 'System guide',
        messages: [{ role: 'user', content: 'Continue' }],
        parameters: {
          stream: false,
          maxTokens: 100,
          extraParams: { previous_response_id: 'resp_prev_001' },
        },
        saveToHistory: false,
      },
      { provider },
    );

    expect(chatRes.id).toBe('resp_002');
    expect(chatRes.content).toBe('Responses answer.');
    expect(chatRes.reasoningContent).toBe('Step 1.');
    expect(chatRes.usage).toEqual({
      inputTokens: 12,
      outputTokens: 6,
      totalTokens: 18,
      reasoningTokens: 2,
      cachedInputTokens: null,
    });

    const streamEvents = await collectStream(
      streamChat(
        {
          providerId: provider.id,
          modelKey: 'gpt-4.1',
          systemPrompt: 'System guide',
          messages: [{ role: 'user', content: 'Continue' }],
          parameters: {
            stream: true,
            extraParams: { previous_response_id: 'resp_prev_001' },
          },
          saveToHistory: false,
        },
        { provider },
      ),
    );

    const streamedText = streamEvents
      .filter((e) => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(streamedText).toBe('Streamed responses!');
    const done = streamEvents.find((e) => e.type === 'done');
    expect(done?.type).toBe('done');
    if (done?.type === 'done') {
      expect(done.response?.id).toBe('resp_stream_9');
      expect(done.usage?.outputTokens).toBe(3);
    }

    // Also test response.failed event
    setRouteHandler((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `event: response.failed\ndata: ${JSON.stringify({
          type: 'response.failed',
          response: {
            error: { code: 'context_length_exceeded', message: 'Input too long' },
          },
        })}\n\n`,
      );
      res.end();
    });

    const failedEvents = await collectStream(
      streamChat(
        {
          providerId: provider.id,
          modelKey: 'gpt-4.1',
          messages: [{ role: 'user', content: 'Too long' }],
          parameters: { stream: true },
          saveToHistory: false,
        },
        { provider },
      ),
    );
    const failedEvent = failedEvents.find((e) => e.type === 'error');
    expect(failedEvent?.type).toBe('error');
  });
});

describe('Anthropic Messages API adapter', () => {
  it('sends x-api-key + anthropic-version, extracts top-level system prompt, and handles SSE events', async () => {
    setRouteHandler((req, res, body) => {
      if (req.url === '/v1/messages') {
        expect(req.headers['x-api-key']).toBe('sk-ant-secret-key-123456');
        expect(req.headers['anthropic-version']).toBe('2023-06-01');
        const parsed = JSON.parse(body) as Record<string, unknown>;
        expect(parsed['system']).toBe('Top prompt\n\nExtra system message');
        expect(
          (parsed['messages'] as Array<Record<string, unknown>>).every((m) => m['role'] !== 'system'),
        ).toBe(true);

        if (parsed['stream'] === false) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'msg_ant_1',
              type: 'message',
              role: 'assistant',
              stop_reason: 'end_turn',
              content: [
                { type: 'thinking', thinking: 'Let me analyze.' },
                { type: 'text', text: 'Claude says hi.' },
              ],
              usage: { input_tokens: 18, output_tokens: 7, cache_read_input_tokens: 4 },
            }),
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `event: message_start\ndata: ${JSON.stringify({
            type: 'message_start',
            message: { id: 'msg_stream_1', usage: { input_tokens: 15 } },
          })}\n\n`,
        );
        res.write(
          `event: content_block_start\ndata: ${JSON.stringify({
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Anthropic ' },
          })}\n\n`,
        );
        res.write(
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'stream!' },
          })}\n\n`,
        );
        res.write(
          `event: message_delta\ndata: ${JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 5 },
          })}\n\n`,
        );
        res.write(
          `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
        );
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    const provider = makeProvider({
      protocol: 'anthropic_messages',
      authScheme: 'x_api_key',
      apiKey: 'sk-ant-secret-key-123456',
    });

    const chatRes = await executeChat(
      {
        providerId: provider.id,
        modelKey: 'claude-3-5-sonnet-latest',
        systemPrompt: 'Top prompt',
        messages: [
          { role: 'system', content: 'Extra system message' },
          { role: 'user', content: 'Hello Claude' },
        ],
        parameters: { stream: false },
        saveToHistory: false,
      },
      { provider },
    );

    expect(chatRes.id).toBe('msg_ant_1');
    expect(chatRes.content).toBe('Claude says hi.');
    expect(chatRes.reasoningContent).toBe('Let me analyze.');
    expect(chatRes.finishReason).toBe('stop');
    expect(chatRes.usage).toEqual({
      inputTokens: 18,
      outputTokens: 7,
      totalTokens: 25,
      cachedInputTokens: 4,
    });

    const streamEvents = await collectStream(
      streamChat(
        {
          providerId: provider.id,
          modelKey: 'claude-3-5-sonnet-latest',
          systemPrompt: 'Top prompt',
          messages: [
            { role: 'system', content: 'Extra system message' },
            { role: 'user', content: 'Hello Claude' },
          ],
          parameters: { stream: true },
          saveToHistory: false,
        },
        { provider },
      ),
    );

    const text = streamEvents
      .filter((e) => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(text).toBe('Anthropic stream!');
    const done = streamEvents.find((e) => e.type === 'done');
    expect(done?.type).toBe('done');
    if (done?.type === 'done') {
      expect(done.usage?.inputTokens).toBe(15);
      expect(done.usage?.outputTokens).toBe(5);
      expect(done.usage?.totalTokens).toBe(20);
      expect(done.finishReason).toBe('stop');
    }
  });
});

describe('Protocol Auto-Detection Engine', () => {
  it('detects OpenAI Compatible without falsely assuming Responses API works', async () => {
    setRouteHandler((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'c1', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }));
        return;
      }
      res.writeHead(404).end();
    });

    const result = await detectProtocol({
      baseUrl: `${baseUrlRoot}/v1/chat/completions`,
      apiKey: 'sk-test-1234567890abcdef',
      allowPrivateNetwork: true,
    });

    expect(result.normalizedBaseUrl).toBe(`${baseUrlRoot}/v1`);
    expect(result.detectedProtocol).toBe('openai_compatible');
    expect(result.detectedAuthScheme).toBe('bearer');
    expect(result.confidence).toBe('high');
    expect(result.authValid).toBe(true);
    expect(result.endpoints.models).toBe('supported');
    expect(result.endpoints.chatCompletions).toBe('supported');
    expect(result.endpoints.responses).toBe('unknown');
    expect(result.endpoints.anthropicMessages).toBe('unknown');
  });

  it('never assumes /models proves chat works when probeCapabilities=false', async () => {
    setRouteHandler((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }] }));
        return;
      }
      res.writeHead(500).end();
    });

    const result = await detectProtocol({
      baseUrl: `${baseUrlRoot}/v1`,
      apiKey: 'sk-test-1234567890abcdef',
      allowPrivateNetwork: true,
      probeCapabilities: false,
    });

    expect(result.endpoints.models).toBe('supported');
    expect(result.endpoints.chatCompletions).toBe('unknown');
    expect(result.endpoints.responses).toBe('unknown');
    expect(result.endpoints.anthropicMessages).toBe('unknown');
    expect(result.confidence).toBe('medium');
    expect(recordedRequests).toHaveLength(1);
  });

  it('falls back to /responses when /chat/completions returns 404, and detects Anthropic', async () => {
    setRouteHandler((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown endpoint' } }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/responses') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'resp_1', status: 'completed', output_text: 'ok' }));
        return;
      }
      res.writeHead(404).end();
    });

    const respResult = await detectProtocol({
      baseUrl: baseUrlRoot,
      apiKey: 'sk-test-1234567890abcdef',
      allowPrivateNetwork: true,
    });

    expect(respResult.detectedProtocol).toBe('openai_responses');
    expect(respResult.endpoints.chatCompletions).toBe('unsupported');
    expect(respResult.endpoints.responses).toBe('supported');
    expect(respResult.endpoints.anthropicMessages).toBe('unknown');
    expect(respResult.confidence).toBe('high');

    // Anthropic detection with sk-ant- key & /models unsupported
    setRouteHandler((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(404).end();
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/messages') {
        expect(req.headers['x-api-key']).toBe('sk-ant-api03-secret-abcdef123456');
        expect(req.headers['anthropic-version']).toBe('2023-06-01');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_1', type: 'message', content: [{ type: 'text', text: 'ok' }] }));
        return;
      }
      res.writeHead(404).end();
    });

    const antResult = await detectProtocol({
      baseUrl: `${baseUrlRoot}/v1`,
      apiKey: 'sk-ant-api03-secret-abcdef123456',
      allowPrivateNetwork: true,
    });

    expect(antResult.detectedProtocol).toBe('anthropic_messages');
    expect(antResult.detectedAuthScheme).toBe('x_api_key');
    expect(antResult.endpoints.models).toBe('unsupported');
    expect(antResult.endpoints.anthropicMessages).toBe('supported');
    expect(antResult.confidence).toBe('high');
  });

  it('respects manual ProtocolDetectionMode overrides', async () => {
    setRouteHandler((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/responses') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'r1', status: 'completed', output_text: 'ok' }));
        return;
      }
      res.writeHead(500).end();
    });

    const manualResult = await detectProtocol({
      baseUrl: `${baseUrlRoot}/v1`,
      apiKey: 'sk-test-manual-override',
      detectionMode: 'openai_responses',
      allowPrivateNetwork: true,
    });

    expect(manualResult.detectedProtocol).toBe('openai_responses');
    expect(manualResult.endpoints.responses).toBe('supported');
    expect(manualResult.endpoints.chatCompletions).toBe('unknown');
    expect(recordedRequests.map((r) => r.url)).toEqual(['/v1/models', '/v1/responses']);
  });

  it('skips inaccessible probe models (403 top-up) and detects protocol via the next model', async () => {
    setRouteHandler((req, res, body) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ id: 'gpt-6.3-astra' }, { id: 'working-model' }],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const parsed = JSON.parse(body) as { model?: string };
        if (parsed.model === 'gpt-6.3-astra') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                message:
                  "Model 'gpt-6.3-astra' requires at least one API balance top-up of any amount (top up in @HexGateway_bot Mini App or hexide.fun).",
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'c1',
            choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const result = await detectProtocol({
      baseUrl: `${baseUrlRoot}/v1`,
      apiKey: 'sk-test-topup-key',
      allowPrivateNetwork: true,
    });

    expect(result.detectedProtocol).toBe('openai_compatible');
    expect(result.confidence).toBe('high');
    expect(result.authValid).toBe(true);
    expect(result.endpoints.chatCompletions).toBe('supported');
    // First probe hit the dead model, then moved on to the working one.
    const chatProbeModels = recordedRequests
      .filter((r) => r.url === '/v1/chat/completions')
      .map((r) => (JSON.parse(r.body) as { model?: string }).model);
    expect(chatProbeModels).toEqual(['gpt-6.3-astra', 'working-model']);
  });
});

describe('Error classifier & secret redaction in request_logs', () => {
  it('classifies all error categories and strips API keys from error messages', () => {
    const secret = 'my-secret-api-key-99999';

    expect(
      classifyHttpResponseError({
        status: 401,
        parsedBody: { error: { message: `Invalid key ${secret}`, code: 'invalid_api_key' } },
        secretsToRedact: [secret],
      }),
    ).toMatchObject({
      category: 'auth',
      retryable: false,
    });
    const authErr = classifyHttpResponseError({
      status: 401,
      parsedBody: { error: { message: `Invalid key ${secret}`, code: 'invalid_api_key' } },
      secretsToRedact: [secret],
    });
    expect(authErr.message).not.toContain(secret);
    expect(JSON.stringify(authErr.rawDetails)).not.toContain(secret);

    expect(
      classifyHttpResponseError({
        status: 404,
        parsedBody: { error: { message: 'Model gpt-99 not found', code: 'model_not_found' } },
      }).category,
    ).toBe('model_not_found');

    expect(
      classifyHttpResponseError({
        status: 404,
        parsedBody: { error: { message: 'Unrecognized request URL' } },
      }).category,
    ).toBe('unsupported');

    expect(
      classifyHttpResponseError({
        status: 429,
        parsedBody: { error: { message: 'Rate limit exceeded' } },
      }).category,
    ).toBe('rate_limit');

    expect(
      classifyHttpResponseError({
        status: 429,
        parsedBody: { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } },
      }).category,
    ).toBe('quota');

    expect(
      classifyHttpResponseError({
        status: 400,
        parsedBody: { error: { message: 'This model maximum context length is 8192', code: 'context_length_exceeded' } },
      }),
    ).toMatchObject({ category: 'invalid_request', code: 'CONTEXT_LENGTH_EXCEEDED' });

    expect(classifyHttpResponseError({ status: 502 }).category).toBe('server_error');
    expect(classifyError(new SyntaxError('Unexpected token')).category).toBe('parse_error');
    expect(classifyError(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })).category).toBe('network');
    expect(classifyError(new DOMException('Timeout', 'TimeoutError')).category).toBe('timeout');
    expect(classifyError(new DOMException('Aborted', 'AbortError')).category).toBe('aborted');
    expect(classifyError(new Error('Mystery failure')).category).toBe('unknown');

    expect(() => getAdapterForProtocol('custom_http')).toThrow(ProviderAdapterError);
  });

  it('classifies 403 top-up errors as quota and identifies dead models vs transient failures', () => {
    const topUp = classifyHttpResponseError({
      status: 403,
      parsedBody: {
        error: {
          message:
            "Model 'gpt-6.3-astra' requires at least one API balance top-up of any amount (top up in @HexGateway_bot Mini App or hexide.fun).",
        },
      },
    });
    expect(topUp.category).toBe('quota');
    expect(topUp.code).toBe('QUOTA_EXCEEDED');
    expect(topUp.message).toContain('top-up');
    expect(isDeadModelError(topUp)).toBe(true);

    const modelMissing = classifyHttpResponseError({
      status: 404,
      parsedBody: { error: { message: 'Model foo not found', code: 'model_not_found' } },
    });
    expect(isDeadModelError(modelMissing)).toBe(true);

    const unauthorized = classifyHttpResponseError({
      status: 401,
      parsedBody: { error: { message: 'Invalid API key', code: 'invalid_api_key' } },
    });
    expect(unauthorized.category).toBe('auth');
    expect(isDeadModelError(unauthorized)).toBe(false);

    const serverError = classifyHttpResponseError({
      status: 500,
      parsedBody: { error: { message: 'Internal server error' } },
    });
    expect(isDeadModelError(serverError)).toBe(false);

    const rateLimit = classifyHttpResponseError({
      status: 429,
      parsedBody: { error: { message: 'Too many requests' } },
    });
    expect(isDeadModelError(rateLimit)).toBe(false);
  });

  it('automatically records redacted request_logs on success and error', async () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db);
    const requestLogs = new SqliteRequestLogRepository(db);
    const secret = 'sk-proj-verysecretkey1234567890';

    try {
      setRouteHandler((req, res) => {
        if (req.url === '/v1/chat/completions') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'x-api-key': secret,
          });
          res.end(
            JSON.stringify({
              id: 'c_log_1',
              choices: [{ message: { content: 'Logged ok' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
            }),
          );
          return;
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Bad key ${secret}` } }));
      });

      const provider = makeProvider({
        apiKey: secret,
        customHeaders: { 'X-Custom-Secret': secret },
      });

      const testResult = await runModelTest(
        {
          providerId: provider.id,
          modelKey: 'gpt-4o-mini',
          testKind: 'ping',
        },
        { provider, requestLogs },
      );
      expect(testResult.success).toBe(true);
      expect(testResult.inputTokens).toBe(5);
      expect(testResult.outputTokens).toBe(2);

      // Also trigger a logged error
      await expect(
        executeChat(
          {
            providerId: provider.id,
            modelKey: 'gpt-4o-mini',
            messages: [{ role: 'user', content: `Here is ${secret}` }],
            parameters: { stream: false },
            saveToHistory: false,
          },
          {
            provider: makeProvider({
              baseUrl: `${baseUrlRoot}/v1/fail-auth`,
              apiKey: secret,
            }),
            requestLogs,
          },
        ),
      ).rejects.toBeInstanceOf(ProviderAdapterError);

      const logs = requestLogs.list({ limit: 10 });
      expect(logs).toHaveLength(2);
      for (const entry of logs) {
        const serialized = JSON.stringify(entry);
        expect(serialized).not.toContain(secret);
      }

      const okLog = logs.find((l) => l.success);
      expect(okLog?.inputTokens).toBe(5);
      expect(okLog?.outputTokens).toBe(2);
      expect(okLog?.requestHeadersRedacted['Authorization']).toContain('•••••');
    } finally {
      db.close();
    }
  });
});
