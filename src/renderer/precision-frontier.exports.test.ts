import { describe, expect, it } from 'vitest';

import {
  assessPrecisionFrontier,
  createManualPrecisionTarget,
  DEFAULT_LOCK_REFERENCE_BIND_ACTION,
} from './index';
import {
  checkReferenceDomainExit,
  createReferenceAtlas,
  createReferenceDomainTarget,
} from '../fractal';

describe('deep-resolve public exports', () => {
  it('publishes the agreed KeyG binding through the renderer barrel', () => {
    expect(DEFAULT_LOCK_REFERENCE_BIND_ACTION.defaultBinding).toEqual({
      code: 'KeyG',
      key: 'g',
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });
    expect(DEFAULT_LOCK_REFERENCE_BIND_ACTION.allowedPhase).toBe('prompt');
    expect(typeof assessPrecisionFrontier).toBe('function');
    expect(typeof createManualPrecisionTarget).toBe('function');
  });

  it('publishes atlas construction and checking through the fractal barrel', () => {
    expect(createReferenceAtlas()).toEqual({
      revision: 0,
      activeDomainId: null,
      domains: [],
    });
    expect(typeof createReferenceDomainTarget).toBe('function');
    expect(typeof checkReferenceDomainExit).toBe('function');
  });
});

