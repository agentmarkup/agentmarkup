import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { hasMatchingContentSignalHeaders } from './generators/headers.js';
import { unmatchedCrawlerRules } from './generators/robots-txt.js';
import {
  collapseWhitespace,
  elementInnerHtml,
  extractHead,
  findMetaContent,
  headingSequence,
  textOfFragment,
  tokenizeTags,
} from './score/html-lite.js';
import { validateLlmsTxtLocalLinks } from './validation/llms-txt.js';
import { validateRobotsTxtSyntax } from './validation/robots.js';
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
  getSiteBasePath,
  hasLlmsTxtDiscoveryLink,
  hasMarkdownAlternateLink,
  injectHeadContent,
  injectJsonLdTags,
  isHtmlDocument,
  markdownFileNameFromHtmlFile,
  matchesPage,
  mirrorOwnerWarning,
  mirrorPathIssue,
  mirrorPathWarning,
  missingMirrorWarning,
  normalizePagePath,
  patchHeadersFile,
  patchMarkdownCanonicalHeaders,
  patchRobotsTxt,
  presetToJsonLd,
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
} from './index.js';
import type {
  AgentMarkupConfig,
  MarkdownCanonicalHeaderEntry,
  ValidationResult,
} from './index.js';

/**
 * Execution modes for {@link processStaticOutput}.
 *
 * - `generate` injects and writes artifacts and mutated HTML.
 * - `dry-run` runs the full pass in memory but writes nothing.
 * - `check` validates the files exactly as they are on disk, with no injection
 *   step, so findings reflect the real served output rather than a would-be result.
 */
export type ProcessMode = 'generate' | 'dry-run' | 'check';

export interface ProcessStaticOutputOptions {
  /** Directory of emitted HTML to process. Acts as both the HTML root and the asset output root. */
  outDir: string;
  /** Optional read-only fallback for public assets during generation. Ignored in check mode. */
  publicDir?: string;
  mode: ProcessMode;
}

export interface ProcessStaticOutputResult {
  mode: ProcessMode;
  outDir: string;
  htmlFilesProcessed: number;
  agentCardStatus: 'generated' | 'preserved' | 'none';
  llmsTxtEntries: number;
  llmsTxtSections: number;
  llmsTxtStatus: 'generated' | 'preserved' | 'none';
  llmsFullTxtEntries: number;
  llmsFullTxtStatus: 'generated' | 'preserved' | 'none';
  jsonLdPages: number;
  markdownPages: number;
  markdownPagesStatus: 'generated' | 'preserved' | 'none';
  markdownCanonicalHeadersCount: number;
  markdownCanonicalHeadersStatus: 'generated' | 'preserved' | 'none';
  crawlersConfigured: number;
  robotsTxtStatus: 'patched' | 'preserved' | 'none';
  contentSignalHeadersStatus: 'generated' | 'preserved' | 'none';
  validationResults: ValidationResult[];
  errorCount: number;
  warningCount: number;
}

/**
 * Run the agentmarkup machine-readability pass over a flat directory of emitted HTML.
 *
 * For a static output directory the HTML root and the asset output root are the same
 * directory, so coexistence (existing `llms.txt`, `robots.txt`, page JSON-LD, etc.) is
 * evaluated against files in `outDir` first. During generation, `publicDir` can supply
 * assets the framework has not copied yet. The caller owns reporting.
 */
export async function processStaticOutput(
  config: AgentMarkupConfig,
  options: ProcessStaticOutputOptions
): Promise<ProcessStaticOutputResult> {
  const outDir = options.outDir;
  const htmlFiles = await findPageFiles(outDir);

  const base =
    options.mode === 'check'
      ? await runCheck(config, outDir, htmlFiles)
      : await runGenerate(config, options, htmlFiles);

  return {
    mode: options.mode,
    outDir,
    htmlFilesProcessed: htmlFiles.length,
    ...base,
    ...countFindings(base.validationResults),
  };
}

function countFindings(results: ValidationResult[]) {
  const errorCount = results.filter((result) => result.severity === 'error').length;
  return { errorCount, warningCount: results.length - errorCount };
}

/**
 * Validate the machine-readable files already in a directory when there is no
 * agentmarkup config. Nothing is expected to exist, so an absent file is never a
 * finding (`llmsTxtStatus` is `none`). The site origin is unknown, so absolute URLs
 * are not resolved. Read-only.
 */
export async function checkStaticOutputWithoutConfig(
  outDir: string
): Promise<ProcessStaticOutputResult> {
  const htmlFiles = await findPageFiles(outDir);
  const validationResults: ValidationResult[] = [];
  let jsonLdPages = 0;
  let markdownPages = 0;
  // docs.html and docs/index.html share docs.md, which is one mirror with one set of findings.
  const mirrorsRead = new Set<string>();

  for (const htmlFile of htmlFiles) {
    const relativeHtmlPath = relative(outDir, htmlFile).split(sep).join('/');
    const pagePath = normalizePagePath(`/${relativeHtmlPath}`);
    const html = await readFile(htmlFile, 'utf8');

    validationResults.push(...validateExistingJsonLd(html, pagePath));
    if (hasExistingJsonLdScripts(html)) jsonLdPages += 1;
    if (isFrameworkFallback(relativeHtmlPath, html)) continue;
    validationResults.push(...validateHtmlContent(html, pagePath));

    if (mirrorPathIssue(relativeHtmlPath, '') === 'unaddressable') continue;

    // guide/index.html is mirrored by guide.md here, but by hand often by guide/index.md.
    const mirrors = new Set([
      markdownFileNameFromHtmlFile(relativeHtmlPath),
      relativeHtmlPath.replace(/\.html$/, '.md'),
    ]);
    for (const mirror of mirrors) {
      if (mirrorsRead.has(mirror)) continue;
      mirrorsRead.add(mirror);
      const markdown = await readTextFileIfExists(join(outDir, mirror));
      if (markdown === null) continue;
      markdownPages += 1;
      validationResults.push(...validateMarkdownContent(markdown, pagePath));
    }
  }

  const llmsTxt = await readTextFileIfExists(join(outDir, 'llms.txt'));
  if (llmsTxt !== null) {
    validationResults.push(
      ...validateLlmsTxt(llmsTxt),
      ...validateLlmsTxtLocalLinks(llmsTxt, (path) => servesFile(outDir, path))
    );
  }

  const robotsTxt = await readTextFileIfExists(join(outDir, 'robots.txt'));
  if (robotsTxt !== null) {
    validationResults.push(...validateRobotsTxtSyntax(robotsTxt));
  }

  return {
    mode: 'check',
    outDir,
    htmlFilesProcessed: htmlFiles.length,
    agentCardStatus: 'none',
    llmsTxtEntries: 0,
    llmsTxtSections: 0,
    llmsTxtStatus: llmsTxt === null ? 'none' : 'preserved',
    llmsFullTxtEntries: 0,
    llmsFullTxtStatus: 'none',
    jsonLdPages,
    markdownPages,
    markdownPagesStatus: markdownPages > 0 ? 'preserved' : 'none',
    markdownCanonicalHeadersCount: 0,
    markdownCanonicalHeadersStatus: 'none',
    crawlersConfigured: 0,
    robotsTxtStatus: robotsTxt === null ? 'none' : 'preserved',
    contentSignalHeadersStatus: 'none',
    validationResults,
    ...countFindings(validationResults),
  };
}

/** Static hosts answer `about` from about, about.html or about/index.html. */
function servesFile(outDir: string, path: string): boolean {
  const candidates = [
    path,
    `${path.replace(/\/$/, '')}.html`,
    `${path}/index.html`,
  ];
  return candidates.some((candidate) => {
    try {
      // Rooting before the join keeps an encoded `..%2F` inside the directory.
      return statSync(join(outDir, join('/', candidate))).isFile();
    } catch {
      return false;
    }
  });
}

export interface StaticPage {
  /** Slash-separated path relative to the directory, such as `docs/index.html`. */
  file: string;
  /** Normalized page path, such as `/docs`. */
  pagePath: string;
  /** `<title>`, else the first non-empty `<h1>`. */
  title: string | null;
  description: string | null;
  /** `og:site_name`. */
  siteName: string | null;
}

/** Pages the processor would handle, sorted by file, without framework fallback files. */
export async function listStaticPages(outDir: string): Promise<StaticPage[]> {
  const pages: StaticPage[] = [];

  for (const htmlFile of await findPageFiles(outDir)) {
    const file = relative(outDir, htmlFile).split(sep).join('/');
    const html = await readFile(htmlFile, 'utf8');
    if (isFrameworkFallback(file, html)) continue;

    const head = extractHead(html);
    const tokens = tokenizeTags(head);
    const titleIndex = tokens.findIndex((token) => token.name === 'title' && !token.closing);
    const title =
      titleIndex === -1 ? '' : textOfFragment(elementInnerHtml(head, tokens, titleIndex));
    const heading = headingSequence(html).find(({ level, text }) => level === 1 && text);

    pages.push({
      file,
      pagePath: normalizePagePath(`/${file}`),
      title: title || heading?.text || null,
      description: collapseWhitespace(findMetaContent(head, 'description', 'name') ?? '') || null,
      siteName: collapseWhitespace(findMetaContent(head, 'og:site_name', 'property') ?? '') || null,
    });
  }

  return pages;
}

type GenerateResult = Omit<
  ProcessStaticOutputResult,
  'mode' | 'outDir' | 'htmlFilesProcessed' | 'errorCount' | 'warningCount'
>;

async function runGenerate(
  config: AgentMarkupConfig,
  options: ProcessStaticOutputOptions,
  htmlFiles: string[]
): Promise<GenerateResult> {
  const { outDir, publicDir } = options;
  const write = options.mode === 'generate';
  const basePath = getSiteBasePath(config.site);
  const validationResults: ValidationResult[] = [];
  const resolvedLlmsSections = resolveLlmsTxtSections(config);
  const markdownByUrl: Record<string, string> = {};
  const availableMarkdownUrls = new Set<string>();
  const markdownEnabled = isFeatureEnabled(config.markdownPages);
  const markdownCanonicalEntries: MarkdownCanonicalHeaderEntry[] = [];
  let preservedMarkdownPages = 0;

  let agentCardStatus: GenerateResult['agentCardStatus'] = 'none';
  let llmsTxtEntries = 0;
  let llmsTxtSections = 0;
  let llmsTxtStatus: GenerateResult['llmsTxtStatus'] = 'none';
  let llmsFullTxtEntries = 0;
  let llmsFullTxtStatus: GenerateResult['llmsFullTxtStatus'] = 'none';
  let jsonLdPages = 0;
  let markdownPages = 0;
  let markdownPagesStatus: GenerateResult['markdownPagesStatus'] = 'none';
  let markdownCanonicalHeadersCount = 0;
  let markdownCanonicalHeadersStatus: GenerateResult['markdownCanonicalHeadersStatus'] =
    'none';
  let crawlersConfigured = 0;
  let robotsTxtStatus: GenerateResult['robotsTxtStatus'] = 'none';
  let contentSignalHeadersStatus: GenerateResult['contentSignalHeadersStatus'] =
    'none';

  async function readAsset(name: string): Promise<string | null> {
    const emitted = await readTextFileIfExists(join(outDir, name));
    if (emitted !== null || !publicDir) return emitted;
    return readTextFileIfExists(join(publicDir, name));
  }

  async function copyPreservedAsset(path: string, content: string): Promise<void> {
    if (write && publicDir && !existsSync(path)) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, 'utf8');
    }
  }

  const mirrorOwners = await findPageOwners(config, outDir, htmlFiles);
  const advertiseLlmsTxt =
    Boolean(config.llmsTxt) ||
    existsSync(join(outDir, 'llms.txt')) ||
    Boolean(publicDir && existsSync(join(publicDir, 'llms.txt')));

  for (const htmlFile of htmlFiles) {
    const relativeHtmlPath = relative(outDir, htmlFile).split(sep).join('/');
    const pagePath = normalizePagePath(`/${relativeHtmlPath}`);
    const html = await readFile(htmlFile, 'utf8');
    if (!config.validation?.disabled) {
      validationResults.push(...validateExistingJsonLd(html, pagePath));
    }
    if (isFrameworkFallback(relativeHtmlPath, html, config)) continue;

    let nextHtml = html;
    const schemas = collectSchemasForPage(config, pagePath);
    const markdownFileName = markdownFileNameFromHtmlFile(relativeHtmlPath);
    const markdownPath = `${basePath}/${escapePercent(markdownFileName)}`;
    const wantsMirror =
      markdownEnabled && !isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude);
    const pathIssue = wantsMirror ? mirrorPathIssue(relativeHtmlPath, markdownPath) : null;
    const owner = mirrorOwners.get(relativeHtmlPath);
    // Rendered before anything is added to the head, because only a page with a mirror links to one.
    const page = { html, pagePath, siteUrl: config.site };
    let existing: string | null = null;
    let markdown = '';

    if (wantsMirror && owner) {
      validationResults.push(mirrorOwnerWarning(relativeHtmlPath, owner));
    } else if (pathIssue === 'unaddressable') {
      validationResults.push(mirrorPathWarning(pathIssue, relativeHtmlPath, markdownPath));
    }
    if (wantsMirror && !owner && pathIssue !== 'unaddressable') {
      existing = config.markdownPages?.replaceExisting ? null : await readAsset(markdownFileName);
      markdown = existing || generatePageMarkdown(page);
      if (!markdown) {
        validationResults.push(missingMirrorWarning(pagePath));
      } else if (pathIssue) {
        // Only a mirror that exists has a rule to leave out.
        validationResults.push(mirrorPathWarning(pathIssue, relativeHtmlPath, markdownPath));
      }
    }

    if (!config.validation?.disabled) {
      validationResults.push(...validateHtmlContent(nextHtml, pagePath));
    }

    if (advertiseLlmsTxt && !hasLlmsTxtDiscoveryLink(nextHtml, basePath)) {
      nextHtml = injectHeadContent(nextHtml, generateLlmsTxtDiscoveryLink(basePath));
    }

    if (markdown) {
      if (!hasMarkdownAlternateLink(nextHtml)) {
        nextHtml = injectHeadContent(
          nextHtml,
          generateMarkdownAlternateLink(escapePercent(pagePath), basePath)
        );
      }
      if (!config.validation?.disabled) {
        validationResults.push(
          ...checkMarkdownAlternateLink(nextHtml, pagePath, basePath)
        );
      }
    }

    if (schemas.length > 0) {
      const jsonLdObjects = schemas.map(presetToJsonLd);
      const injectables = config.jsonLd?.replaceExistingTypes
        ? jsonLdObjects
        : filterJsonLdByExistingTypes(jsonLdObjects, nextHtml);
      if (!config.validation?.disabled) {
        for (const schema of schemas) {
          validationResults.push(...validateSchema(schema, pagePath));
        }
      }
      if (injectables.length > 0) {
        nextHtml = injectJsonLdTags(nextHtml, generateJsonLdTags(injectables));
        jsonLdPages += 1;
      }
    } else if (
      config.validation?.warnOnMissingSchema &&
      !config.validation.disabled &&
      !hasExistingJsonLdScripts(nextHtml)
    ) {
      validationResults.push({
        severity: 'warning',
        message: 'No structured data configured for this page',
        path: pagePath,
      });
    }

    if (write && nextHtml !== html) {
      await writeFile(htmlFile, nextHtml, 'utf8');
    }
    if (!markdown) continue;

    const outputMarkdownPath = join(outDir, markdownFileName);
    if (existing) {
      preservedMarkdownPages += 1;
      await copyPreservedAsset(outputMarkdownPath, existing);
    } else {
      markdownPages += 1;
      if (write) await writeTextFile(outputMarkdownPath, markdown);
    }

    const url = buildAbsoluteMarkdownUrl(config.site, pagePath);
    if (config.llmsFullTxt?.enabled) markdownByUrl[url] = markdown;
    availableMarkdownUrls.add(url);
    if (!pathIssue) {
      markdownCanonicalEntries.push({
        markdownPath,
        canonicalUrl:
          resolveMarkdownCanonicalUrl(page) ?? buildCanonicalUrl(config.site, pagePath),
      });
    }
    if (!config.validation?.disabled) {
      validationResults.push(...validateMarkdownContent(markdown, pagePath));
    }
  }

  if (markdownEnabled) {
    markdownPagesStatus =
      markdownPages > 0
        ? 'generated'
        : preservedMarkdownPages > 0
          ? 'preserved'
          : 'none';

    if (markdownCanonicalEntries.length > 0) {
      const outputHeadersPath = join(outDir, '_headers');
      const existingHeaders = await readAsset('_headers');
      const patchedHeaders = patchMarkdownCanonicalHeaders(
        existingHeaders,
        markdownCanonicalEntries
      );
      const preserved =
        existingHeaders !== null &&
        patchedHeaders === ensureTrailingNewline(existingHeaders);

      markdownCanonicalHeadersCount = markdownCanonicalEntries.length;
      markdownCanonicalHeadersStatus = preserved ? 'preserved' : 'generated';

      if (write && (!preserved || !existsSync(outputHeadersPath))) {
        await writeFile(outputHeadersPath, patchedHeaders, 'utf8');
      }
    }

    if (!config.validation?.disabled && resolvedLlmsSections.length > 0) {
      validationResults.push(
        ...validateLlmsTxtMarkdownCoverage(
          resolvedLlmsSections,
          availableMarkdownUrls
        )
      );
    }
  }

  if (config.agentCard && config.agentCard.enabled !== false) {
    const outputAgentCardPath = join(outDir, A2A_AGENT_CARD_FILE_NAME);
    const existingAgentCard = await readAsset(A2A_AGENT_CARD_FILE_NAME);

    if (existingAgentCard && !config.agentCard?.replaceExisting) {
      agentCardStatus = 'preserved';
      await copyPreservedAsset(outputAgentCardPath, existingAgentCard);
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
          throw new Error(
            'Agent Card generation returned no output for a valid config'
          );
        }

        agentCardStatus = 'generated';
        if (write) {
          await writeTextFile(outputAgentCardPath, agentCardContent);
        }
        if (!config.validation?.disabled) {
          validationResults.push(...validateAgentCardJson(agentCardContent));
        }
      }
    }
  }

  if (advertiseLlmsTxt) {
    const llmsTxtContent = generateLlmsTxt(config);
    const outputLlmsPath = join(outDir, 'llms.txt');
    const existingLlms = await readAsset('llms.txt');

    llmsTxtEntries = resolvedLlmsSections.reduce(
      (sum, section) => sum + section.entries.length,
      0
    );
    llmsTxtSections = resolvedLlmsSections.length;

    if (existingLlms && !config.llmsTxt?.replaceExisting) {
      llmsTxtStatus = 'preserved';
      await copyPreservedAsset(outputLlmsPath, existingLlms);
      if (!config.validation?.disabled) {
        validationResults.push(...validateLlmsTxt(existingLlms));
      }
    } else if (llmsTxtContent) {
      llmsTxtStatus = llmsTxtEntries > 0 ? 'generated' : 'none';
      if (write) {
        await writeTextFile(outputLlmsPath, llmsTxtContent);
      }
      if (!config.validation?.disabled) {
        validationResults.push(...validateLlmsTxt(llmsTxtContent));
      }
    }
  }

  if (config.llmsFullTxt?.enabled) {
    const llmsFullTxtContent = generateLlmsFullTxt(config, {
      contentByUrl: markdownByUrl,
    });

    if (llmsFullTxtContent) {
      const outputLlmsFullPath = join(outDir, 'llms-full.txt');
      const existingLlmsFull = await readAsset('llms-full.txt');
      llmsFullTxtEntries = countInlinedLlmsFullEntries(
        resolvedLlmsSections,
        markdownByUrl
      );

      if (existingLlmsFull && !config.llmsFullTxt.replaceExisting) {
        llmsFullTxtStatus = 'preserved';
        await copyPreservedAsset(outputLlmsFullPath, existingLlmsFull);
        if (!config.validation?.disabled) {
          validationResults.push(...validateLlmsTxt(existingLlmsFull));
        }
      } else {
        llmsFullTxtStatus = 'generated';
        if (write) {
          await writeTextFile(outputLlmsFullPath, llmsFullTxtContent);
        }
        if (!config.validation?.disabled) {
          validationResults.push(...validateLlmsTxt(llmsFullTxtContent));
        }
      }
    }
  }

  if (config.aiCrawlers) {
    const crawlerEntries = Object.entries(config.aiCrawlers).filter(
      ([, value]) => value !== undefined
    );
    crawlersConfigured = crawlerEntries.length;

    const outputRobotsPath = join(outDir, 'robots.txt');
    const existingRobots = await readAsset('robots.txt');

    if (existingRobots && !config.validation?.disabled) {
      validationResults.push(...validateRobotsTxt(existingRobots, config.aiCrawlers));
    }

    const patched = patchRobotsTxt(
      existingRobots,
      config.aiCrawlers,
      config.contentSignalHeaders
    );
    const preserved = existingRobots !== null && patched === existingRobots;
    robotsTxtStatus = preserved ? 'preserved' : 'patched';

    if (write && (!preserved || !existsSync(outputRobotsPath))) {
      await writeFile(outputRobotsPath, patched, 'utf8');
    }
  }

  if (isFeatureEnabled(config.contentSignalHeaders)) {
    const outputHeadersPath = join(outDir, '_headers');
    const existingHeaders = await readAsset('_headers');
    const patchedHeaders = patchHeadersFile(
      existingHeaders,
      config.contentSignalHeaders
    );
    const preserved =
      existingHeaders !== null &&
      patchedHeaders === ensureTrailingNewline(existingHeaders);

    contentSignalHeadersStatus = preserved ? 'preserved' : 'generated';

    if (write && (!preserved || !existsSync(outputHeadersPath))) {
      await writeFile(outputHeadersPath, patchedHeaders, 'utf8');
    }
  }

  return {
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
    validationResults,
  };
}

/**
 * Validate the files exactly as they are on disk. No injection, no writes — findings
 * reflect what is actually being served, which is the point of the CI gate.
 */
async function runCheck(
  config: AgentMarkupConfig,
  outDir: string,
  htmlFiles: string[]
): Promise<GenerateResult> {
  const basePath = getSiteBasePath(config.site);
  const validationResults: ValidationResult[] = [];
  const resolvedLlmsSections = resolveLlmsTxtSections(config);
  const availableMarkdownUrls = new Set<string>();
  const markdownEnabled = isFeatureEnabled(config.markdownPages);
  const missingMirrors: string[] = [];
  const mirrorOwners = await findPageOwners(config, outDir, htmlFiles);

  let markdownPages = 0;

  for (const htmlFile of htmlFiles) {
    const relativeHtmlPath = relative(outDir, htmlFile).split(sep).join('/');
    const pagePath = normalizePagePath(`/${relativeHtmlPath}`);
    const html = await readFile(htmlFile, 'utf8');

    validationResults.push(...validateExistingJsonLd(html, pagePath));
    if (isFrameworkFallback(relativeHtmlPath, html, config)) continue;
    validationResults.push(...validateHtmlContent(html, pagePath));

    // Apply the same type matching as generation, including @graph and arrays.
    const schemas = collectSchemasForPage(config, pagePath);
    const missing = schemas.length
      ? filterJsonLdByExistingTypes(schemas.map(presetToJsonLd), html)
      : [];
    if (missing.length) {
      const types = missing.map((schema) => schema['@type']).join(', ');
      validationResults.push({
        severity: 'warning',
        message: `Configured JSON-LD is missing from this page (${types})`,
        path: pagePath,
      });
    }

    if (
      markdownEnabled &&
      !isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude)
    ) {
      const markdownFileName = markdownFileNameFromHtmlFile(relativeHtmlPath);
      const markdownPath = `${basePath}/${escapePercent(markdownFileName)}`;
      const owner = mirrorOwners.get(relativeHtmlPath);
      if (owner) {
        validationResults.push(mirrorOwnerWarning(relativeHtmlPath, owner));
        continue;
      }
      const pathIssue = mirrorPathIssue(relativeHtmlPath, markdownPath);
      if (pathIssue === 'unaddressable') {
        validationResults.push(mirrorPathWarning(pathIssue, relativeHtmlPath, markdownPath));
        continue;
      }

      const existingMarkdown = await readTextFileIfExists(
        join(outDir, markdownFileName)
      );
      if (existingMarkdown === null && isPageTooLong(html)) {
        validationResults.push(missingMirrorWarning(pagePath));
        continue;
      }
      if (pathIssue && existingMarkdown !== null) {
        // Only a mirror that exists has a rule to leave out.
        validationResults.push(mirrorPathWarning(pathIssue, relativeHtmlPath, markdownPath));
      }

      validationResults.push(...checkMarkdownAlternateLink(html, pagePath, basePath));
      if (existingMarkdown !== null) {
        validationResults.push(...validateMarkdownContent(existingMarkdown, pagePath));
        availableMarkdownUrls.add(buildAbsoluteMarkdownUrl(config.site, pagePath));
        markdownPages += 1;
      } else {
        missingMirrors.push(markdownFileName);
      }
    }
  }

  if (markdownEnabled && resolvedLlmsSections.length > 0) {
    validationResults.push(
      ...validateLlmsTxtMarkdownCoverage(resolvedLlmsSections, availableMarkdownUrls)
    );
  }

  // A configured artifact that is missing from the served output is a readiness gap.
  // Default `check` stays lenient (warning), so `--strict` can actually gate it.
  const warnMissing = (artifact: string): void => {
    validationResults.push({
      severity: 'warning',
      message: `Configured ${artifact} is missing from the output directory`,
    });
  };

  const existingLlms = await readTextFileIfExists(join(outDir, 'llms.txt'));
  let llmsTxtStatus: GenerateResult['llmsTxtStatus'] = 'none';
  if (existingLlms !== null) {
    validationResults.push(...validateLlmsTxt(existingLlms));
    llmsTxtStatus = 'preserved';
  } else if (config.llmsTxt) {
    warnMissing('llms.txt');
  }

  let llmsFullTxtStatus: GenerateResult['llmsFullTxtStatus'] = 'none';
  const existingLlmsFull = await readTextFileIfExists(join(outDir, 'llms-full.txt'));
  if (existingLlmsFull !== null) {
    validationResults.push(...validateLlmsTxt(existingLlmsFull));
    llmsFullTxtStatus = 'preserved';
  } else if (config.llmsFullTxt?.enabled) {
    warnMissing('llms-full.txt');
  }

  let robotsTxtStatus: GenerateResult['robotsTxtStatus'] = 'none';
  if (config.aiCrawlers) {
    const existingRobots = await readTextFileIfExists(join(outDir, 'robots.txt'));
    if (existingRobots) {
      for (const [bot, directive] of unmatchedCrawlerRules(existingRobots, config.aiCrawlers, true)) {
        validationResults.push({
          severity: 'warning',
          message: `robots.txt does not match the configured '${directive}' rule for ${bot}`,
        });
      }
      robotsTxtStatus = 'preserved';
    } else {
      warnMissing('robots.txt');
    }
  }

  if (missingMirrors.length > 0 && markdownPages === 0) {
    validationResults.push({
      severity: 'warning',
      message: 'Configured markdown mirrors are missing from the output directory',
    });
  } else {
    for (const file of missingMirrors) warnMissing(`markdown mirror /${file}`);
  }

  let agentCardStatus: GenerateResult['agentCardStatus'] = 'none';
  const existingAgentCard = await readTextFileIfExists(
    join(outDir, A2A_AGENT_CARD_FILE_NAME)
  );
  if (existingAgentCard !== null) {
    validationResults.push(...validateAgentCardJson(existingAgentCard));
    agentCardStatus = 'preserved';
  } else if (config.agentCard && config.agentCard.enabled !== false) {
    warnMissing('Agent Card');
  }

  let contentSignalHeadersStatus: GenerateResult['contentSignalHeadersStatus'] =
    'none';
  if (isFeatureEnabled(config.contentSignalHeaders)) {
    const existingHeaders = await readTextFileIfExists(join(outDir, '_headers'));
    if (existingHeaders) {
      contentSignalHeadersStatus = 'preserved';
      if (!hasMatchingContentSignalHeaders(existingHeaders, config.contentSignalHeaders, basePath)) {
        validationResults.push({
          severity: 'warning',
          message: '_headers does not match the configured Content-Signal path and directives',
        });
      }
    } else {
      warnMissing('_headers (Content-Signal)');
    }
  }

  return {
    agentCardStatus,
    llmsTxtEntries: resolvedLlmsSections.reduce(
      (sum, section) => sum + section.entries.length,
      0
    ),
    llmsTxtSections: resolvedLlmsSections.length,
    llmsTxtStatus,
    llmsFullTxtEntries: 0,
    llmsFullTxtStatus,
    jsonLdPages: 0,
    markdownPages,
    markdownPagesStatus: markdownPages > 0 ? 'preserved' : 'none',
    markdownCanonicalHeadersCount: 0,
    markdownCanonicalHeadersStatus: 'none',
    crawlersConfigured: config.aiCrawlers
      ? Object.keys(config.aiCrawlers).length
      : 0,
    robotsTxtStatus,
    contentSignalHeadersStatus,
    validationResults,
  };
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

/**
 * The `.html` files that are pages. One that holds no markup, such as the file a search
 * engine asks for to verify a site, is left out and so stays exactly as it is.
 */
async function findPageFiles(rootDir: string): Promise<string[]> {
  const pageFiles: string[] = [];
  for (const htmlFile of await findHtmlFiles(rootDir)) {
    if (isHtmlDocument(await readFile(htmlFile, 'utf8'))) pageFiles.push(htmlFile);
  }
  return pageFiles;
}

/** File names of the pages that share a URL with another page, see `findMirrorOwners`. */
async function findPageOwners(
  config: AgentMarkupConfig,
  outDir: string,
  htmlFiles: string[]
): Promise<Map<string, string>> {
  if (!isFeatureEnabled(config.markdownPages)) return new Map();
  const pages: Array<{ file: string; pagePath: string }> = [];
  for (const htmlFile of htmlFiles) {
    const file = relative(outDir, htmlFile).split(sep).join('/');
    if (mirrorPathIssue(file, '') === 'unaddressable') continue;
    // Only these names can be a fallback, so no other file is read here.
    if (FALLBACK_FILE.test(file) && isFrameworkFallback(file, await readFile(htmlFile, 'utf8'), config)) continue;
    pages.push({ file, pagePath: normalizePagePath(`/${file}`) });
  }
  const owners = findMirrorOwners(config.site, pages);
  return new Map([...owners].map(([page, owner]) => [page.file, owner.file]));
}

const FALLBACK_FILE = /^(?:200|404|500|_not-found)\.html$/;

/** Only root fallback files with framework markup are exempt from page coverage. */
function isFrameworkFallback(
  file: string,
  html: string,
  config?: Pick<AgentMarkupConfig, 'pages'>
): boolean {
  const next =
    (file === '404.html' || file === '500.html' || file === '_not-found.html') &&
    /\ssrc=["'][^"'<>]*\/_next\/static\//.test(html);
  const nuxt =
    (file === '200.html' || file === '404.html') &&
    /\sid=["']__NUXT_DATA__["']/.test(html) &&
    /\sdata-ssr=["']false["']/.test(html);
  return (next || nuxt) && !config?.pages?.some((page) => matchesPage(`/${file}`, page.path));
}

/** A `%` in a file name is a character of the name, so its URL has `%25`. For disk paths only, never for a URL. */
function escapePercent(path: string): string {
  return path.replaceAll('%', '%25');
}

/** Expects the escaped link, and reports it under the page path every other finding uses. */
function checkMarkdownAlternateLink(
  html: string,
  pagePath: string,
  basePath: string
): ValidationResult[] {
  return validateMarkdownAlternateLink(html, escapePercent(pagePath), basePath).map(
    (result) => ({ ...result, path: pagePath })
  );
}

function buildCanonicalUrl(siteUrl: string, pagePath: string): string {
  const base = siteUrl.replace(/\/$/, '');
  return pagePath === '/' ? `${base}/` : `${base}${pagePath}`;
}

async function readTextFileIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return null;
    }

    throw error;
  }
}

async function writeTextFile(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, ensureTrailingNewline(content), 'utf8');
}

function isFeatureEnabled(config: { enabled?: boolean } | undefined): boolean {
  return Boolean(config && config.enabled !== false);
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value : `${value}\n`;
}
