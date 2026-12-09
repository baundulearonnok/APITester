import { describe, expect, it } from 'vitest';
import {
  CompareRequestSchema,
  ConfigurationExportRequestSchema,
  CreateProviderInputSchema,
  NormalizedChatRequestSchema,
  NormalizedStreamEventSchema,
  ProtocolDetectionResultSchema,
  ProviderSchema,
  QuickConnectRequestSchema,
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
    expect(parsed.tlsVerify).toBe(true);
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

  it('validates workbench quick-connect, detection, compare, and secret export guardrails', () => {
    const qc = QuickConnectRequestSchema.parse({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-1234',
    });
    expect(qc.detectionMode).toBe('auto');
    expect(qc.tlsVerify).toBe(true);

    const detection = ProtocolDetectionResultSchema.parse({
      normalizedBaseUrl: 'https://api.openai.com/v1',
      detectedProtocol: 'openai_compatible',
      detectedAuthScheme: 'bearer',
      confidence: 'high',
      endpoints: {
        models: 'supported',
        chatCompletions: 'supported',
        responses: 'supported',
        anthropicMessages: 'unsupported',
      },
      authValid: true,
      httpStatus: 200,
      responseTimeMs: 145,
      evidence: ['GET /models returned 200'],
      detectedAt: new Date().toISOString(),
    });
    expect(detection.endpoints.models).toBe('supported');

    const compare = CompareRequestSchema.parse({
      prompt: 'Explain SSE in one sentence.',
      targets: [
        { providerId: 'p1', modelKey: 'gpt-4o-mini' },
        { providerId: 'p2', modelKey: 'claude-3-5-sonnet-latest' },
      ],
    });
    expect(compare.targets).toHaveLength(2);

    expect(() =>
      ConfigurationExportRequestSchema.parse({
        includeSecrets: true,
        confirmSecretExport: false,
      }),
    ).toThrow();

    const safeExport = ConfigurationExportRequestSchema.parse({
      includeSecrets: true,
      confirmSecretExport: true,
    });
    expect(safeExport.includeSecrets).toBe(true);
  });
});
