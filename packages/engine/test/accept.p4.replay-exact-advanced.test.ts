import { describe, it } from 'vitest';
import { expectShardPartition, replayAdvancedCase, SCENARIO_TIMEOUT_MS, scenariosOfShard } from './replay-exact.harness.js';

const shard = 'accept.p4.replay-exact-advanced.test.ts';

describe('Exact journal replay in cybersecurity and CCNP labs', () => {
  it('keeps every published scenario in exactly one replay suite', () => expectShardPartition(shard));
  for (const lab of scenariosOfShard(shard)) {
    it(`${lab.name} replays each input and the final state and trace`, () => replayAdvancedCase(lab), SCENARIO_TIMEOUT_MS);
  }
});
