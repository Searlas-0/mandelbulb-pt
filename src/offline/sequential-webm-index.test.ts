import { describe, expect, it } from 'vitest';

import { createSequentialWebMEncoder, SEQUENTIAL_WEBM_FRAME_RATE } from '.';

describe('sequential WebM public exports', () => {
  it('exposes the encoder API through the offline barrel', () => {
    expect(SEQUENTIAL_WEBM_FRAME_RATE).toBe(30);
    expect(createSequentialWebMEncoder).toBeTypeOf('function');
  });
});
