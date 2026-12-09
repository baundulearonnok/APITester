import { describe, expect, it } from 'vitest';
import {
  CreateProviderInputSchema,
  NormalizedChatRequestSchema,
  NormalizedStreamEventSchema,
  ProviderSchema,
} from './index.js';

describe('@modelpilot/shared contracts', () => {
  it('validates provider creation inputs with safe defaults', () => {
    const parsed = CreateProviderInputSchema.parse({
      name: 'OpenAI Production',
      protocol: 'openai_compatible',
      baseUrl: 'https://api.openai.com/v1',
    });

    expect(parsed.authScheme).toBe('bearer');
    expect(parsed.allowPrivateNetwork).toBe(false);
    expect(parsed.timeoutMs).toBe(60_000);
    expect(parsed.enabled).toBe(true);
  });

  it('rejects invalid base URLs on ProviderSchema', () => {
    expect(() =>
      ProviderSchema.parse({
        id: 'prov_1',
        name: 'Bad',
        slug: 'bad',
        protocol: 'openai_compatible',
        baseUrl: 'not-a-url',
        authScheme: 'bearer',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    ).toThrow();
  });

  it('validates normalized chat requests and stream events', () => {
    const chatReq = NormalizedChatRequestSchema.parse({
      providerId: 'prov_1',
      modelKey: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'ping' }],
    });

    expect(chatReq.parameters.stream).toBe(true);
    expect(chatReq.saveToHistory).toBe(true);

    const deltaEvent = NormalizedStreamEventSchema.parse({
      type: 'delta',
      text: 'pong',
    });

    expect(deltaEvent.type).toBe('delta');
  });
});
