import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isClientOriginAllowed,
  isValidProductionClientOrigin,
  parseClientOrigins,
} from '../src/config/origin.js';

describe('production frontend origin validation', () => {
  it('accepts explicit HTTPS origins and rejects insecure or path-scoped values', () => {
    assert.equal(isValidProductionClientOrigin('https://krikbuzz.vercel.app'), true);
    assert.equal(isValidProductionClientOrigin('http://krikbuzz.vercel.app'), false);
    assert.equal(isValidProductionClientOrigin('https://krikbuzz.vercel.app/path'), false);
  });

  it('parses exact allowed origins and rejects unlisted production browser origins', () => {
    const allowed = parseClientOrigins(' https://krikbuzz.vercel.app, https://scores.example.com ');
    assert.deepEqual(allowed, ['https://krikbuzz.vercel.app', 'https://scores.example.com']);
    assert.equal(isClientOriginAllowed(allowed[0], allowed, 'production'), true);
    assert.equal(isClientOriginAllowed('https://other.example.com', allowed, 'production'), false);
    assert.equal(isClientOriginAllowed(undefined, allowed, 'production'), true);
    assert.equal(isClientOriginAllowed('http://localhost:5173', allowed, 'development'), true);
  });
});
