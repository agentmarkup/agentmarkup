import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  A2A_AGENT_CARD_FILE_NAME,
  buildAbsoluteMarkdownUrl,
  collectSchemasForPage,
  countInlinedLlmsFullEntries,
  filterJsonLdByExistingTypes,
  findMirrorOwners,
  generateAgentCard,
  generateLlmsFullTxt,
  generateLlmsTxt,
  generateLlmsTxtDiscoveryLink,
  generateMarkdownAlternateLink,
  generatePageMarkdown,
  isMarkdownPageExcluded,
  isPageTooLong,
  resolveMarkdownCanonicalUrl,
  generateJsonLdTags,
  hasExistingJsonLdScripts,
  hasLlmsTxtDiscoveryLink,
  hasMarkdownAlternateLink,
  injectHeadContent,
  injectJsonLdTags,
  isHtmlDocument,
  markdownHrefForPagePath,
  mirrorOwnerWarning,
  mirrorPathIssue,
  mirrorPathWarning,
  missingMirrorWarning,
  normalizePagePath,
  patchHeadersFile,
  patchMarkdownCanonicalHeaders,
  patchRobotsTxt,
  presetToJsonLd,
  printReport,
  resolveLlmsTxtSections,
  validateAgentCardConfig,
  validateAgentCardJson,
  validateExistingJsonLd,
  validateHtmlContent,
  validateLlmsTxt,
  validateLlmsTxtMarkdownCoverage,
  validateMarkdownAlternateLink,
  validateMarkdownContent,
  validateRobotsTxt,
  validateSchema,
} from '@agentmarkup/core';
import type {
  AgentMarkupConfig,
  MarkdownCanonicalHeaderEntry,
  ValidationResult,
} from '@agentmarkup/core';
import type {
  NextConfigLike,
  NextAdapterOutputsLike,
  ProcessNextBuildOptions,
  ProcessNextBuildResult,
} from './types.js';

interface HtmlFileEntry {
  filePath: string;
  /** Output file or pathname as Next gave it, before `?` and `#` are cut from the page path. */
  file: string;
  pagePath: string;
  publicPagePath: string;
}

export async function processNextBuildOutput(
  config: AgentMarkupConfig,
  options: ProcessNextBuildOptions
): Promise<ProcessNextBuildResult> {
  const validationResults: ValidationResult[] = [];
  const projectDir = resolve(options.projectDir);
  const publicDir = join(projectDir, 'public');
  const nextConfig = options.nextConfig ?? {};
  const htmlFilesFromOutputs = collectProcessableHtmlFilesFromOutputs(
    options.outputs,
    projectDir,
    nextConfig
  );
  const target = await resolveBuildTarget(
    projectDir,
    nextConfig,
    options.distDir,
    htmlFilesFromOutputs
  );
  const htmlFiles = await keepHtmlDocuments(
    htmlFilesFromOutputs.length > 0
      ? htmlFilesFromOutputs
      : await collectProcessableHtmlFiles(target.htmlRoots, nextConfig)
  );
  const resolvedLlmsSections = resolveLlmsTxtSections(config);
  const markdownByUrl: Record<string, string> = {};
  const availableMarkdownUrls = new Set<string>();
  const basePath = normalizeBasePath(nextConfig.basePath);
  const advertiseLlmsTxt =
    Boolean(config.llmsTxt) ||
    (await readFirstExisting([
      join(publicDir, 'llms.txt'),
      target.outputRoot ? join(target.outputRoot, 'llms.txt') : '',
    ])) !== null;

  let agentCardStatus: 'generated' | 'preserved' | 'none' = 'none';
  let llmsTxtEntries = 0;
  let llmsTxtSections = 0;
  let llmsTxtStatus: 'generated' | 'preserved' | 'none' = 'none';
  let llmsFullTxtEntries = 0;
  let llmsFullTxtStatus: 'generated' | 'preserved' | 'none' = 'none';
  let jsonLdPages = 0;
  let markdownPages = 0;
  let markdownPagesStatus: 'generated' | 'preserved' | 'none' = 'none';
  let markdownCanonicalHeadersCount = 0;
  let markdownCanonicalHeadersStatus: 'generated' | 'preserved' | 'none' = 'none';
  let crawlersConfigured = 0;
  let robotsTxtStatus: 'patched' | 'preserved' | 'none' = 'none';
  let contentSignalHeadersStatus: 'generated' | 'preserved' | 'none' = 'none';

  const mirrorPages = new Set<HtmlFileEntry>();
  const pagesWithoutHeaderRule = new Set<HtmlFileEntry>();
  if (isFeatureEnabled(config.markdownPages)) {
    const owners = findMirrorOwners(
      config.site,
      htmlFiles.filter((htmlFile) => mirrorPathIssue(htmlFile.file, '') !== 'unaddressable')
    );
    for (const htmlFile of htmlFiles) {
      if (isMarkdownPageExcluded(htmlFile.pagePath, config.markdownPages?.exclude)) continue;
      const owner = owners.get(htmlFile);
      if (owner) {
        validationResults.push(mirrorOwnerWarning(htmlFile.file, owner.file));
        continue;
      }
      const markdownPath = markdownHrefForPagePath(escapePercent(htmlFile.pagePath), basePath);
      const issue = mirrorPathIssue(htmlFile.file, markdownPath);
      if (issue) {
        validationResults.push(mirrorPathWarning(issue, htmlFile.file, markdownPath));
        pagesWithoutHeaderRule.add(htmlFile);
      }
      if (issue !== 'unaddressable') mirrorPages.add(htmlFile);
    }
  }

  /** Where the mirror of a page is written, then where the project may keep one of its own. */
  const mirrorFiles = ({ pagePath }: HtmlFileEntry): [string, string] => {
    const file = markdownHrefForPagePath(pagePath).slice(1);
    const outputRoot = target.mode === 'export' ? target.outputRoot : publicDir;
    return [
      resolveContainedPath(outputRoot, file, 'generated markdown file'),
      resolveContainedPath(publicDir, file, 'generated markdown file'),
    ];
  };

  for (const htmlFile of htmlFiles) {
    const html = await readFile(htmlFile.filePath, 'utf8');
    let nextHtml = html;
    if (
      mirrorPages.has(htmlFile) &&
      isPageTooLong(html) &&
      (config.markdownPages?.replaceExisting || !(await readFirstExisting(mirrorFiles(htmlFile))))
    ) {
      mirrorPages.delete(htmlFile);
      validationResults.push(missingMirrorWarning(htmlFile.pagePath));
    }
    const schemas = collectSchemasForPage(config, htmlFile.pagePath);

    if (!config.validation?.disabled) {
      validationResults.push(...validateHtmlContent(nextHtml, htmlFile.pagePath));
      validationResults.push(...validateExistingJsonLd(nextHtml, htmlFile.pagePath));
    }

    if (advertiseLlmsTxt && !hasLlmsTxtDiscoveryLink(nextHtml, basePath)) {
      nextHtml = injectHeadContent(nextHtml, generateLlmsTxtDiscoveryLink(basePath));
    }

    const publicMarkdownPath = markdownHrefForPagePath(escapePercent(htmlFile.pagePath), basePath);
    if (
      mirrorPages.has(htmlFile) &&
      !hasMarkdownAlternateLink(nextHtml, publicMarkdownPath)
    ) {
      nextHtml = injectHeadContent(
        nextHtml,
        generateMarkdownAlternateLink(escapePercent(htmlFile.pagePath), basePath)
      );
    }

    if (mirrorPages.has(htmlFile) && !config.validation?.disabled) {
      validationResults.push(
        ...validateMarkdownAlternateLink(nextHtml, escapePercent(htmlFile.pagePath), basePath).map(
          (result) => ({ ...result, path: htmlFile.pagePath })
        )
      );
    }

    if (schemas.length === 0) {
      if (
        config.validation?.warnOnMissingSchema &&
        !config.validation.disabled &&
        !hasExistingJsonLdScripts(nextHtml)
      ) {
        validationResults.push({
          severity: 'warning',
          message: 'No structured data configured for this page',
          path: htmlFile.pagePath,
        });
      }

      if (nextHtml !== html) {
        await writeFile(htmlFile.filePath, nextHtml, 'utf8');
      }
      continue;
    }

    const jsonLdObjects = schemas.map(presetToJsonLd);
    const injectables = config.jsonLd?.replaceExistingTypes
      ? jsonLdObjects
      : filterJsonLdByExistingTypes(jsonLdObjects, nextHtml);

    if (!config.validation?.disabled) {
      for (const schema of schemas) {
        validationResults.push(...validateSchema(schema, htmlFile.pagePath));
      }
    }

    if (injectables.length === 0) {
      if (nextHtml !== html) {
        await writeFile(htmlFile.filePath, nextHtml, 'utf8');
      }
      continue;
    }

    nextHtml = injectJsonLdTags(nextHtml, generateJsonLdTags(injectables));
    await writeFile(htmlFile.filePath, nextHtml, 'utf8');
    jsonLdPages += 1;
  }

  const markdownCanonicalEntries: MarkdownCanonicalHeaderEntry[] = [];
  if (isFeatureEnabled(config.markdownPages)) {
    let preservedMarkdownPages = 0;

    for (const htmlFile of mirrorPages) {
      const html = await readFile(htmlFile.filePath, 'utf8');
      const markdown = generatePageMarkdown({
        html,
        pagePath: htmlFile.pagePath,
        siteUrl: config.site,
      });
      const canonicalUrl =
        resolveMarkdownCanonicalUrl({
          html,
          pagePath: htmlFile.pagePath,
          siteUrl: config.site,
        }) ?? buildCanonicalUrl(config.site, htmlFile.pagePath);

      const [outputMarkdownPath, publicMarkdownPath] = mirrorFiles(htmlFile);
      const existingMarkdown = await readFirstExisting([outputMarkdownPath, publicMarkdownPath]);
      const markdownAbsoluteUrl = buildAbsoluteMarkdownUrl(config.site, htmlFile.pagePath);

      if (existingMarkdown && !config.markdownPages?.replaceExisting) {
        preservedMarkdownPages += 1;
        if (config.llmsFullTxt?.enabled) markdownByUrl[markdownAbsoluteUrl] = existingMarkdown;
        availableMarkdownUrls.add(markdownAbsoluteUrl);
        if (!pagesWithoutHeaderRule.has(htmlFile)) {
          markdownCanonicalEntries.push({
            markdownPath: markdownHrefForPagePath(escapePercent(htmlFile.pagePath), basePath),
            canonicalUrl,
          });
        }

        if (!config.validation?.disabled) {
          validationResults.push(
            ...validateMarkdownContent(existingMarkdown, htmlFile.pagePath)
          );
        }

        if (!(await fileExists(outputMarkdownPath))) {
          await writeTextFile(outputMarkdownPath, existingMarkdown);
        }
        continue;
      }

      if (!markdown) {
        continue;
      }

      await writeTextFile(outputMarkdownPath, markdown);
      if (config.llmsFullTxt?.enabled) markdownByUrl[markdownAbsoluteUrl] = markdown;
      availableMarkdownUrls.add(markdownAbsoluteUrl);
      if (!pagesWithoutHeaderRule.has(htmlFile)) {
        markdownCanonicalEntries.push({
          markdownPath: markdownHrefForPagePath(escapePercent(htmlFile.pagePath), basePath),
          canonicalUrl,
        });
      }

      if (!config.validation?.disabled) {
        validationResults.push(...validateMarkdownContent(markdown, htmlFile.pagePath));
      }

      markdownPages += 1;
    }

    markdownPagesStatus =
      markdownPages > 0
        ? 'generated'
        : preservedMarkdownPages > 0
          ? 'preserved'
          : 'none';

    if (!config.validation?.disabled && resolvedLlmsSections.length > 0) {
      validationResults.push(
        ...validateLlmsTxtMarkdownCoverage(resolvedLlmsSections, availableMarkdownUrls)
      );
    }
  }

  if (config.agentCard && config.agentCard.enabled !== false) {
    const outputAgentCardPath =
      target.mode === 'export'
        ? resolveContainedPath(
            target.outputRoot,
            A2A_AGENT_CARD_FILE_NAME,
            'generated Agent Card file'
          )
        : resolveContainedPath(
            publicDir,
            A2A_AGENT_CARD_FILE_NAME,
            'generated Agent Card file'
          );
    const existingAgentCard = await readFirstExisting([
      outputAgentCardPath,
      resolveContainedPath(publicDir, A2A_AGENT_CARD_FILE_NAME, 'generated Agent Card file'),
    ]);

    if (existingAgentCard && !config.agentCard?.replaceExisting) {
      agentCardStatus = 'preserved';
      if (!(await fileExists(outputAgentCardPath))) {
        await writeTextFile(outputAgentCardPath, existingAgentCard);
      }
      if (!config.validation?.disabled) {
        validationResults.push(...validateAgentCardJson(existingAgentCard));
      }
    } else {
      const agentCardConfigIssues = validateAgentCardConfig(
        config,
        `/${A2A_AGENT_CARD_FILE_NAME}`
      );

      if (!config.validation?.disabled) {
        validationResults.push(...agentCardConfigIssues);
      }

      if (!agentCardConfigIssues.some((result) => result.severity === 'error')) {
        const agentCardContent = generateAgentCard(config);
        if (!agentCardContent) {
          throw new Error('Agent Card generation returned no output for a valid config');
        }

        agentCardStatus = 'generated';
        await writeTextFile(outputAgentCardPath, agentCardContent);
        if (!config.validation?.disabled) {
          validationResults.push(...validateAgentCardJson(agentCardContent));
        }
      }
    }
  }

  if (config.llmsTxt || (await fileExists(join(publicDir, 'llms.txt')))) {
    const llmsTxtContent = generateLlmsTxt(config);
    const outputLlmsPath =
      target.mode === 'export'
        ? resolveContainedPath(target.outputRoot, 'llms.txt', 'generated llms.txt file')
        : resolveContainedPath(publicDir, 'llms.txt', 'generated llms.txt file');
    const existingLlms = await readFirstExisting([
      outputLlmsPath,
      resolveContainedPath(publicDir, 'llms.txt', 'generated llms.txt file'),
    ]);

    llmsTxtEntries = resolvedLlmsSections.reduce(
      (sum, section) => sum + section.entries.length,
      0
    );
    llmsTxtSections = resolvedLlmsSections.length;

    if (existingLlms && !config.llmsTxt?.replaceExisting) {
      llmsTxtStatus = 'preserved';
      if (!(await fileExists(outputLlmsPath))) {
        await writeTextFile(outputLlmsPath, existingLlms);
      }
      if (!config.validation?.disabled) {
        validationResults.push(...validateLlmsTxt(existingLlms));
      }
    } else if (llmsTxtContent) {
      await writeTextFile(outputLlmsPath, llmsTxtContent);
      llmsTxtStatus = llmsTxtEntries > 0 ? 'generated' : 'none';
      if (!config.validation?.disabled) {
        validationResults.push(...validateLlmsTxt(llmsTxtContent));
      }
    }
  }

  if (config.llmsFullTxt?.enabled) {
    const llmsFullTxtContent = generateLlmsFullTxt(config, {
      contentByUrl: markdownByUrl,
    });
    const outputLlmsFullPath =
      target.mode === 'export'
        ? resolveContainedPath(
            target.outputRoot,
            'llms-full.txt',
            'generated llms-full.txt file'
          )
        : resolveContainedPath(
            publicDir,
            'llms-full.txt',
            'generated llms-full.txt file'
          );
    const existingLlmsFull = await readFirstExisting([
      outputLlmsFullPath,
      resolveContainedPath(publicDir, 'llms-full.txt', 'generated llms-full.txt file'),
    ]);

    llmsFullTxtEntries = countInlinedLlmsFullEntries(
      resolvedLlmsSections,
      markdownByUrl
    );

    if (existingLlmsFull && !config.llmsFullTxt.replaceExisting) {
      llmsFullTxtStatus = 'preserved';
      if (!(await fileExists(outputLlmsFullPath))) {
        await writeTextFile(outputLlmsFullPath, existingLlmsFull);
      }
    } else if (llmsFullTxtContent) {
      await writeTextFile(outputLlmsFullPath, llmsFullTxtContent);
      llmsFullTxtStatus = 'generated';
    }
  }

  if (config.aiCrawlers) {
    crawlersConfigured = Object.keys(config.aiCrawlers).length;
    const outputRobotsPath =
      target.mode === 'export'
        ? resolveContainedPath(target.outputRoot, 'robots.txt', 'generated robots.txt file')
        : resolveContainedPath(publicDir, 'robots.txt', 'generated robots.txt file');
    const existingRobots = await readFirstExisting([
      outputRobotsPath,
      resolveContainedPath(publicDir, 'robots.txt', 'generated robots.txt file'),
    ]);
    const patchedRobots = patchRobotsTxt(
      existingRobots,
      config.aiCrawlers,
      config.contentSignalHeaders
    );
    const preserved =
      existingRobots !== null &&
      patchedRobots === ensureTrailingNewline(existingRobots);

    robotsTxtStatus = preserved ? 'preserved' : 'patched';
    await writeTextFile(outputRobotsPath, patchedRobots);

    if (!config.validation?.disabled) {
      validationResults.push(...validateRobotsTxt(patchedRobots, config.aiCrawlers));
    }
  }

  const outputHeadersPath =
    target.mode === 'export'
      ? resolveContainedPath(target.outputRoot, '_headers', 'generated _headers file')
      : resolveContainedPath(publicDir, '_headers', 'generated _headers file');
  const existingHeaders = await readFirstExisting(
    target.mode === 'export'
      ? [
          outputHeadersPath,
          resolveContainedPath(publicDir, '_headers', 'generated _headers file'),
        ]
      : [outputHeadersPath]
  );

  if (isFeatureEnabled(config.contentSignalHeaders) || markdownCanonicalEntries.length > 0) {
    let patchedHeaders: string;

    if (isFeatureEnabled(config.contentSignalHeaders)) {
      patchedHeaders = patchHeadersFile(existingHeaders, config.contentSignalHeaders, {
        contentSignalBasePath: basePath,
        markdownCanonicalEntries,
      });
    } else {
      patchedHeaders = patchMarkdownCanonicalHeaders(
        existingHeaders,
        markdownCanonicalEntries
      );
    }

    const preserved =
      existingHeaders !== null &&
      patchedHeaders === ensureTrailingNewline(existingHeaders);

    if (isFeatureEnabled(config.contentSignalHeaders)) {
      contentSignalHeadersStatus = preserved ? 'preserved' : 'generated';
    }

    if (markdownCanonicalEntries.length > 0) {
      markdownCanonicalHeadersCount = markdownCanonicalEntries.length;
      markdownCanonicalHeadersStatus = preserved ? 'preserved' : 'generated';
    }

    if (!preserved || !(await fileExists(outputHeadersPath))) {
      await writeTextFile(outputHeadersPath, patchedHeaders);
    }
  }

  const result: ProcessNextBuildResult = {
    mode: target.mode,
    agentCardStatus,
    llmsTxtEntries,
    llmsTxtSections,
    llmsTxtStatus,
    llmsFullTxtEntries,
    llmsFullTxtStatus,
    jsonLdPages,
    markdownPages,
    markdownPagesStatus,
    markdownCanonicalHeadersCount,
    markdownCanonicalHeadersStatus,
    crawlersConfigured,
    robotsTxtStatus,
    contentSignalHeadersStatus,
  };

  printReport({
    label: '@agentmarkup/next',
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
    validationResults,
  });

  return result;
}

async function resolveBuildTarget(
  projectDir: string,
  nextConfig: NextConfigLike,
  distDir: string | undefined,
  htmlFilesFromOutputs: HtmlFileEntry[]
): Promise<{
  mode: 'export' | 'server';
  outputRoot: string;
  htmlRoots: string[];
}> {
  if (nextConfig.output === 'export') {
    const configuredOutDir = resolveContainedPath(
      projectDir,
      'out',
      'Next export output root'
    );
    const inferredOutputRoot = commonDirectory(
      htmlFilesFromOutputs.map((entry) => entry.filePath)
    );
    const candidates = uniquePaths([inferredOutputRoot ?? '', configuredOutDir]);
    const outputRoot =
      (await findFirstExistingDirectory(candidates)) ?? configuredOutDir;
    return {
      mode: 'export',
      outputRoot: resolveContainedPath(projectDir, outputRoot, 'Next output root'),
      htmlRoots: [outputRoot],
    };
  }

  const distRoot = distDir
    ? resolveContainedPath(projectDir, distDir, 'Next distDir')
    : resolveContainedPath(projectDir, nextConfig.distDir ?? '.next', 'Next distDir');
  return {
    mode: 'server',
    outputRoot: resolveContainedPath(projectDir, 'public', 'Next public output root'),
    htmlRoots: [
      resolveContainedPath(distRoot, join('server', 'app'), 'Next app html root'),
      resolveContainedPath(distRoot, join('server', 'pages'), 'Next pages html root'),
    ],
  };
}

async function collectProcessableHtmlFiles(
  roots: string[],
  nextConfig: NextConfigLike
): Promise<HtmlFileEntry[]> {
  const entries: HtmlFileEntry[] = [];
  const seen = new Set<string>();
  const basePath = normalizeBasePath(nextConfig.basePath);

  for (const root of roots) {
    if (!existsSync(root)) {
      continue;
    }

    const files = await findHtmlFiles(root);
    for (const filePath of files) {
      const relativePath = relative(root, filePath).split(sep).join('/');
      if (shouldSkipHtmlFile(relativePath)) {
        continue;
      }

      const route = pagePathsFromOutputFile(relativePath, basePath);
      const key = route && pageKey(relativePath, route.publicPagePath);
      if (!route || !key || seen.has(key)) {
        continue;
      }

      seen.add(key);
      entries.push({
        filePath,
        file: relativePath,
        pagePath: route.pagePath,
        publicPagePath: route.publicPagePath,
      });
    }
  }

  return entries.sort((left, right) =>
    left.publicPagePath.localeCompare(right.publicPagePath)
  );
}

/**
 * A `.html` file without markup, such as the file a search engine asks for to verify a
 * site, is not a page. Left out here, it stays exactly as it is.
 */
async function keepHtmlDocuments(entries: HtmlFileEntry[]): Promise<HtmlFileEntry[]> {
  const pages: HtmlFileEntry[] = [];
  for (const entry of entries) {
    if (isHtmlDocument(await readFile(entry.filePath, 'utf8'))) pages.push(entry);
  }
  return pages;
}

/** `bob#x.html` is cut to the page path of `bob.html` and must not take its place. */
function pageKey(source: string, publicPagePath: string): string {
  return mirrorPathIssue(source, '') === 'unaddressable' ? `file:${source}` : publicPagePath;
}

async function findHtmlFiles(rootDir: string): Promise<string[]> {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const htmlFiles: string[] = [];

  for (const entry of entries) {
    const entryPath = join(rootDir, entry.name);

    if (entry.isDirectory()) {
      htmlFiles.push(...(await findHtmlFiles(entryPath)));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith('.html')) {
      htmlFiles.push(entryPath);
    }
  }

  return htmlFiles.sort();
}

function shouldSkipHtmlFile(relativePath: string): boolean {
  const segments = relativePath.split('/');
  const fileName = segments[segments.length - 1]?.toLowerCase() ?? '';

  if (segments.some((segment) => segment.startsWith('_'))) {
    return true;
  }

  if (
    fileName === '404.html' ||
    fileName === '500.html' ||
    fileName === 'error.html' ||
    fileName === 'not-found.html' ||
    fileName === '_not-found.html'
  ) {
    return true;
  }

  return false;
}

function pagePathsFromOutputFile(
  relativePath: string,
  basePath: string
): { pagePath: string; publicPagePath: string } | null {
  const normalized = sanitizeOutputRelativePath(relativePath)
    .replace(/\/page\.html$/i, '/index.html')
    .replace(/(^|\/)route\.html$/i, '$1');

  if (!normalized) {
    return null;
  }

  const candidatePath =
    normalized === 'index.html' ? '/' : `/${normalized}`;
  const candidatePagePath = normalizePagePath(candidatePath);
  const pagePath = stripBasePath(candidatePagePath, basePath);

  if (!pagePath.startsWith('/')) {
    return null;
  }

  return {
    pagePath,
    publicPagePath: buildPublicPagePath(pagePath, basePath),
  };
}

/** A `%` in a file name is a character of the name, so its URL has `%25`. For disk paths only, never for a URL. */
function escapePercent(path: string): string {
  return path.replaceAll('%', '%25');
}

function buildCanonicalUrl(siteUrl: string, pagePath: string): string {
  const base = siteUrl.replace(/\/$/, '');
  return pagePath === '/' ? `${base}/` : `${base}${pagePath}`;
}

async function writeTextFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, ensureTrailingNewline(content), 'utf8');
}

async function readFirstExisting(filePaths: string[]): Promise<string | null> {
  for (const filePath of filePaths) {
    if (!filePath) {
      continue;
    }

    if (existsSync(filePath)) {
      return readFile(filePath, 'utf8');
    }
  }

  return null;
}

async function findFirstExistingDirectory(
  directories: string[]
): Promise<string | null> {
  for (const directory of directories) {
    if (directory && existsSync(directory)) {
      return directory;
    }
  }

  return null;
}

async function fileExists(filePath: string): Promise<boolean> {
  return existsSync(filePath);
}

function uniquePaths(paths: string[]): string[] {
  return Array.from(new Set(paths.filter(Boolean)));
}

function isFeatureEnabled(
  config: { enabled?: boolean } | undefined
): boolean {
  return Boolean(config && config.enabled !== false);
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value : `${value}\n`;
}

function collectProcessableHtmlFilesFromOutputs(
  outputs: NextAdapterOutputsLike | undefined,
  projectDir: string,
  nextConfig: NextConfigLike
): HtmlFileEntry[] {
  if (!outputs) {
    return [];
  }

  const entries: HtmlFileEntry[] = [];
  const seen = new Set<string>();
  const basePath = normalizeBasePath(nextConfig.basePath);

  const addEntry = (filePath: string | undefined, pathname: string | undefined) => {
    if (!filePath || !pathname || !filePath.toLowerCase().endsWith('.html')) {
      return;
    }

    const publicPagePath = normalizeOutputPathname(pathname);
    if (hasUnsafePathSegments(publicPagePath)) {
      throw new Error(
        `[agentmarkup/next] Refusing to process Next output pathname "${pathname}" because it contains "." or ".." path segments.`
      );
    }

    const pagePath = stripBasePath(publicPagePath, basePath);
    if (!pagePath.startsWith('/') || shouldSkipPagePath(pagePath)) {
      return;
    }

    const key = pageKey(pathname, publicPagePath);
    if (seen.has(key)) {
      return;
    }

    seen.add(key);
    entries.push({
      filePath: resolveOutputFilePath(projectDir, filePath),
      file: pathname,
      pagePath,
      publicPagePath,
    });
  };

  for (const output of outputs.pages ?? []) {
    addEntry(output.filePath, output.pathname);
  }

  for (const output of outputs.appPages ?? []) {
    addEntry(output.filePath, output.pathname);
  }

  for (const output of outputs.staticFiles ?? []) {
    addEntry(output.filePath, output.pathname);
  }

  for (const prerender of outputs.prerenders ?? []) {
    addEntry(prerender.fallback?.filePath, prerender.pathname);
  }

  return entries.sort((left, right) =>
    left.publicPagePath.localeCompare(right.publicPagePath)
  );
}

function resolveOutputFilePath(projectDir: string, filePath: string): string {
  return resolveContainedPath(projectDir, filePath, 'Next output file');
}

function buildPublicPagePath(pagePath: string, basePath: string): string {
  if (!basePath) {
    return pagePath;
  }

  if (pagePath === '/') {
    return basePath;
  }

  return `${basePath}${pagePath}`;
}

function stripBasePath(pathname: string, basePath: string): string {
  if (!basePath) {
    return pathname;
  }

  if (pathname === basePath) {
    return '/';
  }

  if (pathname.startsWith(`${basePath}/`)) {
    return pathname.slice(basePath.length) || '/';
  }

  return pathname;
}

function normalizeBasePath(basePath: string | undefined): string {
  if (!basePath || basePath === '/') {
    return '';
  }

  const withLeadingSlash = basePath.startsWith('/') ? basePath : `/${basePath}`;
  return withLeadingSlash.replace(/\/$/, '');
}

function normalizeOutputPathname(pathname: string): string {
  const cleanPath = pathname
    .split(/[?#]/, 1)[0]
    .replace(/\.rsc$/i, '')
    .replace(/\.html$/i, '');
  const withoutIndex = cleanPath.replace(/\/index$/i, '/');

  return normalizePagePath(withoutIndex || '/');
}

function shouldSkipPagePath(pagePath: string): boolean {
  return (
    pagePath === '/404' ||
    pagePath === '/500' ||
    pagePath === '/error' ||
    pagePath === '/not-found' ||
    pagePath === '/_not-found' ||
    pagePath.split('/').some((segment) => segment.startsWith('_'))
  );
}

function sanitizeOutputRelativePath(relativePath: string): string {
  return relativePath
    .split('/')
    .filter((segment) => {
      if (!segment) {
        return false;
      }

      if (segment.startsWith('@')) {
        return false;
      }

      return !(segment.startsWith('(') && segment.endsWith(')'));
    })
    .join('/');
}

function hasUnsafePathSegments(pathname: string): boolean {
  return pathname
    .split('/')
    .some((segment) => segment === '.' || segment === '..');
}

function resolveContainedPath(
  rootDir: string,
  candidatePath: string,
  label: string
): string {
  const resolvedRoot = resolve(rootDir);
  const resolvedPath = resolve(resolvedRoot, candidatePath);
  const relativePath = relative(resolvedRoot, resolvedPath).replace(/\\/g, '/');

  if (
    relativePath === '' ||
    (!relativePath.startsWith('../') &&
      relativePath !== '..' &&
      !isAbsolute(relativePath))
  ) {
    return resolvedPath;
  }

  throw new Error(
    `[agentmarkup/next] Refusing to access ${label} outside ${resolvedRoot}: ${resolvedPath}`
  );
}

function commonDirectory(filePaths: string[]): string | null {
  if (filePaths.length === 0) {
    return null;
  }

  let current = dirname(filePaths[0]);
  while (current !== dirname(current)) {
    const matchesAll = filePaths.every(
      (filePath) =>
        filePath === current ||
        filePath.startsWith(`${current}/`) ||
        filePath.startsWith(`${current}\\`)
    );

    if (matchesAll) {
      return current;
    }

    current = dirname(current);
  }

  return dirname(filePaths[0]);
}
