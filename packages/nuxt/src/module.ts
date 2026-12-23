import { defineNuxtModule } from '@nuxt/kit';
import type { NuxtModule } from '@nuxt/schema';
import { printReport } from '@agentmarkup/core';
import type { AgentMarkupConfig } from '@agentmarkup/core';
import { processStaticOutput } from './process.js';

export * from '@agentmarkup/core';
export {
  processStaticOutput,
  type ProcessMode,
  type ProcessStaticOutputOptions,
  type ProcessStaticOutputResult,
} from './process.js';

/** Module options are the standard agentmarkup config under the `agentmarkup` key. */
export type ModuleOptions = AgentMarkupConfig;

/**
 * Minimal structural shapes for the Nuxt/Nitro objects this module touches. We
 * avoid a hard dependency on `nuxt` types so the package builds against `@nuxt/kit`
 * alone; the real Nuxt/Nitro instances satisfy these at runtime.
 */
interface NitroLike {
  options: { output?: { publicDir?: string } };
  hooks: { hook(name: 'prerender:done', fn: () => void | Promise<void>): void };
}

interface NuxtLike {
  hook(
    name: 'nitro:init' | 'nitro:build:public-assets',
    fn: (nitro: NitroLike) => void | Promise<void>
  ): void;
}

/** Process prerendered HTML once Nitro has also copied the site's public assets. */
export function registerAgentmarkup(nuxt: NuxtLike, config: AgentMarkupConfig): void {
  const prerendered = new WeakSet<NitroLike>();
  nuxt.hook('nitro:init', (nitro) => {
    nitro.hooks.hook('prerender:done', () => {
      prerendered.add(nitro);
    });
  });

  // Writing at prerender:done would shadow files that Nitro copies from public/ later.
  nuxt.hook('nitro:build:public-assets', async (nitro) => {
    const outDir = nitro.options.output?.publicDir;
    if (!outDir || !prerendered.delete(nitro)) return;

    const result = await processStaticOutput(config, { outDir, mode: 'generate' });
    printReport({ label: '@agentmarkup/nuxt', ...result });
  });
}

// Explicit annotation (not just the inferred return) so the emitted .d.ts does not
// reference @nuxt/schema by a non-portable .pnpm path (TS2742).
const agentmarkupModule: NuxtModule<ModuleOptions> = defineNuxtModule<ModuleOptions>({
  meta: {
    name: '@agentmarkup/nuxt',
    configKey: 'agentmarkup',
    compatibility: { nuxt: '>=4.0.0' },
  },
  setup(options, nuxt) {
    registerAgentmarkup(nuxt as unknown as NuxtLike, options as AgentMarkupConfig);
  },
});

export default agentmarkupModule;
