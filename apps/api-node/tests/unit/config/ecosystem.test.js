import { describe, expect, it } from '@jest/globals';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { apps } = require('../../../../ecosystem.config.js');
const nodeApi = apps.find((app) => app.name === 'messagebox-api-node');

// The Node API reads SERVER_PORT (validateEnv.js); a PORT entry would be silently ignored
describe('PM2 ecosystem config for the Node API', () => {
  it.each(['env', 'env_production'])('sets SERVER_PORT, not PORT, in %s', (block) => {
    expect(nodeApi[block].SERVER_PORT).toEqual(expect.any(Number));
    expect(nodeApi[block]).not.toHaveProperty('PORT');
  });

  it('uses different ports for development and production', () => {
    expect(nodeApi.env.SERVER_PORT).toBe(3000);
    expect(nodeApi.env_production.SERVER_PORT).toBe(3001);
  });
});
