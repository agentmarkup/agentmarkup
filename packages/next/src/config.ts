import type { AgentMarkupConfig } from '@agentmarkup/core';

// Both build entries need this protocol. Importing the public entry from the
// adapter moves its core re-exports into a shared chunk during bundling.
export const AGENTMARKUP_NEXT_CONFIG_ENV = 'AGENTMARKUP_NEXT_CONFIG';
export const AGENTMARKUP_NEXT_PREVIOUS_ADAPTER_ENV =
  'AGENTMARKUP_NEXT_PREVIOUS_ADAPTER';

export function encodeAgentmarkupConfig(config: AgentMarkupConfig): string {
  return Buffer.from(JSON.stringify(config), 'utf8').toString('base64url');
}

export function decodeAgentmarkupConfig(encoded: string): AgentMarkupConfig {
  return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AgentMarkupConfig;
}
