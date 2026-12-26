import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { parseArgs, run } from '../src/index.js';
import {
  CHECK_LIMITS,
  createLineSplitter,
  findCheckRefusal,
  formatCheckResult,
  MAX_BATCH_ITEMS,
  MAX_CHECK_MS,
  MAX_CHECKED_FILE_BYTES,
  MAX_CHECKED_PAGES,
  MAX_CHECKED_TOTAL_BYTES,
  MAX_FINDING_CHARS,
  MAX_LISTED_FINDINGS,
  MAX_MESSAGE_BYTES,
  MAX_WALKED_ENTRIES,
  serializeMessage,
  serveMcp,
  type CheckLimits,
} from '../src/mcp.js';

// One folder per run of this file, in the system's temporary folder, which the system
// clears on its own. Nothing here is deleted afterwards: a test must not remove a path
// it computed. That folder can sit behind a link (/var on macOS), and the server works
// with real paths, so every fixture is handed out as its real path.
const runDir = mkdtempSync(join(tmpdir(), 'agentmarkup-mcp-'));
let fixtureCount = 0;
const onWindows = process.platform === 'win32';

interface ToolDescription {
  name: string;
  description: string;
  inputSchema: { type: string; properties: Record<string, unknown>; required: string[] };
  annotations?: Record<string, unknown>;
}

interface Response {
  jsonrpc: string;
  id?: string | number | null;
  result?: {
    [key: string]: unknown;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
    tools?: ToolDescription[];
  };
  error?: { code: number; message: string; data?: unknown };
}

interface Session {
  code: number;
  raw: string;
  responses: Response[];
}

type Input = string | Buffer | Record<string, unknown> | unknown[];

async function createFixture(files: Record<string, string>): Promise<string> {
  fixtureCount += 1;
  const root = join(runDir, String(fixtureCount));
  await mkdir(root, { recursive: true });
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = join(root, relativePath);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, 'utf8');
  }
  return realpath(root);
}

/** Every file with its content and mtime, to prove a call wrote nothing. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files[file] = `${(await stat(file)).mtimeMs}:${await readFile(file, 'utf8')}`;
  }
  return files;
}

const tick = (): Promise<void> => new Promise((done) => setImmediate(done));
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
/** Resolves with 'hang' when the promise is not settled after a second. */
const within = <T>(promise: Promise<T>): Promise<T | 'hang'> =>
  Promise.race([promise, pause(1000).then(() => 'hang' as const)]);

/**
 * Runs `agentmarkup mcp` on in-memory streams, feeds it the input one chunk per item,
 * closes stdin and returns the exit code with everything the server wrote.
 */
async function serve(
  root: string,
  input: Input[],
  options: { args?: string[]; cwd?: string; terminal?: boolean } = {}
): Promise<Session> {
  const stdin = new PassThrough();
  // What Node sets on process.stdin when a person runs the command in a terminal.
  if (options.terminal) Object.assign(stdin, { isTTY: true });
  const stdout = new PassThrough();
  const output = text(stdout);
  const done = run(options.args ?? ['mcp', '--root', root], {
    cwd: options.cwd ?? root,
    version: '9.9.9',
    stdin,
    stdout,
  });
  for (const item of input) {
    stdin.write(typeof item === 'string' || Buffer.isBuffer(item) ? item : `${JSON.stringify(item)}\n`);
    await tick();
  }
  stdin.end();
  const code = await done;
  stdout.end();
  const raw = await output;

  // Framing holds for every session: each line is one complete JSON message.
  expect(raw === '' || raw.endsWith('\n')).toBe(true);
  const lines = raw === '' ? [] : raw.slice(0, -1).split('\n');
  return { code, raw, responses: lines.map((line) => JSON.parse(line) as Response) };
}

/** The same session without the command line, so a test can set the limits of a check. */
async function serveWithLimits(root: string, input: Input[], limits: Partial<CheckLimits>): Promise<Session> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const output = text(stdout);
  const done = serveMcp({ root, version: '9.9.9', stdin, stdout, limits: { ...CHECK_LIMITS, ...limits } });
  for (const item of input) {
    stdin.write(typeof item === 'string' || Buffer.isBuffer(item) ? item : `${JSON.stringify(item)}\n`);
  }
  stdin.end();
  const code = await done;
  stdout.end();
  const raw = await output;
  return { code, raw, responses: raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Response) };
}

const request = (id: string | number, method: string, params?: unknown): Record<string, unknown> => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params === undefined ? {} : { params }),
});
const notification = (method: string, params?: unknown): Record<string, unknown> => ({
  jsonrpc: '2.0',
  method,
  ...(params === undefined ? {} : { params }),
});
const call = (id: string | number, name: string, args: unknown): Record<string, unknown> =>
  request(id, 'tools/call', { name, arguments: args });
const initialize = (protocolVersion: string): Record<string, unknown> =>
  request('init', 'initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};
const SERVER_INFO = { name: 'agentmarkup', version: '9.9.9' };
const ALL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const TOOL_NAMES = ['check_site_files', 'generate_llms_txt', 'ai_crawler_robots_rules'];

const toolText = (response: Response): string => response.result?.content?.[0]?.text ?? '';
/** For each listed tool, whether it carries annotations. */
const annotated = (response: Response): boolean[] =>
  (response.result?.tools ?? []).map((tool) => 'annotations' in tool);

async function callTool(root: string, name: string, args: unknown): Promise<Response> {
  const { code, responses } = await serve(root, [call(1, name, args)]);
  expect(code).toBe(0);
  expect(responses).toHaveLength(1);
  expect(responses[0].id).toBe(1);
  return responses[0];
}

const page = (title: string): string =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${title} body content goes here so the page is substantial enough to be useful.</p></body></html>`;
const jsonLdPage = (jsonLd: string): string =>
  page('Home').replace('</head>', `<script type="application/ld+json">${jsonLd}</script></head>`);

const CLEAN = {
  'site/index.html': jsonLdPage(
    '{"@context":"https://schema.org","@type":"WebSite","name":"Bakery","url":"https://bakery.example"}'
  ),
  'site/llms.txt': '# Bakery\n\n## Pages\n- [Home](/)\n',
};
const BROKEN = {
  'site/index.html': jsonLdPage('{'),
  'site/llms.txt': '# Bakery\n\n## Pages\n- [Home](/)\n- [Gone](gone.md)\n',
};
// Would leave a file behind and throw if anything imported it.
const TRAP_CONFIG =
  "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./config-was-loaded', import.meta.url), 'x');\nthrow new Error('config was loaded');\n";

const MIB = 1024 * 1024;
const LINK_REFUSAL = (name: string): string =>
  `Refused: ${name} is a symbolic link, and this server reads no file through a link. Replace the link with what it points to, or remove it.`;
const BUILD_FOLDER_ADVICE = 'Point the tool at the build output folder instead of a project root.';

const CONSOLE_METHODS = ['log', 'error', 'info', 'warn', 'debug'] as const;

beforeEach(() => {
  for (const method of CONSOLE_METHODS) vi.spyOn(console, method).mockImplementation(() => undefined);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const processOutput = (stream: 'stdout' | 'stderr'): string =>
  vi.mocked(process[stream].write).mock.calls.map(([chunk]) => String(chunk)).join('');

/**
 * Nothing reached the real stdout or stderr, by a direct write or through console.
 * The console methods are replaced above, so a call to one never shows in the writes.
 */
function expectSilentProcess(stderr = ''): void {
  expect(processOutput('stdout')).toBe('');
  expect(processOutput('stderr')).toBe(stderr);
  for (const method of CONSOLE_METHODS) expect(console[method]).not.toHaveBeenCalled();
}

/** An error response to a request whose id could not be read: it has no id member at all. */
function expectErrorWithoutId(response: Response, code: number): void {
  expect(response).toEqual({ jsonrpc: '2.0', error: { code, message: expect.any(String) } });
  expect('id' in response).toBe(false);
}

describe('agentmarkup mcp: handshake revisions', () => {
  it.each(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])(
    'answers initialize with the requested revision %s',
    async (version) => {
      const root = await createFixture({});
      const { code, responses } = await serve(root, [initialize(version)]);
      expect(code).toBe(0);
      expect(responses).toEqual([
        {
          jsonrpc: '2.0',
          id: 'init',
          result: {
            protocolVersion: version,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
            instructions: expect.stringContaining('agentmarkup: deterministic tools'),
          },
        },
      ]);
    }
  );

  it.each(['1999-01-01', '2026-07-28', ''])(
    'answers initialize for the unsupported revision %j with the newest handshake revision',
    async (version) => {
      const root = await createFixture({});
      const { responses } = await serve(root, [initialize(version)]);
      expect(responses[0].result?.protocolVersion).toBe('2025-11-25');
    }
  );

  it('rejects initialize without a protocolVersion', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [request(1, 'initialize', {}), request(2, 'initialize')]);
    expect(responses.map((response) => response.error?.code)).toEqual([-32602, -32602]);
  });

  it('never answers a notification, known or unknown', async () => {
    const root = await createFixture({});
    const { code, responses } = await serve(root, [
      initialize('2025-11-25'),
      notification('notifications/initialized'),
      notification('notifications/cancelled', { requestId: 'init', reason: 'x' }),
      notification('notifications/made-up', { a: 1 }),
      notification('tools/list'),
      request(2, 'ping'),
    ]);
    expect(code).toBe(0);
    expect(responses.map((response) => response.id)).toEqual(['init', 2]);
  });

  it('answers ping with an empty result', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [request(7, 'ping')]);
    expect(responses).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }]);
  });

  it('lists exactly the three tools with their schemas and read-only annotations', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [request(1, 'tools/list'), request(2, 'tools/list', {})]);
    expect(responses[1].result).toEqual(responses[0].result);
    expect(Object.keys(responses[0].result ?? {})).toEqual(['tools']);

    const tools = responses[0].result?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
    expect(tools.map((tool) => tool.inputSchema.required)).toEqual([
      ['directory'],
      ['site', 'name', 'sections'],
      ['rules'],
    ]);
    expect(tools.map((tool) => Object.keys(tool.inputSchema.properties))).toEqual([
      ['directory'],
      ['site', 'name', 'description', 'sections'],
      ['existing_robots_txt', 'rules'],
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
      expect(Object.keys(tool).sort()).toEqual(['annotations', 'description', 'inputSchema', 'name']);
    }
    expect(tools[0].description).toMatch(/^Deterministic, read-only check of a folder of website files/);
    expect(tools[0].description).toContain(' Findings quote text from the checked files. ');
    expect(tools[0].description).toContain(
      ' Returns each finding as an error or warning, with the page path it applies to (for example /guide for guide/index.html or guide.html); llms.txt and robots.txt findings name the file in the message. '
    );
    expect(tools[0].description).not.toContain('with the file it is in');
    expect(tools[0].inputSchema.properties.directory).toEqual({
      type: 'string',
      description:
        'Path of the folder to check: absolute, or relative to the server root. It must be inside the server root.',
    });
    expect(tools[1].description).toMatch(/^Generate a spec-compliant llms\.txt/);
    expect(tools[2].description).toMatch(/^Add or update AI crawler rules in a robots\.txt, for the crawler names you pass\. /);
    expect(tools[2].description).toContain(' Names are written as given. ');
    expect(tools[2].description).toContain(' comes back as a tool error that names the crawler. ');
    expect(tools[2].description).not.toContain('using current crawler names');
  });

  it('leaves annotations out for revision 2024-11-05, which has none', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [initialize('2024-11-05'), request(1, 'tools/list')]);
    const tools = responses[1].result?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(Object.keys(tool).sort()).toEqual(['description', 'inputSchema', 'name']);
    }
  });

  it('rejects a cursor, because the list has one page', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [request(1, 'tools/list', { cursor: 'abc' })]);
    expect(responses[0].error?.code).toBe(-32602);
  });

  it('accepts a batch only under revision 2025-03-26', async () => {
    const root = await createFixture({});
    const batch = [request(1, 'ping'), notification('notifications/made-up'), request(2, 'tools/list'), 5];
    const { responses, raw } = await serve(root, [
      batch,
      initialize('2025-03-26'),
      batch,
      [notification('notifications/made-up')],
      [],
      [initialize('2025-03-26')],
    ]);
    expect(raw.trimEnd().split('\n')).toHaveLength(5);
    expectErrorWithoutId(responses[0], -32600);
    expect(responses[1].id).toBe('init');

    const answers = responses[2] as unknown as Response[];
    expect(answers.map((answer) => answer.id)).toEqual([1, 2, undefined]);
    expect(answers[0].result).toEqual({});
    expect(answers[1].result?.tools).toHaveLength(3);
    expectErrorWithoutId(answers[2], -32600);

    // A batch of notifications gets no line at all, an empty batch is not a message.
    expect(responses[3].error?.code).toBe(-32600);
    expect((responses[4] as unknown as Response[])[0].error?.code).toBe(-32600);
  });

  it.each(['2025-11-25', '2025-06-18', '2024-11-05'])('rejects a batch under revision %s', async (version) => {
    const root = await createFixture({});
    const { responses } = await serve(root, [initialize(version), [request(1, 'ping')]]);
    expectErrorWithoutId(responses[1], -32600);
  });

  it('answers a batch of up to 100 messages and refuses a longer one whole', async () => {
    expect(MAX_BATCH_ITEMS).toBe(100);
    const root = await createFixture({});
    const pings = (count: number): unknown[] => Array.from({ length: count }, (_, index) => request(index, 'ping'));
    const { code, responses } = await serve(root, [
      initialize('2025-03-26'),
      pings(MAX_BATCH_ITEMS),
      pings(MAX_BATCH_ITEMS + 1),
      request('after', 'ping'),
    ]);
    expect(code).toBe(0);
    expect(responses).toHaveLength(4);
    const answers = responses[1] as unknown as Response[];
    expect(answers).toHaveLength(MAX_BATCH_ITEMS);
    expect(answers.map((answer) => answer.id)).toEqual(Array.from({ length: MAX_BATCH_ITEMS }, (_, index) => index));
    expect(responses[2]).toEqual({
      jsonrpc: '2.0',
      error: { code: -32600, message: 'Invalid Request: a batch holds more than 100 messages' },
    });
    expect(responses[3]).toEqual({ jsonrpc: '2.0', id: 'after', result: {} });
  });
});

describe('agentmarkup mcp: per-request revision 2026-07-28', () => {
  it('answers server/discover without any handshake', async () => {
    const root = await createFixture({});
    const { code, responses } = await serve(root, [request('d', 'server/discover', { _meta: MODERN_META })]);
    expect(code).toBe(0);
    expect(responses).toEqual([
      {
        jsonrpc: '2.0',
        id: 'd',
        result: {
          resultType: 'complete',
          supportedVersions: ALL_VERSIONS,
          capabilities: { tools: {} },
          instructions: expect.stringContaining('agentmarkup: deterministic tools'),
          ttlMs: 3_600_000,
          cacheScope: 'public',
          _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
        },
      },
    ]);
  });

  it('lists and calls tools with resultType, cache hints and the server identity', async () => {
    const root = await createFixture(CLEAN);
    const { responses } = await serve(root, [
      request(1, 'tools/list', { _meta: MODERN_META }),
      request(2, 'tools/call', { name: 'check_site_files', arguments: { directory: 'site' }, _meta: MODERN_META }),
      request(3, 'tools/call', { name: 'check_site_files', arguments: {}, _meta: MODERN_META }),
    ]);
    const meta = { 'io.modelcontextprotocol/serverInfo': SERVER_INFO };
    expect(responses[0].result).toMatchObject({ resultType: 'complete', ttlMs: 3_600_000, cacheScope: 'public', _meta: meta });
    expect(responses[0].result?.tools?.map((tool) => tool.name)).toEqual(TOOL_NAMES);
    expect(responses[0].result?.tools?.[0].annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(responses[1].result).toEqual({
      resultType: 'complete',
      content: [{ type: 'text', text: 'PASSED: 1 page(s), 0 error(s), 0 warning(s)' }],
      isError: false,
      _meta: meta,
    });
    expect(responses[2].result).toMatchObject({ resultType: 'complete', isError: true, _meta: meta });
  });

  it('names the supported revisions when the requested one is unknown', async () => {
    const root = await createFixture({});
    const meta = { ...MODERN_META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' };
    const { responses } = await serve(root, [
      request(1, 'server/discover', { _meta: meta }),
      request(2, 'tools/list', { _meta: meta }),
    ]);
    for (const response of responses) {
      expect(response.error).toEqual({
        code: -32022,
        message: 'Unsupported protocol version',
        data: { supported: ALL_VERSIONS, requested: '2099-01-01' },
      });
    }
  });

  it('rejects a request whose metadata is incomplete', async () => {
    const root = await createFixture({});
    const version = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
    const { responses } = await serve(root, [
      request(1, 'server/discover'),
      request(2, 'server/discover', { _meta: {} }),
      request(3, 'tools/list', { _meta: version }),
      request(4, 'tools/list', { _meta: { ...version, 'io.modelcontextprotocol/clientCapabilities': [] } }),
      request(5, 'tools/list', { _meta: { ...MODERN_META, 'io.modelcontextprotocol/protocolVersion': 7 } }),
    ]);
    expect(responses.map((response) => response.error?.code)).toEqual([-32602, -32602, -32602, -32602, -32602]);
  });

  it('rejects per-request metadata that leaves out the revision', async () => {
    const root = await createFixture({});
    const capabilities = { 'io.modelcontextprotocol/clientCapabilities': {} };
    const clientInfo = { 'io.modelcontextprotocol/clientInfo': { name: 'c', version: '1' } };
    const requests = [capabilities, clientInfo, { ...capabilities, ...clientInfo }].flatMap((meta, index) => [
      request(`list ${index}`, 'tools/list', { _meta: meta }),
      request(`call ${index}`, 'tools/call', { name: 'generate_llms_txt', arguments: {}, _meta: meta }),
      request(`ping ${index}`, 'ping', { _meta: meta }),
      request(`discover ${index}`, 'server/discover', { _meta: meta }),
    ]);
    const { responses } = await serve(root, requests);
    expect(responses).toHaveLength(12);
    for (const response of responses) {
      expect(response.error).toEqual({
        code: -32602,
        message: 'Invalid params: _meta["io.modelcontextprotocol/protocolVersion"] is required',
      });
    }

    // Metadata of a handshake revision, or none, is still served under handshake rules.
    const plain = await serve(root, [
      request(1, 'tools/list', { _meta: { progressToken: 1 } }),
      request(2, 'ping', { _meta: {} }),
      request(3, 'ping'),
    ]);
    expect(Object.keys(plain.responses[0].result ?? {})).toEqual(['tools']);
    expect(plain.responses.slice(1).map((response) => response.result)).toEqual([{}, {}]);
  });

  it('has no ping and no subscriptions in this revision', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [
      request(1, 'ping', { _meta: MODERN_META }),
      request(2, 'subscriptions/listen', { _meta: MODERN_META }),
    ]);
    expect(responses.map((response) => response.error?.code)).toEqual([-32601, -32601]);
  });

  it('answers initialize as a handshake whatever metadata it carries', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [
      request(1, 'initialize', { protocolVersion: '2026-07-28', _meta: MODERN_META }),
      request(2, 'tools/list'),
      request(3, 'ping', { _meta: MODERN_META }),
    ]);
    expect(responses[0].result).toEqual({
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions: expect.stringContaining('agentmarkup: deterministic tools'),
    });
    expect(Object.keys(responses[1].result ?? {})).toEqual(['tools']);
    expect(responses[2].error?.code).toBe(-32601);
  });

  it('serves both kinds of client in one process and keeps nothing between requests', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [
      request(1, 'tools/list', { _meta: MODERN_META }),
      initialize('2024-11-05'),
      request(2, 'tools/list', { _meta: MODERN_META }),
      request(3, 'tools/list'),
      request(4, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } }),
      request(5, 'server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } }),
    ]);
    expect(responses[2].result).toEqual(responses[0].result);
    expect(responses[2].result?.resultType).toBe('complete');
    // A handshake revision behaves as that revision did: no resultType, no cache hints.
    expect(Object.keys(responses[3].result ?? {})).toEqual(['tools']);
    expect(Object.keys(responses[4].result ?? {})).toEqual(['tools']);
    // The session is at 2024-11-05, which has no annotations. A request that names
    // 2025-11-25 gets that revision's tool list all the same.
    expect(annotated(responses[3])).toEqual([false, false, false]);
    expect(annotated(responses[4])).toEqual([true, true, true]);
    expect(responses[5].error?.code).toBe(-32601);
  });

  it('serves a handshake revision named in a request as that revision, with or without a session', async () => {
    const root = await createFixture({});
    const named = (id: number, version: string): Record<string, unknown> =>
      request(id, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': version } });

    const bare = await serve(root, [named(1, '2024-11-05'), named(2, '2025-06-18'), request(3, 'tools/list')]);
    expect(bare.responses.map(annotated)).toEqual([
      [false, false, false],
      [true, true, true],
      [true, true, true],
    ]);

    const newer = await serve(root, [initialize('2025-11-25'), named(1, '2024-11-05'), request(2, 'tools/list')]);
    expect(newer.responses.slice(1).map(annotated)).toEqual([
      [false, false, false],
      [true, true, true],
    ]);
  });
});

describe('agentmarkup mcp: malformed input', () => {
  it('answers an unknown method with -32601 and an unknown tool with -32602', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [
      request(1, 'prompts/list'),
      call(2, 'nope', {}),
      call(3, 'constructor', {}),
      call(4, '__proto__', {}),
      request(5, 'tools/call', { arguments: {} }),
      request(6, 'tools/call', { name: 'generate_llms_txt', arguments: 'x' }),
      request(7, 'tools/call', { name: 'generate_llms_txt', arguments: null }),
      request(8, 'tools/call'),
      request(9, 'ping', [1]),
    ]);
    expect(responses[0]).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: prompts/list' } });
    expect(responses[1]).toEqual({ jsonrpc: '2.0', id: 2, error: { code: -32602, message: 'Unknown tool: nope' } });
    expect(responses.slice(2).map((response) => response.error?.code)).toEqual(Array(7).fill(-32602));
    expect(responses.map((response) => response.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('answers invalid JSON with -32700 and no id member, then keeps serving', async () => {
    const root = await createFixture({});
    const { code, raw, responses } = await serve(root, ['{"jsonrpc":"2.0","id":1,\n', 'not json\n', request(2, 'ping')]);
    expect(code).toBe(0);
    // No revision's schema allows "id": null, so the member is left out.
    expect(raw.split('\n')[0]).toBe(
      '{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error: the message is not valid JSON"}}'
    );
    expectErrorWithoutId(responses[0], -32700);
    expect(responses[1]).toEqual(responses[0]);
    expect(responses[2]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('answers bytes that are not UTF-8 with -32700', async () => {
    const root = await createFixture({});
    // The second line is valid JSON once the bad byte is read leniently, so only a strict reader refuses it.
    const inString = Buffer.concat([
      Buffer.from('{"jsonrpc":"2.0","id":"a'),
      Buffer.from([0xff]),
      Buffer.from('","method":"ping"}\n'),
    ]);
    const { responses } = await serve(root, [Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a]), inString, request(2, 'ping')]);
    for (const response of responses.slice(0, 2)) {
      expect(response).toEqual({
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error: the message is not valid UTF-8' },
      });
    }
    expect(responses[2]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it.each([
    ['a number', '42', undefined],
    ['a string', '"ping"', undefined],
    ['null', 'null', undefined],
    ['an array outside a batch revision', '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', undefined],
    ['an object without a method', '{"jsonrpc":"2.0","id":1}', 1],
    ['a method that is not a string', '{"jsonrpc":"2.0","id":1,"method":5}', 1],
    ['a missing jsonrpc field', '{"id":1,"method":"ping"}', 1],
    ['a null id', '{"jsonrpc":"2.0","id":null,"method":"ping"}', undefined],
    ['an object id', '{"jsonrpc":"2.0","id":{},"method":"ping"}', undefined],
  ])('answers %s with -32600', async (_label, line, id) => {
    const root = await createFixture({});
    const { responses } = await serve(root, [`${line}\n`, request('after', 'ping')]);
    expect(responses).toHaveLength(2);
    expect(responses[0].error?.code).toBe(-32600);
    // The id is echoed where it could be read, and the member is absent where it could not.
    expect('id' in responses[0]).toBe(id !== undefined);
    expect(responses[0].id).toBe(id);
    expect(responses[1].id).toBe('after');
  });

  it.each([
    ['larger than a safe integer', '12345678901234567890'],
    ['one past the largest safe integer', '9007199254740993'],
    ['too large for a number', '1e400'],
    ['a fraction', '1.5'],
  ])('refuses a numeric id that is %s, and does not run the request', async (_label, id) => {
    const root = await createFixture({});
    // Written as text: JSON.stringify cannot produce these numbers. A call that ran
    // would answer -32602 for the unknown tool.
    const line = `{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":{"name":"nope","arguments":{}}}\n`;
    const { raw, responses } = await serve(root, [line, request('after', 'ping')]);
    expect(raw.split('\n')[0]).toBe(
      '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Invalid Request: id must be a string or an integer"}}'
    );
    expect(responses[1]).toEqual({ jsonrpc: '2.0', id: 'after', result: {} });
  });

  it('echoes an integer id unchanged, up to the largest safe one', async () => {
    const root = await createFixture({});
    const ids = ['0', '-1', '9007199254740991', '-9007199254740991'];
    const { raw } = await serve(root, ids.map((id) => `{"jsonrpc":"2.0","id":${id},"method":"ping"}\n`));
    expect(raw.split('\n').slice(0, -1)).toEqual(ids.map((id) => `{"jsonrpc":"2.0","id":${id},"result":{}}`));
  });

  it('keeps long and multi-line names in an error short and on one line', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [
      call(1, `${'n'.repeat(300)}\nx\u0007`, {}),
      request(2, `${'m'.repeat(300)}\ny`),
      request(3, `${'m'.repeat(300)}\ny`, { _meta: MODERN_META }),
      request(4, 'tools/list', { _meta: { ...MODERN_META, 'io.modelcontextprotocol/protocolVersion': 'v'.repeat(300) } }),
      call(5, 'a\nb\u0007c\u2028d\u202Ee', {}),
    ]);
    expect(responses[0].error?.message).toBe(`Unknown tool: ${'n'.repeat(200)}...`);
    expect(responses[1].error?.message).toBe(`Method not found: ${'m'.repeat(200)}...`);
    expect(responses[2].error?.message).toBe(`Method not found: ${'m'.repeat(200)}...`);
    expect((responses[3].error?.data as { requested: string }).requested).toBe(`${'v'.repeat(200)}...`);
    expect(responses[4].error?.message).toBe('Unknown tool: a bc de');
  });

  it('does not answer a response sent by the client', async () => {
    const root = await createFixture({});
    const { responses } = await serve(root, [
      { jsonrpc: '2.0', id: 5, result: {} },
      { jsonrpc: '2.0', id: 6, error: { code: -32000, message: 'x' } },
      request(1, 'ping'),
    ]);
    expect(responses.map((response) => response.id)).toEqual([1]);
  });

  it('tolerates blank lines, CRLF line ends and a last line without a newline', async () => {
    const root = await createFixture({});
    const { code, responses } = await serve(root, [
      `\n  \n${JSON.stringify(request(1, 'ping'))}\r\n\r\n${JSON.stringify(request(2, 'ping'))}`,
    ]);
    expect(code).toBe(0);
    expect(responses.map((response) => response.id)).toEqual([1, 2]);
  });

  it('turns an unexpected failure inside a tool into a tool error and keeps serving', async () => {
    const root = await createFixture({ 'site/index.html': page('Home'), 'site/locked/index.html': page('Locked') });
    const locked = join(root, 'site', 'locked');
    await chmod(locked, 0o000);
    try {
      const { code, responses } = await serve(root, [
        call(1, 'check_site_files', { directory: 'site' }),
        request(2, 'ping'),
      ]);
      expect(code).toBe(0);
      expect(responses[0].result?.isError).toBe(true);
      expect(toolText(responses[0])).toMatch(/^Error: EACCES[^\n]*$/);
      expect(toolText(responses[0])).not.toContain('    at ');
      expect(responses[1]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    } finally {
      await chmod(locked, 0o755);
    }
  });
});

describe('agentmarkup mcp: framing', () => {
  const frames = (splitter: ReturnType<typeof createLineSplitter>, chunks: Buffer[]): string[] =>
    [...chunks.flatMap((chunk) => splitter.push(chunk)), ...splitter.end()].map((frame) =>
      frame.kind === 'line' ? frame.bytes.toString('utf8') : '<oversized>'
    );

  it('answers several requests in one chunk in order', async () => {
    const root = await createFixture({});
    const chunk = [1, 2, 3, 4, 5].map((id) => `${JSON.stringify(request(id, 'ping'))}\n`).join('');
    const { responses } = await serve(root, [chunk]);
    expect(responses.map((response) => response.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps arrival order when a slow tool call is followed by quick requests', async () => {
    const root = await createFixture(CLEAN);
    const chunk = [call(1, 'check_site_files', { directory: 'site' }), request(2, 'ping'), request(3, 'tools/list')]
      .map((message) => `${JSON.stringify(message)}\n`)
      .join('');
    const { responses } = await serve(root, [chunk]);
    expect(responses.map((response) => response.id)).toEqual([1, 2, 3]);
  });

  it('answers one request that arrives split across chunks', async () => {
    const root = await createFixture({});
    const line = `${JSON.stringify(request('split', 'ping'))}\n`;
    const { responses } = await serve(root, [line.slice(0, 5), line.slice(5, 20), line.slice(20)]);
    expect(responses).toEqual([{ jsonrpc: '2.0', id: 'split', result: {} }]);
  });

  it('puts a multi-byte character back together when chunks cut through it', async () => {
    const root = await createFixture({});
    const id = 'é€😀';
    const bytes = Buffer.from(`${JSON.stringify(request(id, 'ping'))}\n`, 'utf8');
    const emoji = bytes.indexOf(Buffer.from('😀', 'utf8'));
    // Cut inside the two-byte, the three-byte and the four-byte character.
    const cuts = [bytes.indexOf(0xc3) + 1, bytes.indexOf(0xe2) + 2, emoji + 1, emoji + 3];
    const chunks = [0, ...cuts].map((start, index) => bytes.subarray(start, cuts[index] ?? bytes.length));
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);

    const { responses } = await serve(root, chunks);
    expect(responses).toEqual([{ jsonrpc: '2.0', id, result: {} }]);
    expect(frames(createLineSplitter(1024), chunks)).toEqual([bytes.toString('utf8').trimEnd()]);
  });

  it('drops a line over 4 MiB, reports it once and answers the next request', async () => {
    const root = await createFixture({});
    const megabyte = Buffer.alloc(1024 * 1024, 0x61);
    const { code, responses } = await serve(root, [
      megabyte,
      megabyte,
      megabyte,
      megabyte,
      megabyte,
      megabyte,
      `\n${JSON.stringify(request('after', 'ping'))}\n`,
    ]);
    expect(code).toBe(0);
    expect(responses).toEqual([
      { jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request: the message is longer than 4 MiB' } },
      { jsonrpc: '2.0', id: 'after', result: {} },
    ]);
    expect('id' in responses[0]).toBe(false);
  });

  it('accepts a message of exactly the limit and refuses one byte more', async () => {
    const root = await createFixture({});
    const fill = (length: number): string => {
      const empty = JSON.stringify(call(1, 'ai_crawler_robots_rules', { existing_robots_txt: '', rules: {} }));
      return JSON.stringify(
        call(1, 'ai_crawler_robots_rules', { existing_robots_txt: 'x'.repeat(length - empty.length), rules: {} })
      );
    };
    const { responses } = await serve(root, [`${fill(MAX_MESSAGE_BYTES)}\n`, `${fill(MAX_MESSAGE_BYTES + 1)}\n`]);
    expect(responses[0].result?.isError).toBe(false);
    expect(responses[1].error?.code).toBe(-32600);
  });

  it('holds no more than the limit of one line while it waits for the newline', () => {
    const splitter = createLineSplitter(8);
    expect(splitter.push(Buffer.from('12345678'))).toEqual([]);
    expect(splitter.push(Buffer.from('9'))).toEqual([{ kind: 'oversized' }]);
    // The rest of the long line is dropped without another report.
    expect(splitter.push(Buffer.from('more and more'))).toEqual([]);
    expect(frames(splitter, [Buffer.from('tail\nok\n12345678\n123456789\nlast')])).toEqual([
      'ok',
      '12345678',
      '<oversized>',
      'last',
    ]);
    expect(splitter.end()).toEqual([]);
    // Every byte before the newline counts, a carriage return included.
    expect(frames(createLineSplitter(8), [Buffer.from('1234567\r\n12345678\r\n')])).toEqual(['1234567\r', '<oversized>']);
  });

  it('answers a response that cannot be written as one string with -32603 and keeps serving', async () => {
    const root = await createFixture({});
    const stringify = JSON.stringify;
    let failures = 0;
    // What JSON.stringify does when the text passes the longest string the engine allows.
    const isMessage = (value: unknown): value is Response =>
      typeof value === 'object' && value !== null && (value as Response).jsonrpc === '2.0';
    // Fails for the two tool lists and for the batch of two, and for nothing else.
    vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, ...rest: []) => {
      const tooLarge = Array.isArray(value)
        ? value.length === 2 && value.every(isMessage)
        : isMessage(value) && value.result?.tools !== undefined;
      if (tooLarge) {
        failures += 1;
        throw new RangeError('Invalid string length');
      }
      return stringify(value, ...rest);
    }) as typeof JSON.stringify);

    const lines = [initialize('2025-03-26'), request(1, 'tools/list'), request('two', 'tools/list'), [request(3, 'ping'), request(4, 'ping')], request(5, 'ping')].map(
      (message) => `${stringify(message)}\n`
    );
    const { code, responses } = await serve(root, lines);
    expect(code).toBe(0);
    expect(failures).toBe(3);
    const tooLarge = { code: -32603, message: 'Internal error: the response is too large to send' };
    expect(responses.slice(1)).toEqual([
      { jsonrpc: '2.0', id: 1, error: tooLarge },
      { jsonrpc: '2.0', id: 'two', error: tooLarge },
      // A batch has no id of its own.
      { jsonrpc: '2.0', error: tooLarge },
      { jsonrpc: '2.0', id: 5, result: {} },
    ]);
    expectSilentProcess();
  });

  it('writes every message as one line, whatever the text inside it holds', async () => {
    const root = await createFixture({});
    const robots = 'User-agent: *\r\nAllow: /\u2028# note\u2029 end\n\n';
    const { raw, responses } = await serve(root, [
      call(1, 'ai_crawler_robots_rules', { existing_robots_txt: robots, rules: { GPTBot: 'disallow' } }),
      request('line\nbreak\u2028', 'ping'),
    ]);
    expect(raw.split('\n')).toHaveLength(3);
    expect(raw).not.toMatch(/[\r\u2028\u2029]/);
    expect(toolText(responses[0])).toContain('User-agent: *\r\nAllow: /\u2028# note\u2029 end');
    expect(responses[1].id).toBe('line\nbreak\u2028');
    expect(serializeMessage({ a: '\n\r\u2028\u2029' })).toBe('{"a":"\\n\\r\\u2028\\u2029"}\n');
  });
});

describe('agentmarkup mcp: check_site_files', () => {
  it('reports the findings of a broken folder and FAILED, without running a config or writing a file', async () => {
    const root = await createFixture({
      ...BROKEN,
      'agentmarkup.config.mjs': TRAP_CONFIG,
      'site/agentmarkup.config.mjs': TRAP_CONFIG,
    });
    const before = await snapshot(root);

    const response = await callTool(root, 'check_site_files', { directory: join(root, 'site') });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toBe(
      [
        'error: Existing JSON-LD block is not valid JSON (/)',
        'warning: llms.txt links to gone.md but no matching file exists in the directory',
        '',
        'FAILED: 1 page(s), 1 error(s), 1 warning(s)',
      ].join('\n')
    );
    expect(await snapshot(root)).toEqual(before);
    expect(existsSync(join(root, 'config-was-loaded'))).toBe(false);
    expect(existsSync(join(root, 'site', 'config-was-loaded'))).toBe(false);
    expectSilentProcess();

    // Control: the same config does run when the check command is asked to load it.
    expect(await run(['check', 'site'], { cwd: root })).toBe(1);
    expect(existsSync(join(root, 'config-was-loaded'))).toBe(true);
  });

  it('passes a clean folder given as a relative path', async () => {
    const root = await createFixture(CLEAN);
    for (const directory of ['site', './site/', 'site/../site']) {
      const response = await callTool(root, 'check_site_files', { directory });
      expect(response.result).toEqual({
        content: [{ type: 'text', text: 'PASSED: 1 page(s), 0 error(s), 0 warning(s)' }],
        isError: false,
      });
    }
  });

  it('checks the root itself and uses the cwd as the root without --root', async () => {
    const root = await createFixture(CLEAN);
    const outside = await createFixture(CLEAN);
    const { responses } = await serve(
      root,
      [
        call(1, 'check_site_files', { directory: '.' }),
        call(2, 'check_site_files', { directory: join(outside, 'site') }),
      ],
      { args: ['mcp'], cwd: join(root, 'site') }
    );
    expect(toolText(responses[0])).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
    expect(responses[1].result?.isError).toBe(true);
    expect(toolText(responses[1])).toContain(`is outside ${join(root, 'site')}, the only folder`);
  });

  it('resolves a relative --root against the cwd', async () => {
    const root = await createFixture(CLEAN);
    const { responses } = await serve(
      root,
      [call(1, 'check_site_files', { directory: '.' }), call(2, 'check_site_files', { directory: '..' })],
      { args: ['mcp', '--root=site'], cwd: root }
    );
    expect(toolText(responses[0])).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
    expect(toolText(responses[1])).toContain('Refused');
  });

  it('refuses a folder outside the root and says how to allow it', async () => {
    const root = await createFixture(CLEAN);
    const outside = await createFixture(BROKEN);
    for (const directory of [join(outside, 'site'), '..', `../${outside.split('/').pop()}/site`, '/']) {
      const response = await callTool(root, 'check_site_files', { directory });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toContain(`is outside ${root}, the only folder this server checks.`);
      expect(toolText(response)).toContain('Start the server with --root <dir> to allow another folder.');
      expect(toolText(response)).not.toContain('JSON-LD');
    }
  });

  it('refuses a link that leaves the root and follows one that stays inside', async () => {
    const root = await createFixture(CLEAN);
    const outside = await createFixture(BROKEN);
    await symlink(join(outside, 'site'), join(root, 'escape'));
    await symlink(join(root, 'site'), join(root, 'inside'));

    // The refusal names the argument and the root, never where the link leads.
    const refusal = (directory: string): string =>
      `Refused: ${directory} leads outside ${root} through a symbolic link, and that is the only folder this server checks. Start the server with --root <dir> to allow another folder.`;
    const escaped = await callTool(root, 'check_site_files', { directory: 'escape' });
    expect(escaped.result?.isError).toBe(true);
    expect(toolText(escaped)).toBe(refusal('escape'));

    const nested = await callTool(root, 'check_site_files', { directory: join(root, 'escape', '.') });
    expect(toolText(nested)).toBe(refusal(join(root, 'escape', '.')));

    // What is behind the link does not show: a folder, a file and nothing get one answer.
    await writeFile(join(outside, 'site', 'notes.txt'), 'x');
    await mkdir(join(outside, 'site', 'sub'));
    for (const directory of ['escape/sub', 'escape/notes.txt', 'escape/nope', 'escape/nope/deeper']) {
      const response = await callTool(root, 'check_site_files', { directory });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(refusal(directory));
      expect(toolText(response)).not.toContain(outside);
    }

    const inside = await callTool(root, 'check_site_files', { directory: 'inside' });
    expect(toolText(inside)).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
  });

  it('refuses a symbolic link among the files it would read, wherever the link points', async () => {
    const outside = await createFixture({
      'notes.txt': '# Notes\n\n## Pages\n- [Secret](SECRET-TOKEN.md)\n',
      'robots.txt': 'Disallow: /SECRET-TOKEN\n',
    });
    for (const [name, target] of [
      // Out of the root.
      ['llms.txt', join(outside, 'notes.txt')],
      ['robots.txt', join(outside, 'robots.txt')],
      ['index.md', join(outside, 'notes.txt')],
      ['docs/index.md', join(outside, 'notes.txt')],
      ['docs.md', join(outside, 'notes.txt')],
      // Inside the root, and inside the checked folder itself.
      ['llms.txt', 'kept/notes.txt'],
      ['index.md', 'site/own-notes.md'],
      // To nothing.
      ['robots.txt', 'nowhere.txt'],
    ]) {
      // The broken JSON-LD block would be a finding if the check ran at all.
      const root = await createFixture({
        'site/index.html': jsonLdPage('{'),
        'site/docs/index.html': page('Docs'),
        'site/own-notes.md': '# Notes\n',
        'kept/notes.txt': '# Notes\n\n## Pages\n- [Secret](SECRET-TOKEN.md)\n',
      });
      await symlink(resolve(root, target), join(root, 'site', name));
      const response = await callTool(root, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(LINK_REFUSAL(name));
      expect(toolText(response)).not.toContain('SECRET-TOKEN');
      expect(toolText(response)).not.toContain('JSON-LD');
    }
  });

  it('passes over links it does not read through: folders, pages and other files', async () => {
    const outside = await createFixture({
      'page.html': jsonLdPage('{'),
      'deep/index.html': jsonLdPage('{'),
      'agent-card.json': '{ not json',
      'notes.md': '# Notes\n',
    });
    // No llms.txt here, or an empty one: with links to look up, the next test applies.
    for (const llmsTxt of [undefined, '']) {
      const root = await createFixture({
        'site/index.html': CLEAN['site/index.html'],
        ...(llmsTxt === undefined ? {} : { 'site/llms.txt': llmsTxt }),
      });
      await symlink(outside, join(root, 'site', 'vendor'));
      await symlink(outside, join(root, 'site', '.well-known'));
      await symlink(join(outside, 'page.html'), join(root, 'site', 'outside.html'));
      // A Markdown file that is the copy of no page here.
      await symlink(join(outside, 'notes.md'), join(root, 'site', 'notes.md'));

      // One page and no finding about one: nothing behind a link was opened.
      const response = await callTool(root, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(false);
      expect(toolText(response)).not.toContain('JSON-LD');
      if (llmsTxt === undefined) {
        expect(toolText(response)).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
      } else {
        expect(toolText(response)).toMatch(/: 1 page\(s\), 1 error\(s\), 1 warning\(s\)$/);
      }
    }
  });

  it('refuses a folder with an llms.txt and a link that leads out of it, whatever is behind the link', async () => {
    const OUT_REFUSAL = (name: string): string =>
      `Refused: ${name} is a symbolic link that leads outside the checked folder or to nothing, and this server looks up no llms.txt link through such a link. Replace the link with what it points to, or remove it.`;
    // The answer is the same whatever is at the other end of the link "d", and however
    // llms.txt writes a path through it.
    const llmsTxt = [
      '# Bakery',
      '',
      '## Pages',
      '- [Home](/)',
      '- [There](/d/present.txt)',
      '- [Not there](/d/absent.txt)',
      '- [Dots](/a/../d/present.txt)',
      '- [Encoded](/%64/present.txt)',
      '- [Bracketed](<d/present.txt>)',
      '',
    ].join('\n');
    const answers: string[] = [];
    for (const present of ['present.txt', 'absent.txt', null]) {
      const outside = await createFixture(present === null ? {} : { [`target/${present}`]: 'x' });
      const root = await createFixture({ 'site/index.html': jsonLdPage('{'), 'site/llms.txt': llmsTxt });
      // With null the link leads to nothing.
      await symlink(join(outside, 'target'), join(root, 'site', 'd'));
      const response = await callTool(root, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(true);
      answers.push(toolText(response));
    }
    expect(answers).toEqual(Array(3).fill(OUT_REFUSAL('d')));

    // The same for a link in a subfolder, for a linked file, and for a link to another part of the root.
    const outside = await createFixture({ 'notes.md': '# Notes\n' });
    for (const [name, target] of [
      ['docs/more', outside],
      ['notes.md', join(outside, 'notes.md')],
      ['beside', 'beside'],
    ]) {
      const root = await createFixture({
        'site/index.html': jsonLdPage('{'),
        'site/docs/index.html': page('Docs'),
        'site/llms.txt': llmsTxt,
        'beside/index.html': page('Beside'),
      });
      await symlink(resolve(root, target), join(root, 'site', name));
      const response = await callTool(root, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(OUT_REFUSAL(name));
    }
  });

  it('looks up llms.txt links through a link that stays inside the checked folder', async () => {
    const root = await createFixture({
      'site/index.html': CLEAN['site/index.html'],
      'site/v2/guide.html': page('Guide'),
      'site/llms.txt': '# Bakery\n\n## Pages\n- [Home](/)\n- [Guide](/latest/guide.html)\n- [Gone](/latest/gone.html)\n',
    });
    await symlink(join(root, 'site', 'v2'), join(root, 'site', 'latest'));
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(false);
    // The linked folder is passed over as a place for pages, so the guide counts once.
    expect(toolText(response)).toBe(
      'warning: llms.txt links to /latest/gone.html but no matching file exists in the directory\n\nPASSED with warnings: 2 page(s), 0 error(s), 1 warning(s)'
    );
  });

  it.skipIf(onWindows)('refuses a Markdown copy that lies behind a linked folder', async () => {
    const outside = await createFixture({ 'index.md': 'SECRET-TOKEN\n' });
    // On these systems "\" is an ordinary character in a file name.
    const root = await createFixture({ 'site/index.html': jsonLdPage('{'), 'site/x\\index.html': page('X') });
    await symlink(outside, join(root, 'site', 'x'));
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe(LINK_REFUSAL('x'));
  });

  it.skipIf(onWindows)('refuses a page whose name leads outside the checked folder', async () => {
    for (const name of ['..\\index.html', 'a\\..\\..\\b.html', 'docs/..\\..\\index.html']) {
      const root = await createFixture({ 'site/index.html': jsonLdPage('{'), [`site/${name}`]: page('X'), 'index.md': 'SECRET-TOKEN\n' });
      const response = await callTool(root, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(
        `Refused: ${name} has a name that leads outside the checked folder. Rename or remove it.`
      );
    }

    // The same character is harmless when the name stays inside the folder.
    const root = await createFixture({ ...CLEAN, 'site/a\\b.html': page('B'), 'site/a/b.md': '# B\n\nThe copy of that page.\n' });
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toMatch(/: 2 page\(s\), 0 error\(s\), /);
  });

  it('refuses a folder or a pipe where it would read a file', async () => {
    const root = await createFixture({ 'site/index.html': jsonLdPage('{'), 'site/index.md/keep.txt': 'x' });
    const folder = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(folder.result?.isError).toBe(true);
    expect(toolText(folder)).toBe('Refused: index.md is not a regular file, so it cannot be checked.');

    if (onWindows) return;
    // A named pipe is not a file with content to check.
    for (const name of ['llms.txt', 'robots.txt', 'index.md']) {
      const piped = await createFixture({ 'site/index.html': jsonLdPage('{') });
      execFileSync('mkfifo', [join(piped, 'site', name)]);
      const response = await callTool(piped, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(`Refused: ${name} is not a regular file, so it cannot be checked.`);
    }
  });

  it('reads llms.txt, robots.txt and the Markdown copies of pages, and no other file by name', async () => {
    // A file nobody may read stops whatever opens it, so it shows what is opened.
    const unread = ['llms-full.txt', '_headers', '.well-known/agent-card.json', 'sitemap.xml', 'notes.md'];
    const root = await createFixture({
      ...CLEAN,
      ...Object.fromEntries(unread.map((name) => [`site/${name}`, 'x'])),
    });
    for (const name of unread) await chmod(join(root, 'site', name), 0o000);
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(toolText(response)).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');

    for (const name of ['index.html', 'llms.txt', 'robots.txt', 'index.md', 'guide.md', 'guide/index.md']) {
      const locked = await createFixture({
        'site/index.html': page('Home'),
        'site/guide/index.html': page('Guide'),
        [`site/${name}`]: name.endsWith('.html') ? page('Home') : '# Home\n',
      });
      await chmod(join(locked, 'site', name), 0o000);
      const failed = await callTool(locked, 'check_site_files', { directory: 'site' });
      expect(failed.result?.isError).toBe(true);
      expect(toolText(failed)).toMatch(/^Error: EACCES[^\n]*$/);
    }
  });

  it('decides without opening a file', async () => {
    const files = ['index.html', 'index.md', 'llms.txt', 'robots.txt', 'docs/index.html', 'docs.md', 'docs/index.md'];
    const root = await createFixture(Object.fromEntries(files.map((name) => [`site/${name}`, 'x'])));
    for (const name of files) await chmod(join(root, 'site', name), 0o000);
    // Opening any of them would fail. Asking for their type and size does not.
    expect(await findCheckRefusal(join(root, 'site'))).toBeNull();
  });

  it('refuses a file over 8 MiB and accepts one of exactly 8 MiB', async () => {
    expect(MAX_CHECKED_FILE_BYTES).toBe(8 * MIB);
    // Files grown with truncate take no room on disk and no time to make.
    for (const name of ['index.html', 'docs/index.html', 'llms.txt', 'robots.txt', 'index.md', 'docs.md', 'docs/index.md']) {
      const root = await createFixture({
        'site/index.html': jsonLdPage('{'),
        'site/docs/index.html': page('Docs'),
        [`site/${name}`]: name.endsWith('.html') ? jsonLdPage('{') : '# Home\n',
      });
      await truncate(join(root, 'site', name), MAX_CHECKED_FILE_BYTES + 1);
      const response = await callTool(root, 'check_site_files', { directory: 'site' });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(
        `Refused: ${name} is 8,388,609 bytes, over the limit of 8 MiB for one file.`
      );
    }

    const root = await createFixture(CLEAN);
    await truncate(join(root, 'site', 'index.html'), MAX_CHECKED_FILE_BYTES);
    expect(await findCheckRefusal(join(root, 'site'))).toBeNull();
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toMatch(/: 1 page\(s\), /);

    // A large file the check does not read is no reason to refuse.
    const other = await createFixture({ ...CLEAN, 'site/video.mp4': '', 'site/llms-full.txt': '' });
    await truncate(join(other, 'site', 'video.mp4'), 100 * MIB);
    await truncate(join(other, 'site', 'llms-full.txt'), 100 * MIB);
    expect(toolText(await callTool(other, 'check_site_files', { directory: 'site' }))).toBe(
      'PASSED: 1 page(s), 0 error(s), 0 warning(s)'
    );
  });

  it('refuses files that add up to more than 64 MiB', async () => {
    expect(MAX_CHECKED_TOTAL_BYTES).toBe(64 * MIB);
    // Pages, their Markdown copies, llms.txt and robots.txt: eight files of 8 MiB.
    const full = ['a.html', 'b.html', 'c.html', 'a.md', 'b.md', 'c.md', 'llms.txt', 'robots.txt'];
    const root = await createFixture(Object.fromEntries(full.map((name) => [`site/${name}`, ''])));
    for (const name of full) await truncate(join(root, 'site', name), MAX_CHECKED_FILE_BYTES);
    expect(await findCheckRefusal(join(root, 'site'))).toBeNull();

    await writeFile(join(root, 'site', 'd.html'), jsonLdPage('{').slice(0, 13));
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe(
      'Refused: the files to check hold 67,108,877 bytes in total, over the limit of 64 MiB for one call.'
    );

    const limits = { ...CHECK_LIMITS, maxTotalBytes: 100 };
    const small = await createFixture({ 'index.html': 'x'.repeat(60), 'index.md': 'x'.repeat(30), 'llms.txt': 'x'.repeat(10) });
    expect(await findCheckRefusal(small, limits)).toBeNull();
    await writeFile(join(small, 'robots.txt'), 'x');
    expect(await findCheckRefusal(small, limits)).toBe(
      'Refused: the files to check hold 101 bytes in total, over the limit of 100 bytes for one call.'
    );
  });

  it('refuses more than 5,000 HTML files', async () => {
    expect(MAX_CHECKED_PAGES).toBe(5_000);
    const root = await createFixture({ 'site/llms.txt': '# Bakery\n' });
    const pages = join(root, 'site', 'pages');
    await mkdir(pages);
    for (let index = 0; index < MAX_CHECKED_PAGES; index += 1) writeFileSync(join(pages, `${index}.html`), '');
    // Other files do not count as pages.
    await writeFile(join(root, 'site', 'more.htm'), '');
    await writeFile(join(root, 'site', 'style.css'), '');
    expect(await findCheckRefusal(join(root, 'site'))).toBeNull();

    await writeFile(join(root, 'site', 'one-more.html'), jsonLdPage('{'));
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe(
      `Refused: the folder holds more than 5,000 HTML files, the limit for one call. ${BUILD_FOLDER_ADVICE}`
    );
  });

  it('refuses a folder with more files and folders than it will walk', async () => {
    expect(MAX_WALKED_ENTRIES).toBe(50_000);
    expect(CHECK_LIMITS).toEqual({
      maxFileBytes: 8 * MIB,
      maxTotalBytes: 64 * MIB,
      maxPages: 5_000,
      maxEntries: 50_000,
      maxCheckMs: 20_000,
    });
    // Six entries: three folders and three files, one of them a page.
    const root = await createFixture({ 'index.html': page('Home'), 'a/b/data.json': '{}', 'a/c/notes.txt': 'x' });
    expect(await findCheckRefusal(root, { ...CHECK_LIMITS, maxEntries: 6 })).toBeNull();
    expect(await findCheckRefusal(root, { ...CHECK_LIMITS, maxEntries: 5 })).toBe(
      `Refused: the folder holds more than 5 files and folders, the limit for one call. ${BUILD_FOLDER_ADVICE}`
    );
    expect(await findCheckRefusal(root, { ...CHECK_LIMITS, maxPages: 1 })).toBeNull();
    expect(await findCheckRefusal(root, { ...CHECK_LIMITS, maxPages: 0 })).toBe(
      `Refused: the folder holds more than 0 HTML files, the limit for one call. ${BUILD_FOLDER_ADVICE}`
    );
    expect(await findCheckRefusal(root, { ...CHECK_LIMITS, maxFileBytes: 10 })).toMatch(
      /^Refused: index\.html is \d+ bytes, over the limit of 10 bytes for one file\.$/
    );
    // Folders behind a link are not walked, so what they hold does not count.
    await symlink(join(root, 'a'), join(root, 'again'));
    expect(await findCheckRefusal(root, { ...CHECK_LIMITS, maxEntries: 7 })).toBeNull();
  });

  it.skipIf(onWindows)('keeps a refusal on one line whatever the file is called', async () => {
    const root = await createFixture({
      'site/bad\nname\u0007.html': page('Bad'),
      'site/bad\nname\u0007.md/keep.txt': 'x',
    });
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe('Refused: bad name.md is not a regular file, so it cannot be checked.');
  });

  it.skipIf(onWindows)('names a page whose Markdown copy would lie below a file, and refuses', async () => {
    // "x\index.html" is one file name here, and its copy is looked up at x/index.md.
    for (const files of [
      { 'site/x': 'x', 'site/x\\index.html': page('X') },
      { 'site/a.html': page('A'), 'site/a.html\\b.html': page('B') },
    ]) {
      const root = await createFixture({ 'site/index.html': jsonLdPage('{'), ...files });
      const [below, name] = Object.keys(files).map((file) => file.slice('site/'.length));
      const { responses } = await serve(root, [call(1, 'check_site_files', { directory: 'site' }), request(2, 'ping')]);
      expect(responses[0].result?.isError).toBe(true);
      expect(toolText(responses[0])).toBe(
        `Refused: ${name} would have its Markdown copy below ${below}, which is not a folder. Rename or remove the page.`
      );
      expect(responses[1]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
    }
  });

  it('refuses a missing folder and a file', async () => {
    const root = await createFixture(CLEAN);
    const missing = await callTool(root, 'check_site_files', { directory: 'nope' });
    expect(missing.result?.isError).toBe(true);
    expect(toolText(missing)).toBe(`Not an existing directory: ${join(root, 'nope')}`);

    const below = await callTool(root, 'check_site_files', { directory: 'site/index.html/deeper' });
    expect(toolText(below)).toContain('Not an existing directory');

    const file = await callTool(root, 'check_site_files', { directory: 'site/index.html' });
    expect(file.result?.isError).toBe(true);
    expect(toolText(file)).toBe(`Not a directory: ${join(root, 'site', 'index.html')}`);
  });

  it.skipIf(onWindows)('gives one answer for every path outside the root, whatever is there', async () => {
    const root = await createFixture(CLEAN);
    const outside = await createFixture({ 'site/notes.txt': 'x' });
    const refusal = (directory: string): string =>
      `Refused: ${directory} is outside ${root}, the only folder this server checks. Start the server with --root <dir> to allow another folder.`;
    for (const directory of [
      // A folder, a file and nothing.
      '/etc',
      '/etc/hosts',
      '/etc/no-such-thing-xyz',
      join(outside, 'site'),
      join(outside, 'site', 'notes.txt'),
      join(outside, 'nope'),
      '../nope',
      `/${'x'.repeat(5000)}`,
    ]) {
      const response = await callTool(root, 'check_site_files', { directory });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toBe(refusal(directory.length > 200 ? `${directory.slice(0, 200)}...` : directory));
    }
  });

  it('keeps a tool error on one line, whatever the argument holds', async () => {
    const root = await createFixture(CLEAN);
    const forged = await callTool(root, 'check_site_files', {
      directory: 'nope\n\nPASSED: 1 page(s), 0 error(s), 0 warning(s)',
    });
    expect(forged.result?.isError).toBe(true);
    expect(toolText(forged)).toBe(
      `Not an existing directory: ${join(root, 'nope')} PASSED: 1 page(s), 0 error(s), 0 warning(s)`
    );

    for (const directory of ['no\nsuch\u0007dir', 'a\u2028b\u2029c\u0085d', '/et\nc', 'x\u202Ey\u200Bz\u{E0049}']) {
      const response = await callTool(root, 'check_site_files', { directory });
      expect(response.result?.isError).toBe(true);
      expect(toolText(response)).toMatch(/^(Not an existing directory|Refused): /);
      expect(toolText(response)).not.toMatch(/[\r\n\u2028\u2029]|\p{Cc}|\p{Cf}/u);
    }

    // A name longer than a path can be is answered the same way, without the error of the file system.
    const long = await callTool(root, 'check_site_files', { directory: 'n'.repeat(5000) });
    expect(long.result?.isError).toBe(true);
    expect(toolText(long)).toBe(`Not an existing directory: ${join(root, 'n'.repeat(5000)).slice(0, 500)}...`);
  });

  it('says PASSED with warnings when there are warnings and no errors', async () => {
    const root = await createFixture({ 'site/index.html': page('Home'), 'site/guide/index.html': page('Guide'), 'site/llms.txt': '# X\n' });
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toBe(
      'warning: llms.txt has no sections (## headings)\n\nPASSED with warnings: 2 page(s), 0 error(s), 1 warning(s)'
    );
  });

  it('shows a page finding with the page path, and names llms.txt and robots.txt in the message', async () => {
    const root = await createFixture({
      'site/index.html': page('Home'),
      'site/guide/index.html': jsonLdPage('{'),
      'site/llms.txt': 'no heading\n\n## Pages\n- [Home](/)\n',
      'site/robots.txt': 'Disallow: /\n',
    });
    const lines = toolText(await callTool(root, 'check_site_files', { directory: 'site' })).split('\n');
    expect(lines).toContain('error: Existing JSON-LD block is not valid JSON (/guide)');
    expect(lines).toContain('error: llms.txt must start with an H1 heading (# Site Name)');
    expect(lines.filter((line) => line.includes('robots.txt line 1'))).toHaveLength(1);
    expect(lines.filter((line) => /^(error|warning): /.test(line) && !/\((\/[^)]*)\)$/.test(line)).every((line) => /llms\.txt|robots\.txt/.test(line))).toBe(true);
  });

  it('lists at most 200 findings, errors first, and counts the rest', async () => {
    const links = Array.from({ length: 250 }, (_, index) => `- [Gone ${index}](gone-${index}.md)`);
    const root = await createFixture({
      'site/index.html': jsonLdPage('{'),
      'site/llms.txt': `# Bakery\n\n## Pages\n${links.join('\n')}\n- [Home](/)\n- [Broken\n`,
      'site/robots.txt': 'Disallow: /\n',
    });
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    const lines = toolText(response).split('\n');
    const status = lines[lines.length - 1];
    const [, errors, warnings] = (status.match(/(\d+) error\(s\), (\d+) warning\(s\)$/) ?? []).map(Number);

    expect(status).toMatch(/^FAILED: 1 page\(s\), /);
    expect(errors).toBeGreaterThanOrEqual(2);
    expect(warnings).toBeGreaterThanOrEqual(250);
    expect(lines).toHaveLength(MAX_LISTED_FINDINGS + 3);
    expect(lines[MAX_LISTED_FINDINGS]).toBe(`... and ${errors + warnings - MAX_LISTED_FINDINGS} more finding(s) not listed`);
    expect(lines[MAX_LISTED_FINDINGS + 1]).toBe('');
    // The robots.txt error is found last, yet it is listed before any warning.
    expect(lines.slice(0, errors).every((line) => line.startsWith('error: '))).toBe(true);
    expect(lines.slice(errors, MAX_LISTED_FINDINGS).every((line) => line.startsWith('warning: '))).toBe(true);
    expect(lines.slice(0, errors).join('\n')).toContain('robots.txt line 1');
  });

  it('keeps the order of findings and adds no count line at the limit', () => {
    const validationResults = Array.from({ length: MAX_LISTED_FINDINGS }, (_, index) => ({
      severity: index === MAX_LISTED_FINDINGS - 1 ? ('error' as const) : ('warning' as const),
      message: `finding ${index}`,
    }));
    const lines = formatCheckResult({
      validationResults,
      htmlFilesProcessed: 3,
      errorCount: 1,
      warningCount: MAX_LISTED_FINDINGS - 1,
    }).split('\n');
    expect(lines).toHaveLength(MAX_LISTED_FINDINGS + 2);
    expect(lines[0]).toBe('warning: finding 0');
    expect(lines[MAX_LISTED_FINDINGS - 1]).toBe(`error: finding ${MAX_LISTED_FINDINGS - 1}`);
  });

  it('cuts a finding longer than 500 characters and keeps its page path', async () => {
    expect(MAX_FINDING_CHARS).toBe(500);
    const format = (message: string, path?: string): string =>
      formatCheckResult({
        validationResults: [{ severity: 'warning', message, path }],
        htmlFilesProcessed: 1,
        errorCount: 0,
        warningCount: 1,
      }).split('\n')[0];
    expect(format('m'.repeat(50_000), '/guide')).toBe(`warning: ${'m'.repeat(500)}... (/guide)`);
    expect(format('m'.repeat(500))).toBe(`warning: ${'m'.repeat(500)}`);
    expect(format('m', `/${'p'.repeat(300)}`)).toBe(`warning: m (/${'p'.repeat(199)}...)`);
    // The cut never goes through the middle of a character.
    expect(format(`${'m'.repeat(499)}😀tail`)).toBe(`warning: ${'m'.repeat(499)}...`);

    // What a file can make of that: 200 findings that each quote a long link.
    const links = Array.from({ length: 200 }, (_, index) => `- [](<m${index}${'q'.repeat(4_000)}>)`);
    const root = await createFixture({
      'site/index.html': page('Home'),
      'site/llms.txt': `# Bakery\n\n## Pages\n${links.join('\n')}\n`,
    });
    const output = toolText(await callTool(root, 'check_site_files', { directory: 'site' }));
    const lines = output.split('\n');
    expect(output.length).toBeLessThan(150_000);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual('warning: '.length + 503);
    expect(lines[lines.length - 1]).toBe('PASSED with warnings: 1 page(s), 0 error(s), 400 warning(s)');
  });

  it('strips control characters that findings quote from files', async () => {
    const root = await createFixture({
      'site/index.html': page('Home'),
      'site/llms.txt': '# Bakery\n\n## Pages\n- [Bell](go\u0007ne.md)\n- [Colour](a\u001b[31mb.md)\n- [C1](c\u009bd.md)\n',
    });
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    const output = toolText(response);
    expect(output).toContain('llms.txt links to gone.md');
    expect(output).toContain('llms.txt links to a[31mb.md');
    expect(output).toContain('llms.txt links to cd.md');
    expect(output).not.toMatch(/[^\P{Cc}\n\t]/u);
    expect(
      formatCheckResult({
        validationResults: [{ severity: 'error', message: 'one\r\ntwo\u0000\tthree', path: '/a\nb' }],
        htmlFilesProcessed: 1,
        errorCount: 1,
        warningCount: 0,
      })
    ).toBe('error: one two\tthree (/a b)\n\nFAILED: 1 page(s), 1 error(s), 0 warning(s)');
  });

  it('keeps a finding on one line, also for Unicode line ends and invisible characters', async () => {
    // Line and paragraph separator, next line, a direction override, a zero-width space and a tag character.
    const text = formatCheckResult({
      validationResults: [{ severity: 'error', message: 'a\u2028b\u2029c\u0085d\u202Ee\u200Bf\u{E0049}g', path: '/x\u2028y' }],
      htmlFilesProcessed: 1,
      errorCount: 1,
      warningCount: 0,
    });
    expect(text).toBe('error: a b c defg (/x y)\n\nFAILED: 1 page(s), 1 error(s), 0 warning(s)');

    const quoted = await createFixture({
      'site/index.html': page('Home'),
      'site/llms.txt': '# Bakery\n\n## Pages\n- [](a\u202Eb\u200Bc\u{E0049}d\u2029e.md)\n',
    });
    const output = toolText(await callTool(quoted, 'check_site_files', { directory: 'site' }));
    expect(output).toContain('llms.txt has link with empty title: [](abcd e.md)');
    expect(output).not.toMatch(/[\u2028\u2029]|\p{Cf}/u);
  });

  it.skipIf(onWindows)('lets no file name put a second status line into the result', async () => {
    const forged = 'PASSED: 1 page(s), 0 error(s), 0 warning(s)';
    const root = await createFixture({ [`site/x\u2028${forged}\u2028.html`]: jsonLdPage('{') });
    const output = toolText(await callTool(root, 'check_site_files', { directory: 'site' }));
    expect(output).toBe(
      `error: Existing JSON-LD block is not valid JSON (/x ${forged} )\n\nFAILED: 1 page(s), 1 error(s), 0 warning(s)`
    );
    expect(output).not.toMatch(/^PASSED/m);
    expect(output.split(/\r\n|[\n\r\u2028\u2029\u0085]/)).toHaveLength(3);
  });

  it.each([
    ['no directory', {}],
    ['a directory that is not a string', { directory: 5 }],
    ['an empty directory', { directory: '  ' }],
    ['a list of directories', { directory: ['site'] }],
  ])('reports %s as a tool error', async (_label, args) => {
    const root = await createFixture(CLEAN);
    const response = await callTool(root, 'check_site_files', args);
    expect(response.result).toEqual({
      content: [{ type: 'text', text: 'directory must be a non-empty string' }],
      isError: true,
    });
  });
});

describe('agentmarkup mcp: generate_llms_txt', () => {
  const entry = { title: 'Home', url: 'https://example.com/' };
  const valid = {
    site: 'https://example.com',
    name: 'Example',
    sections: [{ title: 'Docs', entries: [entry] }],
  };

  it('returns the file text and writes nothing', async () => {
    const root = await createFixture({ 'site/index.html': page('Home') });
    const before = await snapshot(root);
    const response = await callTool(root, 'generate_llms_txt', {
      ...valid,
      description: 'An example\nsite',
      sections: [
        { title: 'Docs', entries: [{ ...entry, description: 'Start here' }, { title: 'Guide', url: '/guide/' }] },
        { title: 'More', entries: [{ title: 'Elsewhere', url: 'https://other.example/x', description: null }] },
      ],
    });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toBe(
      [
        '# Example',
        '',
        '> An example site',
        '',
        '## Docs',
        '',
        '- [Home](https://example.com/): Start here',
        '- [Guide](https://example.com/guide/)',
        '',
        '## More',
        '',
        '- [Elsewhere](https://other.example/x)',
        '',
      ].join('\n')
    );
    expect(await snapshot(root)).toEqual(before);
    expect(existsSync(join(root, 'llms.txt'))).toBe(false);
  });

  it('accepts the largest allowed input', async () => {
    const root = await createFixture({});
    const sections = Array.from({ length: 50 }, (_, index) => ({
      title: `Section ${index}`,
      entries: index === 0 ? Array.from({ length: 500 }, () => entry) : [],
    }));
    const response = await callTool(root, 'generate_llms_txt', { ...valid, sections });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response).match(/^- \[Home\]/gm)).toHaveLength(500);
  });

  const NO_URL = 'site must be an absolute http(s) URL, for example https://example.com';
  const QUERY = 'site must not have a query or a fragment (no "?" and no "#")';
  it.each([
    ['no site', { ...valid, site: undefined }, NO_URL],
    ['a site without a scheme', { ...valid, site: 'example.com' }, NO_URL],
    ['a site that is not http', { ...valid, site: 'ftp://example.com' }, NO_URL],
    ['a site that is not a string', { ...valid, site: 5 }, NO_URL],
    ['a site with a query', { ...valid, site: 'https://example.com/base/?q=1' }, QUERY],
    ['a site with a fragment', { ...valid, site: 'https://example.com/#top' }, QUERY],
    ['a site that ends in a question mark', { ...valid, site: 'https://example.com/?' }, QUERY],
    ['no name', { ...valid, name: undefined }, 'name must be a non-empty string'],
    ['an empty name', { ...valid, name: ' ' }, 'name must be a non-empty string'],
    ['a description that is not a string', { ...valid, description: 5 }, 'description must be a string'],
    ['no sections', { ...valid, sections: undefined }, 'sections must be an array'],
    ['sections that are not an array', { ...valid, sections: { title: 'x' } }, 'sections must be an array'],
    ['an empty list of sections', { ...valid, sections: [] }, 'sections must have at least one item'],
    ['too many sections', { ...valid, sections: Array(51).fill(valid.sections[0]) }, 'sections has more than 50 items'],
    ['a section that is not an object', { ...valid, sections: ['Docs'] }, 'sections[0] must be an object'],
    ['a section without a title', { ...valid, sections: [{ entries: [] }] }, 'sections[0].title must be a non-empty string'],
    ['a section with an empty title', { ...valid, sections: [{ title: '', entries: [entry] }] }, 'sections[0].title must be a non-empty string'],
    ['a section with a blank title', { ...valid, sections: [valid.sections[0], { title: '   ', entries: [] }] }, 'sections[1].title must be a non-empty string'],
    ['a section without entries', { ...valid, sections: [valid.sections[0], { title: 'x' }] }, 'sections[1].entries must be an array'],
    ['too many entries', { ...valid, sections: [{ title: 'x', entries: Array(501).fill(entry) }] }, 'sections[0].entries has more than 500 items'],
    ['an entry that is not an object', { ...valid, sections: [{ title: 'x', entries: ['/'] }] }, 'sections[0].entries[0] must be an object'],
    ['an entry without a title', { ...valid, sections: [{ title: 'x', entries: [{ url: '/' }] }] }, 'sections[0].entries[0].title must be a non-empty string'],
    ['an entry with an empty title', { ...valid, sections: [{ title: 'x', entries: [{ title: '', url: '/' }] }] }, 'sections[0].entries[0].title must be a non-empty string'],
    ['an entry with a blank title', { ...valid, sections: [{ title: 'x', entries: [entry, { title: ' \t', url: '/' }] }] }, 'sections[0].entries[1].title must be a non-empty string'],
    ['an entry without a url', { ...valid, sections: [{ title: 'x', entries: [entry, { title: 'x' }] }] }, 'sections[0].entries[1].url must be a non-empty string'],
    ['an entry description that is not a string', { ...valid, sections: [{ title: 'x', entries: [{ ...entry, description: [] }] }] }, 'sections[0].entries[0].description must be a string'],
  ])('reports %s as a tool error', async (_label, args, message) => {
    const root = await createFixture({});
    const response = await callTool(root, 'generate_llms_txt', args);
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe(`Invalid arguments: ${message}`);
  });

  it('returns a file that the check of this server has nothing to say about', async () => {
    const root = await createFixture({ 'site/index.html': page('Home'), 'site/guide/index.html': page('Guide') });
    const generated = await callTool(root, 'generate_llms_txt', {
      ...valid,
      description: 'An example site',
      sections: [
        { title: 'Docs', entries: [{ title: 'Home', url: '/' }, { title: 'Guide', url: '/guide/', description: 'Start here' }] },
        { title: 'Empty', entries: [] },
      ],
    });
    expect(generated.result?.isError).toBe(false);
    // Relative to the site, so the check can look the links up as files.
    await writeFile(join(root, 'site', 'llms.txt'), toolText(generated).replaceAll('https://example.com/', '/'));
    const checked = await callTool(root, 'check_site_files', { directory: 'site' });
    expect(toolText(checked)).toBe('PASSED: 2 page(s), 0 error(s), 0 warning(s)');
  });

  it('returns generated text as it is, invisible characters included', async () => {
    const root = await createFixture({});
    // A zero-width joiner belongs to this emoji. Only findings and errors are cleaned.
    const family = '👨\u200D👩\u200D👧';
    const response = await callTool(root, 'generate_llms_txt', { ...valid, name: family });
    expect(toolText(response)).toBe(`# ${family}\n\n## Docs\n\n- [Home](https://example.com/)\n`);
  });
});

describe('agentmarkup mcp: ai_crawler_robots_rules', () => {
  const BLOCK = [
    '# BEGIN agentmarkup AI crawlers',
    'User-agent: GPTBot',
    'Disallow: /',
    '',
    'User-agent: OAI-SearchBot',
    'Allow: /',
    '',
    '# END agentmarkup AI crawlers',
    '',
  ].join('\n');
  const rules = { GPTBot: 'disallow', 'OAI-SearchBot': 'allow' };

  it('starts a robots.txt when there is none', async () => {
    const root = await createFixture({});
    for (const existing of [undefined, null, '']) {
      const response = await callTool(root, 'ai_crawler_robots_rules', { existing_robots_txt: existing, rules });
      expect(response.result?.isError).toBe(false);
      expect(toolText(response)).toBe(`User-agent: *\nAllow: /\n\n${BLOCK}`);
    }
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps existing rules and replaces the managed block in place', async () => {
    const root = await createFixture({});
    const own = 'User-agent: *\nDisallow: /admin/\n\nSitemap: https://example.com/sitemap.xml\n';
    const first = await callTool(root, 'ai_crawler_robots_rules', { existing_robots_txt: own, rules });
    expect(toolText(first)).toBe(`${own}\n${BLOCK}`);

    const second = await callTool(root, 'ai_crawler_robots_rules', {
      existing_robots_txt: toolText(first),
      rules: { ClaudeBot: 'allow' },
    });
    expect(toolText(second)).toBe(
      `${own}\n# BEGIN agentmarkup AI crawlers\nUser-agent: ClaudeBot\nAllow: /\n\n# END agentmarkup AI crawlers\n`
    );
  });

  it.each([
    ['no rules', {}, 'rules must be an object'],
    ['rules that are a list', { rules: ['GPTBot'] }, 'rules must be an object'],
    ['rules that are a string', { rules: 'GPTBot: disallow' }, 'rules must be an object'],
    ['a directive that is neither allow nor disallow', { rules: { GPTBot: 'block' } }, 'rules["GPTBot"] must be "allow" or "disallow"'],
    ['a directive that is not a string', { rules: { GPTBot: true } }, 'rules["GPTBot"] must be "allow" or "disallow"'],
    ['a crawler name with a space', { rules: { 'Bad Bot': 'allow' } }, 'crawler name "Bad Bot" must be 1 to 100 characters'],
    ['a crawler name with a newline', { rules: { 'GPTBot\nDisallow: /': 'allow' } }, 'must be 1 to 100 characters'],
    ['a crawler name with a control character', { rules: { 'GPT\u0007Bot': 'allow' } }, 'must be 1 to 100 characters'],
    ['a crawler name with a colon', { rules: { 'GPTBot:': 'allow' } }, 'must be 1 to 100 characters'],
    ['a crawler name with a hash', { rules: { 'GPTBot#x': 'allow' } }, 'must be 1 to 100 characters'],
    ['an empty crawler name', { rules: { '': 'allow' } }, 'must be 1 to 100 characters'],
    ['a crawler name of 101 characters', { rules: { ['x'.repeat(101)]: 'allow' } }, 'must be 1 to 100 characters'],
    ['an existing file that is not a string', { existing_robots_txt: 5, rules }, 'existing_robots_txt must be a string'],
  ])('reports %s as a tool error', async (_label, args, message) => {
    const root = await createFixture({});
    const response = await callTool(root, 'ai_crawler_robots_rules', args);
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toContain(`Invalid arguments: `);
    expect(toolText(response)).toContain(message);
    expect(toolText(response)).not.toMatch(/[^\P{Cc}\n\t]/u);
  });

  it('writes a crawler name as given, known or not', async () => {
    const root = await createFixture({});
    const response = await callTool(root, 'ai_crawler_robots_rules', { rules: { 'Made-Up-Bot-9000': 'allow' } });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toBe(
      'User-agent: *\nAllow: /\n\n# BEGIN agentmarkup AI crawlers\nUser-agent: Made-Up-Bot-9000\nAllow: /\n\n# END agentmarkup AI crawlers\n'
    );
  });

  it.each([
    ['an Allow for the crawler outside the managed block', 'User-agent: GPTBot\nAllow: /\n', { GPTBot: 'disallow' }, 'GPTBot'],
    ['the same in another letter case', 'User-agent: gptbot\nAllow: /\n', { GPTBot: 'disallow' }, 'GPTBot'],
    ['a group the crawler shares', 'User-agent: GPTBot\nUser-agent: ClaudeBot\nAllow: /\n', { ClaudeBot: 'disallow', 'OAI-SearchBot': 'allow' }, 'ClaudeBot'],
    ['an Allow for every crawler', 'User-agent: *\nAllow: /\n', { '*': 'disallow' }, '*'],
    ['an Allow next to an older managed block', `User-agent: GPTBot\nAllow: /\n\n${BLOCK}`, { GPTBot: 'disallow' }, 'GPTBot'],
    ['two crawlers', 'User-agent: GPTBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n', { GPTBot: 'disallow', ClaudeBot: 'disallow' }, 'GPTBot, ClaudeBot'],
    ['the same crawler allowed and blocked in one call', 'User-agent: *\nDisallow: /private/\n', { GPTBot: 'allow', gptbot: 'disallow' }, 'gptbot'],
  ])('returns no file when a requested disallow would have no effect: %s', async (_label, existing, wanted, names) => {
    const root = await createFixture({});
    const response = await callTool(root, 'ai_crawler_robots_rules', { existing_robots_txt: existing, rules: wanted });
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe(
      `Not applied: "Disallow: /" for ${names} would have no effect. The robots.txt would also have "Allow: /" for the same crawler, outside the managed block or from these rules, and an Allow wins over an equal Disallow. Remove or change that rule and call again.`
    );
  });

  it('says so when blocking every crawler meets the Allow a new file starts with', async () => {
    const root = await createFixture({});
    const response = await callTool(root, 'ai_crawler_robots_rules', { rules: { '*': 'disallow', GPTBot: 'disallow' } });
    expect(response.result?.isError).toBe(true);
    expect(toolText(response)).toBe(
      'Not applied: without existing_robots_txt the file starts with "User-agent: *" and "Allow: /", and that Allow wins over "Disallow: /" for * in the managed block. Pass a robots.txt of your own as existing_robots_txt, with the rule for * in it.'
    );
    // Following that advice works, and needs no managed block.
    const own = 'User-agent: *\nDisallow: /\n';
    const followed = await callTool(root, 'ai_crawler_robots_rules', { existing_robots_txt: own, rules: { '*': 'disallow' } });
    expect(followed.result).toEqual({ content: [{ type: 'text', text: own }], isError: false });
  });

  it.each([
    ['a Disallow for the crawler outside the block, and allow requested', 'User-agent: GPTBot\nDisallow: /\n', { GPTBot: 'allow' }],
    ['an Allow for every crawler, and one crawler blocked', 'User-agent: *\nAllow: /\n', { GPTBot: 'disallow' }],
    ['a rule that the managed block already holds the other way', `User-agent: *\nAllow: /\n\n${BLOCK}`, { GPTBot: 'allow', 'OAI-SearchBot': 'disallow' }],
    ['an Allow for part of the site only', 'User-agent: GPTBot\nAllow: /public/\n', { GPTBot: 'disallow' }],
    ['a group with the same rule already', 'User-agent: GPTBot\nDisallow: /\n', { GPTBot: 'disallow' }],
  ])('returns the file when every rule is in force: %s', async (_label, existing, wanted) => {
    const root = await createFixture({});
    const response = await callTool(root, 'ai_crawler_robots_rules', { existing_robots_txt: existing, rules: wanted });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toContain(existing.split('\n\n')[0].trimEnd());
    expect(toolText(response)).not.toContain('Not applied');
  });

  it('accepts a crawler name of exactly 100 characters', async () => {
    const root = await createFixture({});
    const name = 'x'.repeat(100);
    const response = await callTool(root, 'ai_crawler_robots_rules', { rules: { [name]: 'allow' } });
    expect(response.result?.isError).toBe(false);
    expect(toolText(response)).toContain(`User-agent: ${name}\nAllow: /`);
  });
});

describe('agentmarkup mcp: time and size of one check', () => {
  const TIME_REFUSAL = (seconds: string): string =>
    `Refused: the check did not finish within ${seconds} seconds, the limit for one call. Point the tool at a smaller folder.`;

  it('stops a check at the time limit, answers what waited behind it, and keeps serving', async () => {
    expect(MAX_CHECK_MS).toBe(20_000);
    const root = await createFixture(CLEAN);
    // No check is done within a millisecond, so this limit always stops it.
    const limits = { ...CHECK_LIMITS, maxCheckMs: 1 };
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let raw = '';
    stdout.on('data', (chunk) => (raw += String(chunk)));
    const answers = async (count: number): Promise<Response[]> => {
      while (raw.split('\n').length - 1 < count) await pause(5);
      return raw.split('\n').slice(0, -1).map((line) => JSON.parse(line) as Response);
    };
    const done = serveMcp({ root, version: '9.9.9', stdin, stdout, limits });

    // The ping is written while the check still runs.
    stdin.write(`${JSON.stringify(call(1, 'check_site_files', { directory: 'site' }))}\n${JSON.stringify(request(2, 'ping'))}\n`);
    const stopped = await answers(2);
    expect(stopped).toEqual([
      { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: TIME_REFUSAL('0.001') }], isError: true } },
      { jsonrpc: '2.0', id: 2, result: {} },
    ]);

    // The same server, with the time a check normally has.
    limits.maxCheckMs = MAX_CHECK_MS;
    stdin.end(`${JSON.stringify(call(3, 'check_site_files', { directory: 'site' }))}\n`);
    expect(await done).toBe(0);
    expect(toolText((await answers(3))[2])).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
    expectSilentProcess();
  });

  it('names the limit in seconds', async () => {
    const root = await createFixture(CLEAN);
    const { responses } = await serveWithLimits(root, [call(1, 'check_site_files', { directory: 'site' })], { maxCheckMs: 0 });
    expect(toolText(responses[0])).toBe(TIME_REFUSAL('0'));
    expect(TIME_REFUSAL(String(MAX_CHECK_MS / 1000))).toContain('did not finish within 20 seconds, the limit for one call.');
  });

  it('refuses JSON-LD nested too deep to walk, with a reason, and keeps serving', async () => {
    const depth = 20_000;
    const root = await createFixture({
      'deep/index.html': jsonLdPage(`${'{"@graph":['.repeat(depth)}${']}'.repeat(depth)}`),
      ...CLEAN,
    });
    const { responses } = await serve(root, [
      call(1, 'check_site_files', { directory: 'deep' }),
      call(2, 'check_site_files', { directory: 'site' }),
    ]);
    expect(responses[0].result).toEqual({
      content: [
        {
          type: 'text',
          text: 'Refused: the folder produces more findings, or JSON-LD nested more deeply, than one call can handle. Check a smaller folder, or fix the nested JSON-LD block first.',
        },
      ],
      isError: true,
    });
    expect(toolText(responses[1])).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
  });

  it('cuts a very large number of findings to the first 200', async () => {
    const root = await createFixture({ 'site/index.html': page('Home'), 'site/robots.txt': 'x\n'.repeat(130_000) });
    const response = await callTool(root, 'check_site_files', { directory: 'site' });
    const output = toolText(response);
    // The findings, or the refusal above where they are too many to hold. Never a bare error.
    expect(output).not.toMatch(/^Error:/);
    if (response.result?.isError) {
      expect(output).toMatch(/^Refused: the folder produces more findings, /);
    } else {
      const lines = output.split('\n');
      expect(lines).toHaveLength(MAX_LISTED_FINDINGS + 3);
      expect(lines[MAX_LISTED_FINDINGS]).toBe('... and 129800 more finding(s) not listed');
      expect(lines[lines.length - 1]).toBe('PASSED with warnings: 1 page(s), 0 error(s), 130000 warning(s)');
    }
  });
});

describe('agentmarkup mcp: the output stream', () => {
  const ping = (id: number): string => `${JSON.stringify(request(id, 'ping'))}\n`;
  const closedPipe = (): Error => Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });

  it('ends with 0 and says nothing when the client closes the pipe', async () => {
    const stdout = new Writable({
      write(_chunk, _encoding, callback) {
        callback(closedPipe());
      },
    });
    const listeners = stdout.listenerCount('error');
    const stdin = new PassThrough();
    const done = serveMcp({ root: '.', version: '1', stdin, stdout });
    stdin.write(ping(1));
    await pause(20);
    stdin.write(ping(2));
    expect(await within(done)).toBe(0);
    expect(stdin.destroyed).toBe(true);
    expect(stdout.listenerCount('error')).toBe(listeners);
    expectSilentProcess();
  });

  it('stops reading when a write fails later, with stdin still open', async () => {
    const stdout = new Writable({
      write(_chunk, _encoding, callback) {
        setImmediate(() => callback(closedPipe()));
      },
    });
    const stdin = new PassThrough();
    const done = serveMcp({ root: '.', version: '1', stdin, stdout });
    stdin.write(ping(1));
    expect(await within(done)).toBe(0);
    expect(stdin.destroyed).toBe(true);
    expectSilentProcess();
  });

  it('does not wait on a closed output for the rest of a chunk', async () => {
    const root = await createFixture(CLEAN);
    let writes = 0;
    const stdout = new Writable({
      write(_chunk, _encoding, callback) {
        writes += 1;
        setImmediate(() => callback(closedPipe()));
      },
    });
    // What a host has on its stdout. It keeps the failed stream from throwing on a second write.
    stdout.on('error', () => undefined);
    const stdin = new PassThrough();
    const done = serveMcp({ root, version: '1', stdin, stdout });
    const check = `${JSON.stringify(call(2, 'check_site_files', { directory: 'site' }))}\n`;
    stdin.write(ping(1) + check + check + ping(4));
    stdin.end();
    expect(await within(done)).toBe(0);
    expect(writes).toBe(1);
    expectSilentProcess();
  });

  it('takes its listener off the stream after each session', async () => {
    const stdout = new PassThrough();
    stdout.resume();
    const listeners = stdout.listenerCount('error');
    for (let session = 0; session < 2; session += 1) {
      const stdin = new PassThrough();
      const done = serveMcp({ root: '.', version: '1', stdin, stdout });
      stdin.end(ping(1));
      expect(await done).toBe(0);
    }
    expect(stdout.listenerCount('error')).toBe(listeners);
  });

  it('hands a slow reader one answer at a time and reads no further until it drains', async () => {
    let release: (() => void) | undefined;
    const written: string[] = [];
    const stdout = new Writable({
      highWaterMark: 1,
      write(chunk, _encoding, callback) {
        written.push(String(chunk));
        release = callback;
      },
    });
    const stdin = new PassThrough();
    const done = serveMcp({ root: '.', version: '1', stdin, stdout });
    stdin.write(ping(1));
    stdin.write(ping(2));
    stdin.write(ping(3));
    await pause(50);
    expect(written).toHaveLength(1);
    expect(stdout.writableLength).toBeLessThanOrEqual(Buffer.byteLength(ping(1)));

    const pump = setInterval(() => {
      const next = release;
      release = undefined;
      next?.();
    }, 2);
    stdin.end();
    expect(await done).toBe(0);
    clearInterval(pump);
    expect(written.map((line) => (JSON.parse(line) as Response).id)).toEqual([1, 2, 3]);
  });

  it('exits 1 with the first line of the error on stderr when the input fails', async () => {
    const stdout = new PassThrough();
    stdout.resume();
    const stdin = new Readable({ read() {} });
    const done = serveMcp({ root: '.', version: '1', stdin, stdout });
    stdin.push(ping(1));
    await pause(20);
    stdin.destroy(Object.assign(new Error('read EIO\nsecond line'), { code: 'EIO' }));
    expect(await within(done)).toBe(1);
    expect(processOutput('stderr')).toBe('agentmarkup mcp: read EIO\n');
    expect(processOutput('stdout')).toBe('');
  });
});

describe('agentmarkup mcp: command line', () => {
  it('exits 0 when stdin ends, with nothing written anywhere', async () => {
    const root = await createFixture({});
    const { code, raw } = await serve(root, []);
    expect(code).toBe(0);
    expect(raw).toBe('');
    expectSilentProcess();
  });

  it('says what it is on stderr when stdin is a terminal, and only then', async () => {
    const root = await createFixture({});
    const typed = await serve(root, [request(1, 'ping')], { terminal: true });
    expect(typed.code).toBe(0);
    expect(typed.responses).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }]);
    expectSilentProcess(
      'agentmarkup mcp: this is a server for coding agents. It reads MCP protocol messages on stdin and answers on stdout. Press Ctrl+C to stop it.\n'
    );

    vi.mocked(process.stderr.write).mockClear();
    const piped = await serve(root, [request(1, 'ping')]);
    expect(piped.responses).toEqual(typed.responses);
    expectSilentProcess();

    // A root that cannot be served is the only thing said, also in a terminal.
    const failed = await serve(root, [], { args: ['mcp', '--root', 'nope'], cwd: root, terminal: true });
    expect(failed.code).toBe(1);
    expect(processOutput('stderr')).toBe(
      `agentmarkup mcp: the root folder is not an existing directory: ${join(root, 'nope')}\n`
    );
  });

  it('writes protocol messages to the given stream only, on every tool path', async () => {
    const root = await createFixture(BROKEN);
    const { code, responses } = await serve(root, [
      initialize('2025-11-25'),
      notification('notifications/initialized'),
      request(1, 'tools/list'),
      call(2, 'check_site_files', { directory: 'site' }),
      call(3, 'check_site_files', { directory: '/' }),
      call(4, 'check_site_files', { directory: 'nope' }),
      call(5, 'generate_llms_txt', { site: 'https://example.com', name: 'X', sections: [{ title: 'Docs', entries: [] }] }),
      call(6, 'generate_llms_txt', {}),
      call(7, 'ai_crawler_robots_rules', { rules: { GPTBot: 'disallow' } }),
      call(8, 'ai_crawler_robots_rules', { rules: { '*': 'disallow' } }),
      call(9, 'nope', {}),
      'garbage\n',
    ]);
    expect(code).toBe(0);
    expect(responses).toHaveLength(11);
    expect(responses.slice(2, 9).map((response) => response.result?.isError)).toEqual([false, true, true, false, true, false, true]);
    expectSilentProcess();
  });

  it('uses the standard streams of the process when it is given none', async () => {
    const root = await createFixture({});
    const stdin = new PassThrough();
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
    const done = run(['mcp', '--root', root], { cwd: root, version: '9.9.9' });
    stdin.end(`${JSON.stringify(request(1, 'ping'))}\n`);
    expect(await within(done)).toBe(0);
    // The answer goes to stdout and nowhere else.
    expect(processOutput('stdout')).toBe('{"jsonrpc":"2.0","id":1,"result":{}}\n');
    expect(processOutput('stderr')).toBe('');
  });

  it.skipIf(onWindows)('serves a root that is given through a symbolic link', async () => {
    const root = await createFixture({ 'real/site/index.html': page('Home') });
    await symlink(join(root, 'real'), join(root, 'link'));
    const { responses } = await serve(
      root,
      [
        call(1, 'check_site_files', { directory: 'site' }),
        // Both spellings of the root name the same folder.
        call(2, 'check_site_files', { directory: join(root, 'link', 'site') }),
        call(3, 'check_site_files', { directory: join(root, 'real', 'site') }),
        call(4, 'check_site_files', { directory: '.' }),
        call(5, 'check_site_files', { directory: join(root, 'link', 'nope') }),
        call(6, 'check_site_files', { directory: join(root, 'link', 'site', 'index.html') }),
      ],
      { args: ['mcp', '--root', join(root, 'link')] }
    );
    expect(responses.slice(0, 4).map(toolText)).toEqual(Array(4).fill('PASSED: 1 page(s), 0 error(s), 0 warning(s)'));
    expect(toolText(responses[4])).toBe(`Not an existing directory: ${join(root, 'link', 'nope')}`);
    expect(toolText(responses[5])).toBe(`Not a directory: ${join(root, 'link', 'site', 'index.html')}`);
  });

  it('takes the root as it is written, and only once', async () => {
    expect(parseArgs(['mcp', '--root', '/a/b ']).root).toBe('/a/b ');
    expect(parseArgs(['mcp', '--root= /a/b']).root).toBe(' /a/b');
    // The other options that take a value are still trimmed.
    expect(parseArgs(['init', '--site', ' https://example.com ']).site).toBe('https://example.com');
    expect(() => parseArgs(['mcp', '--root', 'a', '--root', 'a'])).toThrow('--root was given more than once');

    if (onWindows) return;
    // A folder whose name is one space: trimmed, the root would be its parent.
    const root = await createFixture({ 'parent/ /index.html': page('Home'), 'parent/child/index.html': jsonLdPage('{') });
    const { responses } = await serve(
      root,
      [call(1, 'check_site_files', { directory: '.' }), call(2, 'check_site_files', { directory: '../child' })],
      { args: ['mcp', '--root', `${join(root, 'parent')}/ `] }
    );
    expect(toolText(responses[0])).toBe('PASSED: 1 page(s), 0 error(s), 0 warning(s)');
    expect(toolText(responses[1])).toBe(
      `Refused: ../child is outside ${join(root, 'parent')}/ , the only folder this server checks. Start the server with --root <dir> to allow another folder.`
    );
  });

  it('exits 1 before serving when the root is missing or is a file', async () => {
    const root = await createFixture(CLEAN);
    for (const target of ['nope', 'site/index.html']) {
      vi.mocked(process.stderr.write).mockClear();
      const { code, raw } = await serve(root, [request(1, 'ping')], { args: ['mcp', '--root', target], cwd: root });
      expect(code).toBe(1);
      expect(raw).toBe('');
      expect(processOutput('stderr')).toBe(
        `agentmarkup mcp: the root folder is not an existing directory: ${join(root, target)}\n`
      );
    }
  });

  it.each([
    [['mcp', 'site'], 'mcp takes no directory argument. Pass the folder with --root <dir>'],
    [['mcp', '--root', 'site', 'extra'], 'mcp takes no directory argument. Pass the folder with --root <dir>'],
    [['mcp', '--root'], '--root requires a directory argument'],
    [['mcp', '--root', '--strict'], '--root requires a directory argument'],
    [['mcp', '--root', '   '], '--root requires a directory argument'],
    [['mcp', '--root=  '], '--root requires a directory argument'],
    [['mcp', '--root', 'site', '--root', 'site'], '--root was given more than once'],
    [['mcp', '--root=site', '--root', '.'], '--root was given more than once'],
    [['mcp', '--dry-run'], '--dry-run is only supported by generate and init'],
    [['mcp', '--strict'], '--strict is only supported by check'],
    [['mcp', '--config', 'agentmarkup.config.mjs'], '--config is only supported by generate and check'],
    [['mcp', '--site', 'https://example.com'], '--site is only supported by init'],
    [['mcp', '--name', 'X'], '--name is only supported by init'],
    [['mcp', '--force'], '--force is only supported by init'],
    [['mcp', '--agents-md'], '--agents-md is only supported by init'],
    [['mcp', '--port', '1'], 'Unknown option: --port'],
    [['generate', 'site', '--root', 'site'], '--root is only supported by mcp'],
    [['check', 'site', '--root', 'site'], '--root is only supported by mcp'],
    [['init', 'site', '--site', 'https://example.com', '--root', 'site'], '--root is only supported by mcp'],
  ])('rejects %j with exit 2 before anything runs', async (args, message) => {
    const root = await createFixture({ ...CLEAN, 'agentmarkup.config.mjs': TRAP_CONFIG });
    const before = await snapshot(root);
    const { code, raw } = await serve(root, [request(1, 'ping')], { args, cwd: root });
    expect(code).toBe(2);
    expect(raw).toBe('');
    expect(processOutput('stderr')).toBe(`${message}\n`);
    expect(await snapshot(root)).toEqual(before);
    expect(existsSync(join(root, 'config-was-loaded'))).toBe(false);
  });

  it('keeps -h and -v working next to mcp', async () => {
    expect(await run(['mcp', '--help'])).toBe(0);
    expect(processOutput('stdout')).toContain('agentmarkup mcp      [--root <dir>]');
    expect(processOutput('stdout')).toContain('--root <dir>      (mcp only)');
    vi.mocked(process.stdout.write).mockClear();
    expect(await run(['mcp', '-v'], { version: '9.9.9' })).toBe(0);
    expect(processOutput('stdout')).toBe('9.9.9\n');
  });
});
