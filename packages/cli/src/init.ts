import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { listStaticPages, type StaticPage } from './process.js';

/** The file `agentmarkup init` writes; the first name the config loader probes. */
export const INIT_CONFIG_FILE = 'agentmarkup.config.mjs';

export interface CreatedConfig {
  /** Source of a dependency-free ES module, so it loads without node_modules. */
  source: string;
  pageCount: number;
  /** The config would sit inside the directory being published. */
  insideDir: boolean;
}

/** Derive a starter config from the HTML in `dir`. Same input gives the same bytes. */
export async function createConfig(options: {
  /** Absolute path to the HTML directory. */
  dir: string;
  cwd: string;
  site: string;
  name?: string;
}): Promise<CreatedConfig> {
  const { dir, cwd, site } = options;
  const files = await listStaticPages(dir);
  const errorPages = files.filter(isErrorPage).map((page) => page.pagePath);
  const pages = files.filter((page) => !isErrorPage(page));
  if (pages.length === 0) {
    throw new Error(`No HTML pages found in ${dir}`);
  }

  const home = pages.find((page) => page.file === 'index.html');
  const ordered = home ? [home, ...pages.filter((page) => page !== home)] : pages;
  const name = options.name ?? home?.siteName ?? home?.title ?? new URL(site).hostname;
  const outDir = relative(cwd, dir).split(sep).join('/') || '.';

  const lines = [
    'export default {',
    `  site: ${JSON.stringify(site)},`,
    `  name: ${JSON.stringify(name)},`,
    ...(home?.description ? [`  description: ${JSON.stringify(home.description)},`] : []),
    `  outDir: ${JSON.stringify(outDir)},`,
    '  llmsTxt: {',
    '    sections: [',
    '      {',
    "        title: 'Pages',",
    '        entries: [',
    ...ordered.flatMap((page) => {
      const url = pageUrl(page);
      return [
        '          {',
        `            title: ${JSON.stringify(page.title ?? url)},`,
        `            url: ${JSON.stringify(url)},`,
        ...(page.description
          ? [`            description: ${JSON.stringify(page.description)},`]
          : []),
        '          },',
      ];
    }),
    '        ],',
    '      },',
    '    ],',
    '  },',
    errorPages.length > 0
      ? `  markdownPages: { enabled: true, exclude: ${JSON.stringify(errorPages)} },`
      : '  markdownPages: { enabled: true },',
    '  // robots.txt is left alone until you set aiCrawlers, for example:',
    "  // aiCrawlers: { 'OAI-SearchBot': 'allow', GPTBot: 'disallow' },",
    '  // Add JSON-LD here, using only facts the site states, for example:',
    "  // globalSchemas: [{ preset: 'webSite', name: '...', url: '...' }],",
    '};',
    '',
  ];

  return {
    source: lines.join('\n'),
    pageCount: pages.length,
    insideDir: contains(dir, cwd),
  };
}

/** 404.html anywhere, or a status, error or not-found page at the root. */
function isErrorPage({ file }: StaticPage): boolean {
  return (
    /(?:^|\/)404\.html$/i.test(file) ||
    /^(?:[45]\d\d|50x|error|_?not-found)(?:\/index)?\.html$/i.test(file)
  );
}

/** The URL a plain static host serves the file from, encoded as core encodes mirrors. */
function pageUrl({ file }: StaticPage): string {
  const url = new URL('https://site.invalid');
  url.pathname = file.replace(/(^|\/)index\.html$/, '$1').replace(/%/g, '%25');
  return url.pathname;
}

function contains(dir: string, target: string): boolean {
  const path = relative(realpathSync(dir), realpathSync(target));
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}
