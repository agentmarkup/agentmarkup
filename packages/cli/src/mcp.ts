import { once } from 'node:events';
import { lstat, opendir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import {
  generateCrawlerRules,
  generateLlmsTxt,
  markdownFileNameFromHtmlFile,
  patchRobotsTxt,
  type AgentMarkupConfig,
  type AiCrawlersConfig,
  type LlmsTxtSection,
  type ValidationResult,
} from '@agentmarkup/core';
import { isAbsoluteHttpUrl } from './config.js';

// A local MCP server over stdio, written against the specification instead of an SDK
// so the CLI gains no dependency. It never loads an agentmarkup config: a config is a
// JavaScript file, and the folder to check is chosen by an agent.

/**
 * Protocol revisions, newest first. From 2026-07-28 on ("modern") every request names
 * its revision in `_meta` and there is no handshake. Older ones ("legacy") open with
 * `initialize`. Both are served from the same process.
 */
const MODERN_VERSIONS = ['2026-07-28'];
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
/** The only revision with JSON-RPC batches. */
const BATCH_VERSION = '2025-03-26';
/** The only supported revision whose tools have no annotations. */
const NO_ANNOTATIONS_VERSION = '2024-11-05';

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/**
 * Longest accepted incoming message. Every byte before the newline counts, a carriage
 * return included.
 */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
/** Most messages in one batch, under the one revision that has batches. */
export const MAX_BATCH_ITEMS = 100;
export const MAX_LISTED_FINDINGS = 200;
/** Longest text of one listed finding, before the page path in brackets. */
export const MAX_FINDING_CHARS = 500;

/** What one check_site_files call may read. A folder over any limit is refused unread. */
export interface CheckLimits {
  /** Largest single file, in bytes. */
  maxFileBytes: number;
  /** Largest sum of the sizes of all files the check reads, in bytes. */
  maxTotalBytes: number;
  /** Most HTML files. */
  maxPages: number;
  /** Most files and folders the walk over the folder may meet. */
  maxEntries: number;
  /** Longest time the check of the files may run, in milliseconds. */
  maxCheckMs: number;
}

export const MAX_CHECKED_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_CHECKED_TOTAL_BYTES = 64 * 1024 * 1024;
export const MAX_CHECKED_PAGES = 5_000;
export const MAX_WALKED_ENTRIES = 50_000;
export const MAX_CHECK_MS = 20_000;
export const CHECK_LIMITS: CheckLimits = {
  maxFileBytes: MAX_CHECKED_FILE_BYTES,
  maxTotalBytes: MAX_CHECKED_TOTAL_BYTES,
  maxPages: MAX_CHECKED_PAGES,
  maxEntries: MAX_WALKED_ENTRIES,
  maxCheckMs: MAX_CHECK_MS,
};

/** A longer path names no folder this server can open, so it is answered without asking the file system. */
const MAX_PATH_CHARS = 4_096;

/** The files the check reads by name, from the top of the folder. */
const TOP_LEVEL_FILES = ['llms.txt', 'robots.txt'];

const MAX_SECTIONS = 50;
const MAX_ENTRIES_PER_SECTION = 500;
/** The tool list only changes with the installed CLI version. */
const LIST_TTL_MS = 3_600_000;

const SERVER_NAME = 'agentmarkup';
const INSTRUCTIONS =
  'agentmarkup: deterministic tools for making a website readable by AI crawlers and agents (llms.txt, JSON-LD, AI crawler rules, markdown copies of pages).';

type Json = Record<string, unknown>;

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

type Outcome = { result: Json } | { error: RpcError };

interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError: boolean;
}

export interface McpContext {
  /** Real path of the only folder check_site_files may read. */
  root: string;
  /** The same folder as the command line named it, which can be a path through a link. */
  rootAsGiven: string;
  /** Reported as the server version. */
  version: string;
  /** Revision agreed by `initialize`, or null before any handshake. */
  legacyVersion: string | null;
  limits: CheckLimits;
}

// None of the tools writes a file or reaches outside this machine.
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

// Names, descriptions and schemas are kept as they were in the measured prototype, except
// for sentences that said something the tool does not do.
const TOOLS = [
  {
    name: 'check_site_files',
    description:
      'Deterministic, read-only check of a folder of website files (a build output folder or hand-written HTML) for machine-readability by AI crawlers and agents. Validates llms.txt format, every JSON-LD block in every page, robots.txt syntax, markdown copies of pages and thin HTML. Returns each finding as an error or warning, with the page path it applies to (for example /guide for guide/index.html or guide.html); llms.txt and robots.txt findings name the file in the message. Findings quote text from the checked files. No score and no network access. Run it after writing or changing these files, fix what it reports, then run it again.',
    inputSchema: {
      type: 'object',
      properties: {
        directory: {
          type: 'string',
          description:
            'Path of the folder to check: absolute, or relative to the server root. It must be inside the server root.',
        },
      },
      required: ['directory'],
    },
  },
  {
    name: 'generate_llms_txt',
    description:
      'Generate a spec-compliant llms.txt (llmstxt.org format) from a site name, description and sections of links. Returns the file text; it does not write anything.',
    inputSchema: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'Absolute site URL, for example https://example.com' },
        name: { type: 'string' },
        description: { type: 'string' },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              entries: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    title: { type: 'string' },
                    url: { type: 'string' },
                    description: { type: 'string' },
                  },
                  required: ['title', 'url'],
                },
              },
            },
            required: ['title', 'entries'],
          },
        },
      },
      required: ['site', 'name', 'sections'],
    },
  },
  {
    name: 'ai_crawler_robots_rules',
    description:
      'Add or update AI crawler rules in a robots.txt, for the crawler names you pass. Current names include GPTBot and ClaudeBot (training crawlers), OAI-SearchBot and Claude-SearchBot (search crawlers), ChatGPT-User and Claude-User (user-triggered fetchers). Names are written as given. Existing rules are kept; the managed block is replaced in place. A "disallow" that an "Allow: /" outside the managed block overrides comes back as a tool error that names the crawler. Returns the new robots.txt text; it does not write anything.',
    inputSchema: {
      type: 'object',
      properties: {
        existing_robots_txt: { type: 'string', description: 'Current robots.txt content, or empty' },
        rules: {
          type: 'object',
          description:
            'Crawler name to "allow" or "disallow", for example {"GPTBot":"disallow","OAI-SearchBot":"allow"}',
          additionalProperties: { type: 'string', enum: ['allow', 'disallow'] },
        },
      },
      required: ['rules'],
    },
  },
];

const TOOL_HANDLERS: Record<string, (args: Json, context: McpContext) => ToolResult | Promise<ToolResult>> = {
  check_site_files: checkSiteFiles,
  generate_llms_txt: generateLlmsTxtTool,
  ai_crawler_robots_rules: aiCrawlerRobotsRules,
};

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Text that can quote a file or an argument, as one line: every kind of line end
 * becomes a space, and control and format characters (colour codes, direction
 * overrides, zero-width and tag characters) are dropped. Tabs stay.
 */
function singleLine(text: string): string {
  return text.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ').replace(/[^\P{Cc}\t]|\p{Cf}/gu, '');
}

function clip(text: string, max = 200): string {
  if (text.length <= max) return text;
  // Never through the middle of a character that takes two code units.
  const end = /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max;
  return `${text.slice(0, end)}...`;
}

/** First line of an error, so a stack or a multi-line message never reaches the client. */
function errorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return clip(singleLine(message.split(/[\r\n\u0085\u2028\u2029]/, 1)[0] ?? ''), 500);
}

/** The result of a tool that worked. Generated file text is returned as it is. */
function toolText(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: false };
}

/** A reason the model can act on, always one line. */
function toolError(text: string): ToolResult {
  return { content: [{ type: 'text', text: singleLine(text) }], isError: true };
}

function invalidParams(message: string): Outcome {
  return { error: { code: INVALID_PARAMS, message } };
}

/**
 * `id` is undefined when the id of the request could not be read. JSON-RPC 2.0 would
 * send `"id": null` then. No MCP revision's schema allows null, and 2025-11-25 and
 * 2026-07-28 make the member optional for this case, so it is left out: clients check
 * messages against the MCP schema.
 */
function errorResponse(id: string | number | undefined, code: number, message: string): Json {
  return { jsonrpc: '2.0', ...(id === undefined ? {} : { id }), error: { code, message } };
}

/** True when `target` is `root` or below it. Both must already be real paths. */
export function isInsideRoot(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot === '' || (!isAbsolute(fromRoot) && fromRoot.split(sep)[0] !== '..');
}

/** The text check_site_files returns: one line per finding, then the status line. */
export function formatCheckResult(result: {
  validationResults: ValidationResult[];
  htmlFilesProcessed: number;
  errorCount: number;
  warningCount: number;
}): string {
  let findings = result.validationResults;
  const hidden = Math.max(0, findings.length - MAX_LISTED_FINDINGS);
  if (hidden > 0) {
    // Errors decide the status, so the cut must not leave them behind a wall of warnings.
    findings = [
      ...findings.filter((finding) => finding.severity === 'error'),
      ...findings.filter((finding) => finding.severity !== 'error'),
    ].slice(0, MAX_LISTED_FINDINGS);
  }

  // A finding can quote the file it is about, so its length is the author's choice.
  const lines = findings.map(
    (finding) =>
      `${finding.severity}: ${clip(singleLine(finding.message), MAX_FINDING_CHARS)}${finding.path ? ` (${shownName(finding.path)})` : ''}`
  );
  if (hidden > 0) lines.push(`... and ${hidden} more finding(s) not listed`);
  if (lines.length > 0) lines.push('');

  const status =
    result.errorCount > 0 ? 'FAILED' : result.warningCount > 0 ? 'PASSED with warnings' : 'PASSED';
  lines.push(
    `${status}: ${result.htmlFilesProcessed} page(s), ${result.errorCount} error(s), ${result.warningCount} warning(s)`
  );
  return lines.join('\n');
}

const wholeNumber = (value: number): string => value.toLocaleString('en-US');

function formatBytes(bytes: number): string {
  const mebibytes = bytes / (1024 * 1024);
  return Number.isInteger(mebibytes) && mebibytes > 0
    ? `${mebibytes} MiB`
    : `${wholeNumber(bytes)} bytes`;
}

/** A name from the checked folder, or an argument, as a message shows it: on one line and not too long. */
function shownName(path: string): string {
  return clip(singleLine(path));
}

/**
 * Looks at what a call would open at `path`, a path below `dir`, without opening it
 * and without following a link. `from` is the entry of the folder the read comes from.
 * Returns the size in bytes, 0 when nothing is there, or the reason the call is refused.
 */
async function inspectReadPath(
  dir: string,
  path: string,
  from: string,
  realFolders: Set<string>,
  maxFileBytes: number
): Promise<number | string> {
  const parts = path.split(sep);
  let at = '';
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const last = index === parts.length - 1;
    // The walk has already seen that this one is a folder and not a link.
    if (!last && realFolders.has(at)) continue;

    let entry;
    try {
      entry = await lstat(join(dir, at));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 0;
      throw error;
    }
    if (entry.isSymbolicLink()) {
      return `Refused: ${shownName(at)} is a symbolic link, and this server reads no file through a link. Replace the link with what it points to, or remove it.`;
    }
    if (!last) {
      // A read below something that is not a folder cannot work, so it is named here.
      if (!entry.isDirectory()) {
        return `Refused: ${shownName(from)} would have its Markdown copy below ${shownName(at)}, which is not a folder. Rename or remove the page.`;
      }
      continue;
    }
    if (!entry.isFile()) {
      return `Refused: ${shownName(at)} is not a regular file, so it cannot be checked.`;
    }
    if (entry.size > maxFileBytes) {
      return `Refused: ${shownName(at)} is ${formatBytes(entry.size)}, over the limit of ${formatBytes(maxFileBytes)} for one file.`;
    }
    return entry.size;
  }
  return 0;
}

/**
 * Decides whether a folder may be checked, before any file in it is opened. One call
 * reads every regular `.html` file in the folder and in each subfolder that is not a
 * link, the Markdown copies of each page, and llms.txt and robots.txt at the top. This
 * pass finds those same files by listing folders and asking for the type and size of
 * entries, never following a link. The limits bound what one call reads. How long the
 * check then runs is bound by the time limit in runCheck.
 *
 * Where there is an llms.txt, its links are looked up as files below the folder, so
 * no symbolic link in the folder may lead out of it.
 *
 * `dir` must be a real path. Returns null when the folder may be checked, otherwise
 * the one-line reason.
 *
 * This answer and the read that follows are not atomic: a file can change between
 * them. That is accepted for a local tool run by the user who owns the files.
 */
export async function findCheckRefusal(
  dir: string,
  limits: CheckLimits = CHECK_LIMITS
): Promise<string | null> {
  const advice = 'Point the tool at the build output folder instead of a project root.';
  const folders = [''];
  const pages: string[] = [];
  const links: string[] = [];
  let entries = 0;

  for (let index = 0; index < folders.length; index += 1) {
    for await (const entry of await opendir(join(dir, folders[index]))) {
      entries += 1;
      if (entries > limits.maxEntries) {
        return `Refused: the folder holds more than ${wholeNumber(limits.maxEntries)} files and folders, the limit for one call. ${advice}`;
      }
      const path = join(folders[index], entry.name);
      if (entry.isSymbolicLink()) {
        links.push(path);
      } else if (entry.isDirectory()) {
        folders.push(path);
      } else if (entry.isFile() && entry.name.endsWith('.html')) {
        pages.push(path);
        if (pages.length > limits.maxPages) {
          return `Refused: the folder holds more than ${wholeNumber(limits.maxPages)} HTML files, the limit for one call. ${advice}`;
        }
      }
    }
  }
  pages.sort();

  // Each read with the entry it comes from, as paths below the folder.
  const reads: Array<[path: string, from: string]> = TOP_LEVEL_FILES.map((name) => [name, name]);
  for (const page of pages) {
    // The Markdown copies are looked up from the page path written with "/".
    const slashed = page.replace(/\\/g, '/');
    const copies = new Set([
      markdownFileNameFromHtmlFile(slashed),
      slashed.replace(/\.html$/, '.md'),
    ]);
    reads.push([page, page]);
    for (const copy of copies) reads.push([relative(dir, join(dir, copy)), page]);
  }

  const realFolders = new Set(folders);
  let total = 0;
  let llmsTxtBytes = 0;
  for (const [path, from] of reads) {
    if (!isInsideRoot(dir, join(dir, path))) {
      return `Refused: ${shownName(from)} has a name that leads outside the checked folder. Rename or remove it.`;
    }
    const size = await inspectReadPath(dir, path, from, realFolders, limits.maxFileBytes);
    if (typeof size === 'string') return size;
    if (path === 'llms.txt') llmsTxtBytes = size;
    total += size;
  }
  if (total > limits.maxTotalBytes) {
    return `Refused: the files to check hold ${formatBytes(total)} in total, over the limit of ${formatBytes(limits.maxTotalBytes)} for one call.`;
  }

  if (llmsTxtBytes > 0) {
    // A link that stays inside leads to entries this walk has seen. One that leads out,
    // or to nothing, gets the same answer whatever is at its other end.
    for (const link of links.sort()) {
      const target = await realpath(join(dir, link)).catch(() => null);
      if (target === null || !isInsideRoot(dir, target)) {
        return `Refused: ${shownName(link)} is a symbolic link that leads outside the checked folder or to nothing, and this server looks up no llms.txt link through such a link. Replace the link with what it points to, or remove it.`;
      }
    }
  }
  return null;
}

/** The fields of a check result that the tool reports. They are all a worker sends back. */
type CheckOutcome = Parameters<typeof formatCheckResult>[0];

/**
 * Runs in the worker thread: the check of the files, and nothing else. It is given as
 * source text so that the built CLI and the tests, which load the TypeScript sources,
 * start the same worker.
 */
const CHECK_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.core)
  .then((core) => core.checkStaticOutputWithoutConfig(workerData.dir))
  .then(
    (result) =>
      parentPort.postMessage({
        result: {
          validationResults: result.validationResults,
          htmlFilesProcessed: result.htmlFilesProcessed,
          errorCount: result.errorCount,
          warningCount: result.warningCount,
        },
      }),
    (error) =>
      parentPort.postMessage({
        error: { name: String(error && error.name), message: String(error && error.message) },
      })
  );
`;

/**
 * Runs the check of `dir` in a worker thread and stops it after `maxMs`, so that one
 * call cannot hold the server for longer. A thread can be stopped, a call on this
 * thread could not. Resolves with the result, or with 'timeout'.
 */
function checkInWorker(dir: string, maxMs: number): Promise<CheckOutcome | 'timeout'> {
  if (typeof import.meta.resolve !== 'function') {
    throw new Error(`check_site_files needs Node.js 20.6 or later, this is ${process.version}`);
  }
  const core = import.meta.resolve('@agentmarkup/core/node');

  return new Promise((done, fail) => {
    // Its stdout and stderr are kept apart from the ones of this process, which carry the protocol.
    const worker = new Worker(CHECK_WORKER, {
      eval: true,
      workerData: { core, dir },
      stdout: true,
      stderr: true,
    });
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().then(finish, finish);
    };
    const timer = setTimeout(() => settle(() => done('timeout')), maxMs);
    worker.once('message', (message: { result?: CheckOutcome; error?: { name: string; message: string } }) =>
      settle(() => {
        if (message.result) return done(message.result);
        const error = new Error(message.error?.message ?? 'the check failed');
        error.name = message.error?.name ?? 'Error';
        fail(error);
      })
    );
    worker.once('error', (error) => settle(() => fail(error)));
    worker.once('exit', () => settle(() => fail(new Error('the check stopped before it finished'))));
  });
}

/** Checks a folder that is known to be inside the root. `dir` is its real path. */
async function runCheck(dir: string, limits: CheckLimits): Promise<ToolResult> {
  const refusal = await findCheckRefusal(dir, limits);
  if (refusal !== null) return toolError(refusal);

  let outcome: CheckOutcome | 'timeout';
  try {
    outcome = await checkInWorker(dir, limits.maxCheckMs);
  } catch (error) {
    // More findings than fit on the stack, or a structure nested too deep to walk.
    if (error instanceof Error && error.name === 'RangeError') {
      return toolError(
        'Refused: the folder produces more findings, or JSON-LD nested more deeply, than one call can handle. Check a smaller folder, or fix the nested JSON-LD block first.'
      );
    }
    throw error;
  }
  if (outcome === 'timeout') {
    return toolError(
      `Refused: the check did not finish within ${wholeNumber(limits.maxCheckMs / 1000)} seconds, the limit for one call. Point the tool at a smaller folder.`
    );
  }
  return toolText(formatCheckResult(outcome));
}

/** The real path of `path`, and whether it is a folder. Null when nothing can be resolved there. */
async function realFolder(path: string): Promise<{ real: string; isFolder: boolean } | null> {
  try {
    const real = await realpath(path);
    return { real, isFolder: (await stat(real)).isDirectory() };
  } catch {
    return null;
  }
}

/** The real path of the nearest folder above `path` that can be resolved. */
async function nearestRealPath(path: string): Promise<string> {
  let at = path;
  for (;;) {
    at = dirname(at);
    const real = await realpath(at).catch(() => null);
    if (real !== null || dirname(at) === at) return real ?? at;
  }
}

async function checkSiteFiles(args: Json, context: McpContext): Promise<ToolResult> {
  const { directory } = args;
  if (typeof directory !== 'string' || directory.trim() === '') {
    return toolError('directory must be a non-empty string');
  }
  const { root, limits } = context;
  const requested = resolve(root, directory);
  const allow = 'Start the server with --root <dir> to allow another folder.';
  // The real path decides in the end, so a link that leaves the root is refused. What
  // an answer says must not depend on what is at a path outside the root.
  const tooLong = requested.length > MAX_PATH_CHARS;
  const folder = tooLong ? null : await realFolder(requested);

  if (!isInsideRoot(root, requested) && !isInsideRoot(context.rootAsGiven, requested)) {
    // Outside the root as written. It is still the root when it is another spelling of
    // a folder in it, through a link. Everything else gets one answer.
    if (folder?.isFolder && isInsideRoot(root, folder.real)) return runCheck(folder.real, limits);
    return toolError(
      `Refused: ${shownName(directory)} is outside ${root}, the only folder this server checks. ${allow}`
    );
  }

  // Inside the root as written. Where the path, or the part of it that exists, leads
  // out through a link, the answer is the same whether the rest exists or not.
  if (!tooLong && !isInsideRoot(root, folder?.real ?? (await nearestRealPath(requested)))) {
    return toolError(
      `Refused: ${shownName(directory)} leads outside ${root} through a symbolic link, and that is the only folder this server checks. ${allow}`
    );
  }
  if (folder === null) return toolError(`Not an existing directory: ${clip(requested, 500)}`);
  if (!folder.isFolder) return toolError(`Not a directory: ${clip(requested, 500)}`);
  return runCheck(folder.real, limits);
}

function optionalString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Returns the config for core, or the reason the arguments cannot be used. */
function readLlmsTxtArguments(args: Json): AgentMarkupConfig | string {
  const { site, name, description, sections } = args;
  if (typeof site !== 'string' || !isAbsoluteHttpUrl(site)) {
    return 'site must be an absolute http(s) URL, for example https://example.com';
  }
  // Relative links are joined onto the site, so anything after "?" or "#" would land inside them.
  if (/[?#]/.test(site)) return 'site must not have a query or a fragment (no "?" and no "#")';
  if (!nonEmptyString(name)) return 'name must be a non-empty string';
  if (!optionalString(description)) return 'description must be a string';
  if (!Array.isArray(sections)) return 'sections must be an array';
  if (sections.length === 0) return 'sections must have at least one item';
  if (sections.length > MAX_SECTIONS) return `sections has more than ${MAX_SECTIONS} items`;

  const cleanSections: LlmsTxtSection[] = [];
  for (const [s, section] of sections.entries()) {
    const at = `sections[${s}]`;
    if (!isRecord(section)) return `${at} must be an object`;
    // An empty title would come out as a heading without text.
    if (!nonEmptyString(section.title)) return `${at}.title must be a non-empty string`;
    if (!Array.isArray(section.entries)) return `${at}.entries must be an array`;
    if (section.entries.length > MAX_ENTRIES_PER_SECTION) {
      return `${at}.entries has more than ${MAX_ENTRIES_PER_SECTION} items`;
    }

    const entries: LlmsTxtSection['entries'] = [];
    for (const [e, entry] of section.entries.entries()) {
      const where = `${at}.entries[${e}]`;
      if (!isRecord(entry)) return `${where} must be an object`;
      if (!nonEmptyString(entry.title)) return `${where}.title must be a non-empty string`;
      if (!nonEmptyString(entry.url)) return `${where}.url must be a non-empty string`;
      if (!optionalString(entry.description)) return `${where}.description must be a string`;
      entries.push({
        title: entry.title,
        url: entry.url,
        description: entry.description ?? undefined,
      });
    }
    cleanSections.push({ title: section.title, entries });
  }

  return {
    site,
    name,
    description: description ?? undefined,
    llmsTxt: { sections: cleanSections },
  } as AgentMarkupConfig;
}

function generateLlmsTxtTool(args: Json): ToolResult {
  const config = readLlmsTxtArguments(args);
  if (typeof config === 'string') return toolError(`Invalid arguments: ${config}`);
  // Null is the generator's answer to a config without sections, which was refused above.
  return toolText(generateLlmsTxt(config) ?? '');
}

function aiCrawlerRobotsRules(args: Json): ToolResult {
  const { existing_robots_txt: existing, rules } = args;
  if (!optionalString(existing)) {
    return toolError('Invalid arguments: existing_robots_txt must be a string');
  }
  if (!isRecord(rules)) {
    return toolError(
      'Invalid arguments: rules must be an object of crawler name to "allow" or "disallow"'
    );
  }
  for (const [crawler, directive] of Object.entries(rules)) {
    const length = [...crawler].length;
    // A name is written into a "User-agent:" line, so it must not be able to end or split it.
    if (length < 1 || length > 100 || /[\s:#\p{Cc}]/u.test(crawler)) {
      return toolError(
        `Invalid arguments: crawler name ${JSON.stringify(clip(crawler, 120))} must be 1 to 100 characters without whitespace, control characters, ":" or "#"`
      );
    }
    if (directive !== 'allow' && directive !== 'disallow') {
      return toolError(
        `Invalid arguments: rules[${JSON.stringify(crawler)}] must be "allow" or "disallow"`
      );
    }
  }

  const patched = patchRobotsTxt(existing || null, rules as AiCrawlersConfig);

  // A rule in the managed block is not always in force: a crawler that has "Allow: /"
  // outside the block stays allowed, because Allow wins over an equal Disallow. So the
  // result is read once more the way a crawler reads it, with the two marker lines as
  // plain comments. Patching that text again adds exactly the rules that are not in force.
  const [begin, end] = generateCrawlerRules({}).split('\n');
  const plain = patched.replaceAll(begin, '#').replaceAll(end, '#');
  const again = patchRobotsTxt(plain, rules as AiCrawlersConfig);
  if (again !== plain) {
    const agent = 'User-agent: ';
    const overridden = again
      .slice(plain.trimEnd().length)
      .split('\n')
      .filter((line) => line.startsWith(agent))
      .map((line) => line.slice(agent.length));
    const names = `${overridden.slice(0, 10).join(', ')}${overridden.length > 10 ? ` and ${overridden.length - 10} more` : ''}`;
    if (!existing && overridden.every((name) => name === '*')) {
      return toolError(
        'Not applied: without existing_robots_txt the file starts with "User-agent: *" and "Allow: /", and that Allow wins over "Disallow: /" for * in the managed block. Pass a robots.txt of your own as existing_robots_txt, with the rule for * in it.'
      );
    }
    return toolError(
      `Not applied: "Disallow: /" for ${names} would have no effect. The robots.txt would also have "Allow: /" for the same crawler, outside the managed block or from these rules, and an Allow wins over an equal Disallow. Remove or change that rule and call again.`
    );
  }
  return toolText(patched);
}

async function callTool(params: Json, context: McpContext): Promise<Outcome> {
  const { name } = params;
  const args = params.arguments === undefined ? {} : params.arguments;
  // A request that is not a tools/call at all, or names no tool this server has, is a
  // protocol error. Anything wrong with the arguments is a tool result the model can act on.
  if (typeof name !== 'string') {
    return invalidParams("Invalid params for tools/call: 'name' must be a string");
  }
  if (!isRecord(args)) {
    return invalidParams("Invalid params for tools/call: 'arguments' must be an object");
  }
  if (!Object.hasOwn(TOOL_HANDLERS, name)) {
    return invalidParams(`Unknown tool: ${clip(singleLine(name))}`);
  }
  try {
    return { result: { ...(await TOOL_HANDLERS[name](args, context)) } };
  } catch (error) {
    return { result: { ...toolError(`Error: ${errorLine(error)}`) } };
  }
}

function listTools(params: Json, withAnnotations: boolean): Outcome {
  // Everything fits in one page, so no cursor is ever handed out and none is valid.
  if (params.cursor !== undefined) return invalidParams('Invalid params for tools/list: unknown cursor');
  return {
    result: {
      tools: withAnnotations ? TOOLS.map((tool) => ({ ...tool, annotations: READ_ONLY })) : TOOLS,
    },
  };
}

function initialize(params: Json, context: McpContext): Outcome {
  const requested = params.protocolVersion;
  if (typeof requested !== 'string') {
    return invalidParams('Invalid params for initialize: protocolVersion must be a string');
  }
  // A handshake can only agree on a revision that has one: echo it when supported,
  // otherwise offer the newest such revision and let the client decide.
  const protocolVersion = LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0];
  context.legacyVersion = protocolVersion;
  return {
    result: {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: context.version },
      instructions: INSTRUCTIONS,
    },
  };
}

/**
 * Serves one request under handshake rules. `named` is the revision the request itself
 * names in `_meta`, if it names one: it then decides, not the session.
 */
async function routeLegacy(
  method: string,
  params: Json,
  context: McpContext,
  named: string | null
): Promise<Outcome> {
  switch (method) {
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return listTools(params, (named ?? context.legacyVersion) !== NO_ANNOTATIONS_VERSION);
    case 'tools/call':
      return callTool(params, context);
    default:
      return {
        error: { code: METHOD_NOT_FOUND, message: `Method not found: ${clip(singleLine(method))}` },
      };
  }
}

/** Serves one request of a modern revision. Nothing is remembered between requests. */
async function routeModern(method: string, params: Json, context: McpContext): Promise<Outcome> {
  let outcome: Outcome;
  switch (method) {
    case 'server/discover':
      outcome = {
        result: {
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: { tools: {} },
          instructions: INSTRUCTIONS,
          ttlMs: LIST_TTL_MS,
          cacheScope: 'public',
        },
      };
      break;
    case 'tools/list':
      outcome = listTools(params, true);
      if ('result' in outcome) {
        outcome = { result: { ...outcome.result, ttlMs: LIST_TTL_MS, cacheScope: 'public' } };
      }
      break;
    case 'tools/call':
      outcome = await callTool(params, context);
      break;
    default:
      // Also ping, which these revisions no longer have.
      return {
        error: { code: METHOD_NOT_FOUND, message: `Method not found: ${clip(singleLine(method))}` },
      };
  }
  if ('error' in outcome) return outcome;
  return {
    result: {
      resultType: 'complete',
      ...outcome.result,
      _meta: { [META_SERVER_INFO]: { name: SERVER_NAME, version: context.version } },
    },
  };
}

async function route(
  method: string,
  params: Json,
  context: McpContext,
  inBatch: boolean
): Promise<Outcome> {
  // initialize always opens a handshake session, whatever `_meta` it carries: a client
  // that sends it has chosen the handshake.
  if (method === 'initialize') {
    if (inBatch) {
      return { error: { code: INVALID_REQUEST, message: 'Invalid Request: initialize must not be part of a batch' } };
    }
    return initialize(params, context);
  }

  const meta = isRecord(params._meta) ? params._meta : {};
  const requested = meta[META_VERSION];
  if (requested === undefined) {
    // This method and these two keys exist only where every request names its revision.
    if (
      method === 'server/discover' ||
      Object.hasOwn(meta, META_CAPABILITIES) ||
      Object.hasOwn(meta, META_CLIENT_INFO)
    ) {
      return invalidParams(`Invalid params: _meta["${META_VERSION}"] is required`);
    }
    return routeLegacy(method, params, context, null);
  }
  if (typeof requested !== 'string') {
    return invalidParams(`Invalid params: _meta["${META_VERSION}"] must be a string`);
  }
  // A client told that a handshake revision is supported may name it here instead of
  // sending initialize. The tool list then follows the named revision. A batch is a
  // list and names nothing, so batches still need an initialize for 2025-03-26.
  if (LEGACY_VERSIONS.includes(requested)) return routeLegacy(method, params, context, requested);
  if (!MODERN_VERSIONS.includes(requested)) {
    return {
      error: {
        code: UNSUPPORTED_PROTOCOL_VERSION,
        message: 'Unsupported protocol version',
        data: { supported: SUPPORTED_VERSIONS, requested: clip(requested) },
      },
    };
  }
  if (!isRecord(meta[META_CAPABILITIES])) {
    return invalidParams(`Invalid params: _meta["${META_CAPABILITIES}"] is required and must be an object`);
  }
  return routeModern(method, params, context);
}

async function handleMessage(
  message: unknown,
  context: McpContext,
  inBatch: boolean
): Promise<Json | undefined> {
  if (!isRecord(message)) {
    return errorResponse(undefined, INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC message object');
  }
  // A number that is not a safe integer cannot be sent back as it came, so it is no id.
  const id =
    typeof message.id === 'string' || Number.isSafeInteger(message.id)
      ? (message.id as string | number)
      : undefined;
  const { method, params } = message;
  if (message.jsonrpc !== '2.0' || typeof method !== 'string') {
    // This server sends no requests, so a response answers nothing. Replying to one
    // with an error could start an endless exchange.
    if (method === undefined && ('result' in message || 'error' in message)) return undefined;
    return errorResponse(id, INVALID_REQUEST, 'Invalid Request: expected jsonrpc "2.0" and a string method');
  }
  // A notification is never answered, whether this server knows it or not.
  if (!('id' in message)) return undefined;
  if (id === undefined) {
    return errorResponse(undefined, INVALID_REQUEST, 'Invalid Request: id must be a string or an integer');
  }
  if (params !== undefined && !isRecord(params)) {
    return errorResponse(id, INVALID_PARAMS, 'Invalid params: params must be an object');
  }

  let outcome: Outcome;
  try {
    outcome = await route(method, params ?? {}, context, inBatch);
  } catch (error) {
    outcome = { error: { code: INTERNAL_ERROR, message: `Internal error: ${errorLine(error)}` } };
  }
  return 'error' in outcome
    ? { jsonrpc: '2.0', id, error: outcome.error }
    : { jsonrpc: '2.0', id, result: outcome.result };
}

/**
 * Handles one line of input and returns what to write back: one response, the
 * responses to a batch, or nothing for notifications.
 */
export async function handleLine(
  line: string,
  context: McpContext
): Promise<Json | Json[] | undefined> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return errorResponse(undefined, PARSE_ERROR, 'Parse error: the message is not valid JSON');
  }
  if (!Array.isArray(message)) return handleMessage(message, context, false);

  if (context.legacyVersion !== BATCH_VERSION || message.length === 0) {
    return errorResponse(undefined, INVALID_REQUEST, 'Invalid Request: expected one JSON-RPC message object');
  }
  if (message.length > MAX_BATCH_ITEMS) {
    return errorResponse(
      undefined,
      INVALID_REQUEST,
      `Invalid Request: a batch holds more than ${MAX_BATCH_ITEMS} messages`
    );
  }
  const responses: Json[] = [];
  for (const item of message) {
    const response = await handleMessage(item, context, true);
    if (response) responses.push(response);
  }
  return responses.length > 0 ? responses : undefined;
}

export type Frame = { kind: 'line'; bytes: Buffer } | { kind: 'oversized' };

/**
 * Cuts a byte stream into lines without holding more than `maxBytes` of one line.
 * A longer line is reported once, when it passes the limit, and then dropped up to
 * its newline. Lines are cut on the newline byte, which is never part of a longer
 * UTF-8 sequence, so a character split across chunks is put back together.
 */
export function createLineSplitter(maxBytes: number): {
  push(chunk: Buffer): Frame[];
  end(): Frame[];
} {
  let parts: Buffer[] = [];
  let size = 0;
  let dropping = false;

  return {
    push(chunk) {
      const frames: Frame[] = [];
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(0x0a, start);
        const end = newline === -1 ? chunk.length : newline;
        if (!dropping && end > start) {
          size += end - start;
          if (size > maxBytes) {
            dropping = true;
            parts = [];
            frames.push({ kind: 'oversized' });
          } else {
            parts.push(chunk.subarray(start, end));
          }
        }
        if (newline === -1) break;
        if (!dropping) frames.push({ kind: 'line', bytes: Buffer.concat(parts, size) });
        parts = [];
        size = 0;
        dropping = false;
        start = newline + 1;
      }
      return frames;
    },
    end() {
      // A last message without a newline is still a message.
      const frames: Frame[] = dropping || size === 0 ? [] : [{ kind: 'line', bytes: Buffer.concat(parts, size) }];
      parts = [];
      size = 0;
      dropping = false;
      return frames;
    },
  };
}

/** One message per line: JSON never holds a raw newline, and the two Unicode line separators are escaped too. */
export function serializeMessage(message: unknown): string {
  const json = JSON.stringify(message).replace(/[\u2028\u2029]/g, (separator) =>
    separator === '\u2028' ? '\\u2028' : '\\u2029'
  );
  return `${json}\n`;
}

async function answerFrame(frame: Frame, context: McpContext): Promise<Json | Json[] | undefined> {
  if (frame.kind === 'oversized') {
    return errorResponse(undefined, INVALID_REQUEST, 'Invalid Request: the message is longer than 4 MiB');
  }
  let line: string;
  try {
    line = new TextDecoder('utf-8', { fatal: true }).decode(frame.bytes);
  } catch {
    return errorResponse(undefined, PARSE_ERROR, 'Parse error: the message is not valid UTF-8');
  }
  // Blank lines and a carriage return before the newline are tolerated.
  if (line.trim() === '') return undefined;
  return handleLine(line, context);
}

/**
 * Serves MCP on the given streams until the input ends, one message at a time and in
 * arrival order. Only protocol messages are written to `stdout`. Resolves with the
 * process exit code.
 */
export async function serveMcp(options: {
  /** Real path of the root. */
  root: string;
  /** The root as the command line named it, when that differs. */
  rootAsGiven?: string;
  version: string;
  stdin: Readable;
  stdout: Writable;
  limits?: CheckLimits;
}): Promise<number> {
  const { stdin, stdout } = options;
  const context: McpContext = {
    root: options.root,
    rootAsGiven: options.rootAsGiven ?? options.root,
    version: options.version,
    legacyVersion: null,
    limits: options.limits ?? CHECK_LIMITS,
  };
  const splitter = createLineSplitter(MAX_MESSAGE_BYTES);

  // A client that goes away closes the pipe. That ends the session, it is not a crash.
  let outputClosed = false;
  const onOutputError = (): void => {
    outputClosed = true;
    stdin.destroy();
  };
  stdout.on('error', onOutputError);

  const answer = async (frame: Frame): Promise<void> => {
    const response = await answerFrame(frame, context);
    if (response === undefined || outputClosed) return;
    let line: string;
    try {
      line = serializeMessage(response);
    } catch {
      // Too large to be one string. The request still gets an answer and the session goes on.
      const id =
        !Array.isArray(response) && (typeof response.id === 'string' || typeof response.id === 'number')
          ? response.id
          : undefined;
      line = serializeMessage(
        errorResponse(id, INTERNAL_ERROR, 'Internal error: the response is too large to send')
      );
    }
    if (!stdout.write(line)) await once(stdout, 'drain');
  };

  try {
    // Reading the next chunk only after the last one is answered keeps the order and
    // lets a slow reader hold back a fast writer.
    for await (const chunk of stdin) {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer);
      for (const frame of splitter.push(bytes)) await answer(frame);
    }
    for (const frame of splitter.end()) await answer(frame);
  } catch (error) {
    if (!outputClosed) {
      process.stderr.write(`agentmarkup mcp: ${errorLine(error)}\n`);
      return 1;
    }
  } finally {
    stdout.off('error', onOutputError);
  }
  return 0;
}

/** Entry for the `mcp` command: settles the root, then serves until stdin ends. */
export async function runMcp(options: {
  root?: string;
  cwd: string;
  version: string;
  stdin: Readable;
  stdout: Writable;
}): Promise<number> {
  const requested = resolve(options.cwd, options.root ?? '.');
  let root: string;
  try {
    root = await realpath(requested);
    if (!(await stat(root)).isDirectory()) throw new Error('not a directory');
  } catch {
    process.stderr.write(`agentmarkup mcp: the root folder is not an existing directory: ${requested}\n`);
    return 1;
  }
  // Someone typed the command into a terminal. Without a line it looks like a hang.
  if ((options.stdin as Readable & { isTTY?: boolean }).isTTY) {
    process.stderr.write(
      'agentmarkup mcp: this is a server for coding agents. It reads MCP protocol messages on stdin and answers on stdout. Press Ctrl+C to stop it.\n'
    );
  }
  return serveMcp({
    root,
    rootAsGiven: requested,
    version: options.version,
    stdin: options.stdin,
    stdout: options.stdout,
  });
}
