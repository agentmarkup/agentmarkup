import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { printReport, sanitizeForTerminal } from '@agentmarkup/core';
import {
  isAbsoluteHttpUrl,
  loadConfig,
  resolveConfigFile,
  resolveOutDir,
} from './config.js';
import { AGENT_NOTE, AGENT_NOTE_FILE, mergeAgentNote } from './agent-note.js';
import { createConfig, INIT_CONFIG_FILE } from './init.js';
import { runMcp } from './mcp.js';
import {
  checkStaticOutputWithoutConfig,
  processStaticOutput,
  type ProcessMode,
  type ProcessStaticOutputResult,
} from './process.js';

const HELP = `agentmarkup — make any built static site machine-readable for LLMs and AI agents

Usage:
  agentmarkup generate [outDir] [options]   Inject + write llms.txt, markdown mirrors, JSON-LD, robots.txt, _headers
  agentmarkup check    [outDir] [options]   Validate the files already on disk (CI gate); never writes
  agentmarkup init     [dir] --site <url>   Write agentmarkup.config.mjs in the cwd from the HTML in dir (default ".")
  agentmarkup mcp      [--root <dir>]       Serve the check and the generators to a coding agent as a local MCP server on stdio

Options:
  --config <path>   Path to an agentmarkup config (.mjs/.js/.cjs). Defaults to agentmarkup.config.* in the cwd.
  --dry-run         (generate) Report planned writes without mutating any files.
                    (init) Print the config to stdout without writing it.
  --strict          (check only) Treat warnings as failures (non-zero exit).
  --site <url>      (init only, required) Absolute http(s) URL the site is published at.
  --name <text>     (init only) Site name. Defaults to the homepage og:site_name, its <title>, then the hostname.
  --force           (init only) Overwrite an existing config.
  --agents-md       (init only) Also add a note for coding agents to AGENTS.md in the cwd.
  --root <dir>      (mcp only) The only folder the server may check. Defaults to the cwd.
  -h, --help        Show this help.
  -v, --version     Show the CLI version.

Output directory resolution: explicit arg -> config "outDir" -> dist/build/out/_site.
"public/" is never auto-guessed (it is a source directory); pass it explicitly if intended.

Without a config, "check <dir>" validates only the files present in that directory.
`;

interface ParsedArgs {
  command?: string;
  outDir?: string;
  configPath?: string;
  dryRun: boolean;
  strict: boolean;
  site?: string;
  name?: string;
  force: boolean;
  agentsMd: boolean;
  root?: string;
  help: boolean;
  version: boolean;
}

const VALUE_OPTIONS: Record<
  string,
  { key: 'configPath' | 'site' | 'name' | 'root'; label: string }
> = {
  '--config': { key: 'configPath', label: 'path' },
  '--site': { key: 'site', label: 'URL' },
  '--name': { key: 'name', label: 'text' },
  '--root': { key: 'root', label: 'directory' },
};

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    dryRun: false,
    strict: false,
    force: false,
    agentsMd: false,
    help: false,
    version: false,
  };
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '-h':
      case '--help':
        parsed.help = true;
        break;
      case '-v':
      case '--version':
        parsed.version = true;
        break;
      case '--dry-run':
        parsed.dryRun = true;
        break;
      case '--strict':
        parsed.strict = true;
        break;
      case '--force':
        parsed.force = true;
        break;
      case '--agents-md':
        parsed.agentsMd = true;
        break;
      default: {
        const [, flag, inline] = arg.match(/^(--(?:config|site|name|root))(?:=([\s\S]*))?$/) ?? [];
        if (flag) {
          const raw = inline ?? argv[++i];
          // The root is a boundary: it is the folder that was named, to the letter, and named once.
          const value = flag === '--root' ? raw : raw?.trim();
          if (!value?.trim() || (inline === undefined && value.startsWith('-'))) {
            throw new Error(`${flag} requires a ${VALUE_OPTIONS[flag].label} argument`);
          }
          if (flag === '--root' && parsed.root !== undefined) {
            throw new Error('--root was given more than once');
          }
          parsed[VALUE_OPTIONS[flag].key] = value;
        } else if (arg.startsWith('-')) {
          throw new Error(`Unknown option: ${arg}`);
        } else {
          positionals.push(arg);
        }
      }
    }
  }

  parsed.command = positionals[0];
  parsed.outDir = positionals[1];
  if (parsed.command === 'mcp') {
    if (positionals.length > 1) {
      throw new Error('mcp takes no directory argument. Pass the folder with --root <dir>');
    }
    const foreign = (
      [
        ['dryRun', '--dry-run is only supported by generate and init'],
        ['strict', '--strict is only supported by check'],
        ['configPath', '--config is only supported by generate and check'],
        ['site', '--site is only supported by init'],
        ['name', '--name is only supported by init'],
        ['force', '--force is only supported by init'],
        ['agentsMd', '--agents-md is only supported by init'],
      ] as const
    ).find(([option]) => parsed[option]);
    if (foreign) throw new Error(foreign[1]);
  } else if (parsed.command && parsed.root !== undefined) {
    throw new Error('--root is only supported by mcp');
  }
  if (positionals.length > 2) {
    throw new Error('Expected at most one output directory');
  }
  if ((parsed.command === 'generate' || parsed.command === 'init') && parsed.strict) {
    throw new Error('--strict is only supported by check');
  }
  if (parsed.command === 'check' && parsed.dryRun) {
    throw new Error('--dry-run is only supported by generate and init');
  }
  if (parsed.command === 'init' && parsed.configPath !== undefined) {
    throw new Error('--config is only supported by generate and check');
  }
  if (parsed.command === 'generate' || parsed.command === 'check') {
    for (const option of ['site', 'name', 'force'] as const) {
      if (parsed[option]) {
        throw new Error(`--${option} is only supported by init`);
      }
    }
    if (parsed.agentsMd) {
      throw new Error('--agents-md is only supported by init');
    }
  }
  return parsed;
}

/**
 * Run the CLI and return a process exit code. Kept as a pure function (no `process.exit`)
 * so it is fully testable end-to-end without spawning a subprocess.
 */
export async function run(
  argv: string[],
  options: { cwd?: string; version?: string; stdin?: Readable; stdout?: Writable } = {}
): Promise<number> {
  const cwd = options.cwd ?? process.cwd();

  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    return 2;
  }

  if (args.version) {
    process.stdout.write(`${options.version ?? '0.0.0'}\n`);
    return 0;
  }

  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (!args.command) {
    process.stdout.write(HELP);
    return 2;
  }

  if (args.command === 'init') {
    return runInit(args, cwd);
  }

  if (args.command === 'mcp') {
    // The streams are options so tests can drive the server without a subprocess.
    return runMcp({
      root: args.root,
      cwd,
      version: options.version ?? '0.0.0',
      stdin: options.stdin ?? process.stdin,
      stdout: options.stdout ?? process.stdout,
    });
  }

  if (args.command !== 'generate' && args.command !== 'check') {
    process.stderr.write(`Unknown command: ${sanitizeForTerminal(args.command)}\n\n${HELP}`);
    return 2;
  }

  const mode: ProcessMode =
    args.command === 'check' ? 'check' : args.dryRun ? 'dry-run' : 'generate';

  const withoutConfig =
    mode === 'check' && !args.configPath && !resolveConfigFile(undefined, cwd);
  if (withoutConfig && !args.outDir) {
    process.stderr.write(
      'No agentmarkup config found, so check needs a directory: agentmarkup check <dir>\n'
    );
    return 2;
  }

  let result: ProcessStaticOutputResult;
  try {
    if (withoutConfig) {
      const outDir = resolveOutDir({ argOutDir: args.outDir, cwd });
      result = await checkStaticOutputWithoutConfig(outDir);
      process.stdout.write(
        'No agentmarkup config found: checked only the emitted files. Add a config with "agentmarkup init" to compare the output against the intended setup.\n'
      );
      if (result.llmsTxtStatus === 'none') {
        process.stdout.write('  info: no llms.txt in this directory\n');
      }
      return finish(result, args.strict);
    }

    const { config, outDir: configOutDir } = await loadConfig({
      configPath: args.configPath,
      cwd,
    });
    const outDir = resolveOutDir({
      argOutDir: args.outDir,
      configOutDir,
      cwd,
    });
    result = await processStaticOutput(config, { outDir, mode });
  } catch (error) {
    process.stderr.write(`agentmarkup: ${errorMessage(error)}\n`);
    return 1;
  }

  return finish(result, args.strict);
}

function finish(result: ProcessStaticOutputResult, strict: boolean): number {
  const failed =
    result.mode === 'check' &&
    (result.errorCount > 0 || (strict && result.warningCount > 0));
  report(result, failed);
  return failed ? 1 : 0;
}

async function runInit(args: ParsedArgs, cwd: string): Promise<number> {
  if (!args.site || !isAbsoluteHttpUrl(args.site)) {
    process.stderr.write(
      args.site
        ? `--site must be an absolute http(s) URL (got ${sanitizeForTerminal(JSON.stringify(args.site))})\n`
        : 'init requires --site <url>, for example --site https://example.com\n'
    );
    return 2;
  }

  try {
    const existing = resolveConfigFile(undefined, cwd);
    if (existing && !args.force && !args.dryRun) {
      throw new Error(`Config already exists: ${existing}. Pass --force to overwrite it.`);
    }

    const { source, pageCount, insideDir } = await createConfig({
      dir: resolveOutDir({ argOutDir: args.outDir ?? '.', cwd }),
      cwd,
      site: args.site,
      name: args.name,
    });
    if (insideDir) {
      process.stderr.write(
        `warning: ${INIT_CONFIG_FILE} sits in the folder that gets uploaded. Run init from the parent folder to avoid that.\n`
      );
    }
    if (args.dryRun) {
      process.stdout.write(source);
      if (args.agentsMd) {
        process.stderr.write(`dry-run: ${AGENT_NOTE_FILE} is not written\n`);
      }
      return 0;
    }

    // Read AGENTS.md before writing anything, so a problem there leaves no half-done setup.
    const notePath = join(cwd, AGENT_NOTE_FILE);
    const noteBefore = args.agentsMd ? await readIfPresent(notePath) : undefined;
    const note = args.agentsMd ? mergeAgentNote(noteBefore) : undefined;

    await writeFile(join(cwd, INIT_CONFIG_FILE), source, {
      encoding: 'utf8',
      flag: args.force ? 'w' : 'wx',
    });
    process.stdout.write(
      `Wrote ${INIT_CONFIG_FILE} (${pageCount} page(s)). Review it, then run "agentmarkup generate".\n`
    );
    if (note === undefined) {
      process.stdout.write(
        `To have coding agents keep these files current, add this line to ${AGENT_NOTE_FILE} or CLAUDE.md, or let init write it with --agents-md:\n  ${AGENT_NOTE}\n`
      );
    } else {
      if (note === noteBefore) {
        process.stdout.write(`${AGENT_NOTE_FILE} already has the agentmarkup note.\n`);
      } else {
        await writeFile(notePath, note, 'utf8');
        process.stdout.write(`Added the agentmarkup note to ${AGENT_NOTE_FILE}.\n`);
      }
      const claudeMd = await readIfPresent(join(cwd, 'CLAUDE.md'));
      if (claudeMd !== undefined && !claudeMd.includes(`@${AGENT_NOTE_FILE}`)) {
        process.stdout.write(
          `CLAUDE.md is present, so Claude Code does not read ${AGENT_NOTE_FILE} by itself. Add the line "@${AGENT_NOTE_FILE}" to CLAUDE.md.\n`
        );
      }
    }
    if (existing && basename(existing) !== INIT_CONFIG_FILE) {
      process.stderr.write(
        `warning: ${sanitizeForTerminal(existing)} is still present; ${INIT_CONFIG_FILE} takes precedence over it.\n`
      );
    }
    return 0;
  } catch (error) {
    process.stderr.write(`agentmarkup: ${errorMessage(error)}\n`);
    return 1;
  }
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function report(result: ProcessStaticOutputResult, failed: boolean): void {
  if (result.mode === 'check') {
    for (const finding of result.validationResults) {
      const prefix = finding.severity === 'error' ? 'error' : 'warning';
      const where = finding.path ? ` (${sanitizeForTerminal(finding.path)})` : '';
      process.stdout.write(`  ${prefix}: ${sanitizeForTerminal(finding.message)}${where}\n`);
    }
    const status =
      failed ? 'FAILED' : result.warningCount > 0 ? 'PASSED (warnings)' : 'PASSED';
    process.stdout.write(
      `\nagentmarkup check ${status} — ${result.htmlFilesProcessed} page(s), ${result.errorCount} error(s), ${result.warningCount} warning(s)\n`
    );
    return;
  }

  if (result.mode === 'dry-run') {
    process.stdout.write('agentmarkup (dry-run): no files were written\n');
  }

  printReport({
    label: '@agentmarkup/cli',
    agentCardStatus: result.agentCardStatus,
    llmsTxtEntries: result.llmsTxtEntries,
    llmsTxtSections: result.llmsTxtSections,
    llmsTxtStatus: result.llmsTxtStatus,
    llmsFullTxtEntries: result.llmsFullTxtEntries,
    llmsFullTxtStatus: result.llmsFullTxtStatus,
    jsonLdPages: result.jsonLdPages,
    markdownPages: result.markdownPages,
    markdownPagesStatus: result.markdownPagesStatus,
    markdownCanonicalHeadersCount: result.markdownCanonicalHeadersCount,
    markdownCanonicalHeadersStatus: result.markdownCanonicalHeadersStatus,
    crawlersConfigured: result.crawlersConfigured,
    robotsTxtStatus: result.robotsTxtStatus,
    contentSignalHeadersStatus: result.contentSignalHeadersStatus,
    validationResults: result.validationResults,
  });
}

/** One line for stderr: messages can quote file names and config values. */
export function errorMessage(error: unknown): string {
  return sanitizeForTerminal(error instanceof Error ? error.message : String(error));
}
