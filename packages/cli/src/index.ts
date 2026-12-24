export * from '@agentmarkup/core';

export {
  processStaticOutput,
  checkStaticOutputWithoutConfig,
  listStaticPages,
  type ProcessMode,
  type ProcessStaticOutputOptions,
  type ProcessStaticOutputResult,
  type StaticPage,
} from './process.js';
export {
  loadConfig,
  resolveOutDir,
  type AgentMarkupCliConfig,
  type LoadedConfig,
} from './config.js';
export { createConfig, type CreatedConfig } from './init.js';
export { run, parseArgs } from './cli.js';
