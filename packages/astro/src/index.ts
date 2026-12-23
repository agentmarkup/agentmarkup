import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';
import { printReport, type AgentMarkupConfig } from '@agentmarkup/core';
import { processStaticOutput } from '@agentmarkup/core/node';

export * from '@agentmarkup/core';

export function agentmarkup(config: AgentMarkupConfig): AstroIntegration {
  let publicDir: string | undefined;

  return {
    name: 'agentmarkup',
    hooks: {
      'astro:config:done': ({ config: resolvedConfig }) => {
        publicDir = fileURLToPath(resolvedConfig.publicDir);
      },

      'astro:build:done': async ({ dir }) => {
        const result = await processStaticOutput(config, {
          outDir: fileURLToPath(dir),
          publicDir,
          mode: 'generate',
        });
        printReport({ label: '@agentmarkup/astro', ...result });
      },
    },
  };
}
