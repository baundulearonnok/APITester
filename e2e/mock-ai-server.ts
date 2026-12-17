import http from 'node:http';

export interface MockAiProviderServer {
  baseUrl: string;
  apiKey: string;
  requestCount: number;
  close: () => Promise<void>;
}

const VALID_API_KEY = 'sk-e2e-super-secret-token-9876543210';

export async function startMockAiProviderServer(): Promise<MockAiProviderServer> {
  let requestCount = 0;

  const server = http.createServer(async (req, res) => {
    requestCount += 1;
    const url = req.url ?? '/';
    const method = req.method ?? 'GET';

    // Read body
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString('utf8');

    // Enforce Bearer auth
    const authHeader = req.headers['authorization'];
    if (authHeader !== `Bearer ${VALID_API_KEY}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: 'Invalid API key provided',
            type: 'authentication_error',
          },
        }),
      );
      return;
    }

    if (method === 'GET' && url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'gpt-4o-e2e', object: 'model', created: 1700000000, owned_by: 'e2e-local' },
            { id: 'gpt-4o-mini-e2e', object: 'model', created: 1700000001, owned_by: 'e2e-local' },
            { id: 'broken-model-500', object: 'model', created: 1700000002, owned_by: 'e2e-local' },
          ],
        }),
      );
      return;
    }

    if (method === 'POST' && url === '/v1/chat/completions') {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawBody || '{}') as Record<string, unknown>;
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Malformed JSON' } }));
        return;
      }

      const model = String(parsed.model ?? 'gpt-4o-e2e');
      if (model === 'broken-model-500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'Simulated upstream HTTP 500 for broken-model-500',
              type: 'server_error',
            },
          }),
        );
        return;
      }

      const messages = Array.isArray(parsed.messages)
        ? (parsed.messages as Array<{ role?: string; content?: unknown }>)
        : [];
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const userPromptText = typeof lastUser?.content === 'string' ? lastUser.content : '';
      const isSlow = userPromptText.includes('SLOW_STREAM');
      const stream = Boolean(parsed.stream);

      // Slight deterministic delay so latency is > 0ms
      await new Promise((r) => setTimeout(r, 25));

      const replyText = userPromptText.includes('Edited prompt')
        ? `Edited response from ${model}: ${userPromptText}`
        : `Echo from ${model}: ${userPromptText || 'OK'} (history=${messages.length})`;

      if (!stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `chatcmpl-e2e-${requestCount}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: replyText },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 14,
              completion_tokens: 18,
              total_tokens: 32,
            },
          }),
        );
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const sendChunk = (payload: unknown) => {
        if (!res.writableEnded && !res.destroyed) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };

      if (isSlow) {
        let aborted = false;
        req.on('close', () => {
          aborted = true;
        });

        for (let i = 0; i < 25; i += 1) {
          if (aborted || res.destroyed) break;
          sendChunk({
            id: `chatcmpl-slow-${requestCount}`,
            object: 'chat.completion.chunk',
            model,
            choices: [
              {
                index: 0,
                delta: i === 0 ? { role: 'assistant', content: `Slow chunk ${i} ` } : { content: `chunk-${i} ` },
                finish_reason: null,
              },
            ],
          });
          await new Promise((r) => setTimeout(r, 150));
        }

        if (!aborted && !res.destroyed) {
          sendChunk({
            id: `chatcmpl-slow-${requestCount}`,
            object: 'chat.completion.chunk',
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 25, total_tokens: 35 },
          });
          res.write('data: [DONE]\n\n');
          res.end();
        }
        return;
      }

      const words = replyText.split(' ');
      const mid = Math.max(1, Math.floor(words.length / 2));
      const part1 = words.slice(0, mid).join(' ') + (words.length > mid ? ' ' : '');
      const part2 = words.slice(mid).join(' ');

      sendChunk({
        id: `chatcmpl-e2e-${requestCount}`,
        object: 'chat.completion.chunk',
        model,
        choices: [{ index: 0, delta: { role: 'assistant', content: part1 }, finish_reason: null }],
      });
      await new Promise((r) => setTimeout(r, 20));
      if (part2) {
        sendChunk({
          id: `chatcmpl-e2e-${requestCount}`,
          object: 'chat.completion.chunk',
          model,
          choices: [{ index: 0, delta: { content: part2 }, finish_reason: null }],
        });
      }
      sendChunk({
        id: `chatcmpl-e2e-${requestCount}`,
        object: 'chat.completion.chunk',
        model,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 14, completion_tokens: 18, total_tokens: 32 },
      });
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // Other endpoints (e.g. /v1/responses, /v1/messages) return 404 for protocol auto-detection
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Not found: ${method} ${url}` } }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock AI provider server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    apiKey: VALID_API_KEY,
    get requestCount() {
      return requestCount;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
