import { describe, expect, it } from 'vitest';
import { cn, formatLatencyMs, formatTokenCount } from './utils.js';

describe('web utils', () => {
  it('merges class names cleanly', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
  });

  it('formats latency and token counts', () => {
    expect(formatLatencyMs(420)).toBe('420 ms');
    expect(formatLatencyMs(1250)).toBe('1.25 s');
    expect(formatLatencyMs(null)).toBe('—');
    expect(formatTokenCount(12345)).toBe('12,345');
  });
});
