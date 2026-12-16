import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError } from './api';
import { OUT_OF_DATE, errorText } from './blocks';

describe('errorText', () => {
  it('says the app is out of date when a response fails schema parsing', () => {
    const result = z.object({ days: z.array(z.string()) }).safeParse({ days: 'nope' });
    expect(result.success).toBe(false);
    expect(errorText(result.error)).toBe(OUT_OF_DATE);
  });

  it('says the server cannot be reached for network failures', () => {
    expect(errorText(new TypeError('Failed to fetch'))).toBe('Cannot reach the server.');
    expect(errorText(new ApiError(502, 'http_error'))).toBe('Cannot reach the server.');
  });

  it('gives a generic message for anything else', () => {
    expect(errorText(new Error('boom'))).toMatch(/Something went wrong/);
  });
});
