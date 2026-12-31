import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve as resolvePath, sep } from 'node:path';
import type { Plugin } from 'vite';
import {
  A2A_AGENT_CARD_FILE_NAME,
  buildAbsoluteMarkdownUrl,
  collectSchemasForPage,
  countInlinedLlmsFullEntries,
  filterJsonLdByExistingTypes,
  findMirrorOwners,
  generateAgentCard,
  generateLlmsFullTxt,
  generateLlmsTxtDiscoveryLink,
  generateMarkdownAlternateLink,
  generatePageMarkdown,
  isMarkdownPageExcluded,
  isPageTooLong,
  resolveMarkdownCanonicalUrl,
  generateLlmsTxt,
  generateJsonLdTags,
  getSiteBasePath,
  hasLlmsTxtDiscoveryLink,
  hasMarkdownAlternateLink,
  hasExistingJsonLdScripts,
  injectHeadContent,
  injectJsonLdTags,
  isHtmlDocument,
  markdownFileNameFromHtmlFile,
  mirrorOwnerWarning,
  mirrorPathIssue,
  mirrorPathWarning,
  missingMirrorWarning,
  normalizePagePath,
  patchMarkdownCanonicalHeaders,
  patchHeadersFile,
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

interface AssetLike {
  type: 'asset';
  source: string | Uint8Array;
}

export function agentmarkup(config: AgentMarkupConfig): Plugin {
  const basePath = getSiteBasePath(config.site);
  const validationResults: ValidationResult[] = [];
  let agentCardStatus: 'generated' | 'preserved' | 'none' = 'none';
  let llmsTxtContent: string | null = null;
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
  let publicDir: string | undefined;
  let outDir: string | undefined;
  let writesBuildOutput = true;
  let isSsrBuild = false;
  /** HTML files that got an alternate link before it was known whether they get a mirror. */
  const linkedFiles = new Set<string>();

  function resetBuildState(): void {
    validationResults.length = 0;
    linkedFiles.clear();
    agentCardStatus = 'none';
    llmsTxtContent = null;
    llmsTxtEntries = 0;
    llmsTxtSections = 0;
    llmsTxtStatus = 'none';
    llmsFullTxtEntries = 0;
    llmsFullTxtStatus = 'none';
    jsonLdPages = 0;
    markdownPages = 0;
    markdownPagesStatus = 'none';
    markdownCanonicalHeadersCount = 0;
    markdownCanonicalHeadersStatus = 'none';
    crawlersConfigured = 0;
    robotsTxtStatus = 'none';
    contentSignalHeadersStatus = 'none';
  }

  return {
    name: 'agentmarkup',
    enforce: 'post',

    configResolved(resolvedConfig) {
      resetBuildState();
      publicDir = resolvedConfig.publicDir;
      outDir =
        resolvedConfig.root && resolvedConfig.build.outDir
          ? resolvePath(resolvedConfig.root, resolvedConfig.build.outDir)
          : undefined;
      writesBuildOutput =
        Boolean(resolvedConfig.root && resolvedConfig.build.outDir) &&
        resolvedConfig.build.write !== false;
      isSsrBuild = Boolean(resolvedConfig.build.ssr);
    },

    buildStart() {
      resetBuildState();
    },

    /**
     * Inject JSON-LD into HTML pages during build.
     */
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        // A file without markup, such as a site verification file, is not a page.
        if (isSsrBuild || !isHtmlDocument(html)) {
          return html;
        }

        const pagePath = resolvePagePath(ctx.path);
        const schemas = collectSchemasForPage(config, pagePath);
        let nextHtml = html;

        if (!config.validation?.disabled) {
          validationResults.push(...validateExistingJsonLd(nextHtml, pagePath));
        }

        if (
          shouldAdvertiseLlmsTxt(config, publicDir) &&
          !hasLlmsTxtDiscoveryLink(nextHtml, basePath)
        ) {
          nextHtml = injectHeadContent(nextHtml, generateLlmsTxtDiscoveryLink(basePath));
        }

        if (
          isFeatureEnabled(config.markdownPages) &&
          pagePath &&
          // A build passes the file name. Only the dev server passes a URL with a query.
          (ctx.server || mirrorPathIssue(ctx.path, '') !== 'unaddressable') &&
          !isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude) &&
          !hasMarkdownAlternateLink(nextHtml)
        ) {
          nextHtml = injectHeadContent(
            nextHtml,
            generateMarkdownAlternateLink(ctx.server ? pagePath : escapePercent(pagePath), basePath)
          );
          linkedFiles.add(ctx.path.replace(/^\//, ''));
        }

        if (schemas.length === 0) {
          if (
            pagePath &&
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

          return nextHtml;
        }

        const jsonLdObjects = schemas.map(presetToJsonLd);
        const injectables = config.jsonLd?.replaceExistingTypes
          ? jsonLdObjects
          : filterJsonLdByExistingTypes(jsonLdObjects, nextHtml);

        // Validate schemas
        if (!config.validation?.disabled) {
          for (const schema of schemas) {
            const results = validateSchema(schema, pagePath);
            validationResults.push(...results);
          }
        }

        if (injectables.length === 0) {
          return nextHtml;
        }

        const tags = generateJsonLdTags(injectables);
        jsonLdPages++;

        return injectJsonLdTags(nextHtml, tags);
      },
    },

    /**
     * Generate llms.txt and patch robots.txt in the build output.
     */
    generateBundle(_, bundle) {
      if (isSsrBuild) {
        return;
      }

      const resolvedLlmsSections = resolveLlmsTxtSections(config);
      const markdownByUrl: Record<string, string> = {};
      const availableMarkdownUrls = new Set<string>();
      const markdownCanonicalEntries: MarkdownCanonicalHeaderEntry[] = [];

      if (config.agentCard && config.agentCard.enabled !== false) {
        let existingAgentCard: string | null = null;
        let existingAgentCardFromBundle = false;

        for (const [fileName, asset] of Object.entries(bundle)) {
          if (fileName === A2A_AGENT_CARD_FILE_NAME && asset.type === 'asset') {
            existingAgentCard =
              typeof asset.source === 'string'
                ? asset.source
                : new TextDecoder().decode(asset.source);
            existingAgentCardFromBundle = true;
            break;
          }
        }

        if (!existingAgentCard && publicDir) {
          const publicAgentCardPath = join(publicDir, A2A_AGENT_CARD_FILE_NAME);
          if (existsSync(publicAgentCardPath)) {
            existingAgentCard = readFileSync(publicAgentCardPath, 'utf8');
          }
        }

        if (existingAgentCard && !config.agentCard?.replaceExisting) {
          agentCardStatus = 'preserved';

          if (!existingAgentCardFromBundle) {
            this.emitFile({
              type: 'asset',
              fileName: A2A_AGENT_CARD_FILE_NAME,
              source: existingAgentCard,
            });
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

            if (existingAgentCardFromBundle) {
              delete bundle[A2A_AGENT_CARD_FILE_NAME];
            }

            this.emitFile({
              type: 'asset',
              fileName: A2A_AGENT_CARD_FILE_NAME,
              source: agentCardContent,
            });

            if (!config.validation?.disabled) {
              validationResults.push(...validateAgentCardJson(agentCardContent));
            }
          }
        }
      }

      // Generate llms.txt
      llmsTxtContent = generateLlmsTxt(config);
      if (llmsTxtContent) {
        let existingLlms: string | null = null;
        let existingLlmsFromBundle = false;

        for (const [fileName, asset] of Object.entries(bundle)) {
          if (fileName === 'llms.txt' && asset.type === 'asset') {
            existingLlms =
              typeof asset.source === 'string'
                ? asset.source
                : new TextDecoder().decode(asset.source);
            existingLlmsFromBundle = true;
            break;
          }
        }

        if (!existingLlms && publicDir) {
          const publicLlmsPath = join(publicDir, 'llms.txt');
          if (existsSync(publicLlmsPath)) {
            existingLlms = readFileSync(publicLlmsPath, 'utf8');
          }
        }

        if (existingLlms && !config.llmsTxt?.replaceExisting) {
          llmsTxtStatus = 'preserved';

          if (!existingLlmsFromBundle) {
            this.emitFile({
              type: 'asset',
              fileName: 'llms.txt',
              source: existingLlms,
            });
          }

          if (!config.validation?.disabled) {
            validationResults.push(...validateLlmsTxt(existingLlms));
          }
        } else {
          llmsTxtStatus = 'generated';
          llmsTxtSections = config.llmsTxt?.sections.length ?? 0;
          llmsTxtEntries = config.llmsTxt?.sections.reduce(
            (sum, section) => sum + section.entries.length,
            0
          ) ?? 0;

          if (existingLlmsFromBundle) {
            delete bundle['llms.txt'];
          }

          this.emitFile({
            type: 'asset',
            fileName: 'llms.txt',
            source: llmsTxtContent,
          });

          // Validate llms.txt
          if (!config.validation?.disabled) {
            validationResults.push(...validateLlmsTxt(llmsTxtContent));
          }
        }
      }

      // Handle robots.txt
      if (config.aiCrawlers) {
        const crawlerEntries = Object.entries(config.aiCrawlers).filter(
          ([, v]) => v !== undefined
        );
        crawlersConfigured = crawlerEntries.length;

        // Check for existing robots.txt in bundle
        let existingRobots: string | null = null;
        let existingRobotsFromBundle = false;
        for (const [fileName, asset] of Object.entries(bundle)) {
          if (fileName === 'robots.txt' && asset.type === 'asset') {
            existingRobots =
              typeof asset.source === 'string'
                ? asset.source
                : new TextDecoder().decode(asset.source);
            existingRobotsFromBundle = true;
            break;
          }
        }

        if (!existingRobots && publicDir) {
          const publicRobotsPath = join(publicDir, 'robots.txt');
          if (existsSync(publicRobotsPath)) {
            existingRobots = readFileSync(publicRobotsPath, 'utf8');
          }
        }

        if (existingRobots && !config.validation?.disabled) {
          validationResults.push(
            ...validateRobotsTxt(existingRobots, config.aiCrawlers)
          );
        }

        const patched = patchRobotsTxt(
          existingRobots,
          config.aiCrawlers,
          config.contentSignalHeaders
        );
        const preserved = existingRobots !== null && patched === existingRobots;
        robotsTxtStatus = preserved ? 'preserved' : 'patched';

        if (preserved) {
          if (!existingRobotsFromBundle && existingRobots) {
            this.emitFile({
              type: 'asset',
              fileName: 'robots.txt',
              source: existingRobots,
            });
          }
        } else {
          if (existingRobotsFromBundle) {
            delete bundle['robots.txt'];
          }

          this.emitFile({
            type: 'asset',
            fileName: 'robots.txt',
            source: patched,
          });
        }
      }

      if (isFeatureEnabled(config.markdownPages)) {
        let preservedMarkdownPages = 0;
        const htmlAssets: Array<[string, AssetLike]> = Object.entries(bundle).flatMap(
          ([fileName, asset]) =>
            fileName.endsWith('.html') &&
            isAssetLike(asset) &&
            isHtmlDocument(getAssetText(asset.source))
              ? [[fileName, asset]]
              : []
        );

        const owners = findPageOwners(config.site, htmlAssets.map(([fileName]) => fileName));

        for (const [htmlFileName, asset] of htmlAssets) {
          const html = getAssetText(asset.source);
          const pagePath = resolveOutputPagePath(htmlFileName);

          if (isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude)) {
            continue;
          }

          const dropAlternateLink = () => {
            if (linkedFiles.has(htmlFileName)) {
              const link = generateMarkdownAlternateLink(escapePercent(pagePath), basePath);
              // Written as `link\n` before `</head>` or `<body`, and as `\nlink` at the end of a page with neither.
              const injected = [`${link}\n`, `\n${link}`, link].find((text) => html.includes(text));
              if (injected) asset.source = html.replace(injected, '');
            }
          };
          const owner = owners.get(htmlFileName);
          if (owner) {
            validationResults.push(mirrorOwnerWarning(htmlFileName, owner));
            dropAlternateLink();
            continue;
          }

          const markdownFileName = markdownFileNameFromHtmlFile(htmlFileName);
          const markdownPath = `${basePath}/${escapePercent(markdownFileName)}`;
          const pathIssue = mirrorPathIssue(htmlFileName, markdownPath);
          if (pathIssue === 'unaddressable') {
            validationResults.push(mirrorPathWarning(pathIssue, htmlFileName, markdownPath));
            continue;
          }
          // Called once the page is known to have a mirror: without one there is no rule to leave out.
          const warnAboutRule = () => {
            if (pathIssue) {
              validationResults.push(mirrorPathWarning(pathIssue, htmlFileName, markdownPath));
            }
          };

          const markdownAbsoluteUrl = buildAbsoluteMarkdownUrl(config.site, pagePath);
          const markdown = generatePageMarkdown({
            html,
            pagePath,
            siteUrl: config.site,
          });
          const canonicalUrl =
            resolveMarkdownCanonicalUrl({ html, pagePath, siteUrl: config.site }) ??
            buildCanonicalUrl(config.site, pagePath);

          const existingMarkdownAsset = getBundleAsset(bundle, markdownFileName);
          const existingMarkdown =
            existingMarkdownAsset ? getAssetText(existingMarkdownAsset.source) : null;

          let publicMarkdown: string | null = null;
          if (!existingMarkdown && publicDir) {
            const publicMarkdownPath = join(publicDir, markdownFileName);
            if (existsSync(publicMarkdownPath)) {
              publicMarkdown = readFileSync(publicMarkdownPath, 'utf8');
            }
          }

          const preservedMarkdown = existingMarkdown ?? publicMarkdown;
          if (preservedMarkdown && !config.markdownPages?.replaceExisting) {
            warnAboutRule();
            preservedMarkdownPages += 1;
            if (config.llmsFullTxt?.enabled) markdownByUrl[markdownAbsoluteUrl] = preservedMarkdown;
            availableMarkdownUrls.add(markdownAbsoluteUrl);
            if (!pathIssue) markdownCanonicalEntries.push({ markdownPath, canonicalUrl });
            if (!config.validation?.disabled && !writesBuildOutput) {
              validationResults.push(
                ...validateMarkdownContent(preservedMarkdown, pagePath)
              );
            }
            if (!existingMarkdownAsset) {
              this.emitFile({
                type: 'asset',
                fileName: markdownFileName,
                source: preservedMarkdown,
              });
            }
            continue;
          }

          if (!markdown) {
            validationResults.push(missingMirrorWarning(pagePath));
            dropAlternateLink();
            continue;
          }
          warnAboutRule();

          if (existingMarkdownAsset) {
            delete bundle[markdownFileName];
          }

          this.emitFile({
            type: 'asset',
            fileName: markdownFileName,
            source: markdown,
          });
          if (config.llmsFullTxt?.enabled) markdownByUrl[markdownAbsoluteUrl] = markdown;
          availableMarkdownUrls.add(markdownAbsoluteUrl);
          if (!pathIssue) markdownCanonicalEntries.push({ markdownPath, canonicalUrl });
          if (!config.validation?.disabled && !writesBuildOutput) {
            validationResults.push(...validateMarkdownContent(markdown, pagePath));
          }
          markdownPages += 1;
        }

        markdownPagesStatus =
          markdownPages > 0
            ? 'generated'
            : preservedMarkdownPages > 0
              ? 'preserved'
              : 'none';

        if (!writesBuildOutput && !config.validation?.disabled && resolvedLlmsSections.length > 0) {
          validationResults.push(
            ...validateLlmsTxtMarkdownCoverage(
              resolvedLlmsSections,
              availableMarkdownUrls
            )
          );
        }
      }

      if (config.llmsFullTxt?.enabled) {
        const llmsFullTxtContent = generateLlmsFullTxt(config, {
          contentByUrl: markdownByUrl,
        });

        if (llmsFullTxtContent) {
          const inlineEntries = countInlinedLlmsFullEntries(
            resolvedLlmsSections,
            markdownByUrl
          );
          let existingLlmsFull: string | null = null;
          let existingLlmsFullFromBundle = false;

          for (const [fileName, asset] of Object.entries(bundle)) {
            if (fileName === 'llms-full.txt' && asset.type === 'asset') {
              existingLlmsFull =
                typeof asset.source === 'string'
                  ? asset.source
                  : new TextDecoder().decode(asset.source);
              existingLlmsFullFromBundle = true;
              break;
            }
          }

          if (!existingLlmsFull && publicDir) {
            const publicLlmsFullPath = join(publicDir, 'llms-full.txt');
            if (existsSync(publicLlmsFullPath)) {
              existingLlmsFull = readFileSync(publicLlmsFullPath, 'utf8');
            }
          }

          if (existingLlmsFull && !config.llmsFullTxt.replaceExisting) {
            llmsFullTxtStatus = 'preserved';

            if (!existingLlmsFullFromBundle) {
              this.emitFile({
                type: 'asset',
                fileName: 'llms-full.txt',
                source: existingLlmsFull,
              });
            }

            if (!config.validation?.disabled) {
              validationResults.push(...validateLlmsTxt(existingLlmsFull));
            }
          } else {
            llmsFullTxtStatus = 'generated';
            llmsFullTxtEntries = inlineEntries;

            if (existingLlmsFullFromBundle) {
              delete bundle['llms-full.txt'];
            }

            this.emitFile({
              type: 'asset',
              fileName: 'llms-full.txt',
              source: llmsFullTxtContent,
            });

            if (!writesBuildOutput && !config.validation?.disabled) {
              validationResults.push(...validateLlmsTxt(llmsFullTxtContent));
            }
          }
        }
      }

      const includeSignal = isFeatureEnabled(config.contentSignalHeaders);
      if (includeSignal || markdownCanonicalEntries.length > 0) {
        // Vite may defer emitted assets until this hook returns. Merge both blocks first.
        const { existingHeadersAsset, existingHeadersText } = resolveHeadersPatchInputs(
          bundle,
          publicDir,
          '_headers'
        );
        const original = existingHeadersText ? ensureTrailingNewline(existingHeadersText) : '';
        let headers = original;

        if (includeSignal) {
          const next = patchHeadersFile(headers, config.contentSignalHeaders);
          contentSignalHeadersStatus = next === headers ? 'preserved' : 'generated';
          headers = next;
        }

        if (markdownCanonicalEntries.length > 0) {
          const next = patchMarkdownCanonicalHeaders(headers, markdownCanonicalEntries);
          markdownCanonicalHeadersCount = markdownCanonicalEntries.length;
          markdownCanonicalHeadersStatus = next === headers ? 'preserved' : 'generated';
          headers = next;
        }

        if (!existingHeadersAsset) {
          this.emitFile({ type: 'asset', fileName: '_headers', source: headers });
        } else if (headers !== original) {
          existingHeadersAsset.source = headers;
        }
      }
    },

    /**
     * Print validation report after build completes.
     */
    async closeBundle() {
      if (isSsrBuild) {
        return;
      }

      const findings = [...validationResults];
      if (writesBuildOutput && outDir && existsSync(outDir)) {
        const finalEntries = await processFinalOutput(
          outDir, config, llmsFullTxtStatus === 'generated', findings
        );
        if (finalEntries !== null) llmsFullTxtEntries = finalEntries;
      }

      printReport({
        label: '@agentmarkup/vite',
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
        validationResults: findings,
      });
    },
  };
}

/**
 * Normalize a served route path to the configured page format.
 */
function resolvePagePath(servedPath: string | undefined): string | undefined {
  if (!servedPath) return undefined;
  return normalizePagePath(servedPath);
}

function resolveOutputPagePath(fileName: string): string {
  return normalizePagePath(fileName === 'index.html' ? '/' : `/${fileName}`);
}

/** A `%` in a file name is a character of the name, so its URL has `%25`. For disk paths only, never for a URL. */
function escapePercent(path: string): string {
  return path.replaceAll('%', '%25');
}

/** Files of one kind (.html or .md) that share a page URL with another, see `findMirrorOwners`. */
function findPageOwners(
  siteUrl: string,
  fileNames: string[],
  toPagePath: (fileName: string) => string = resolveOutputPagePath
): Map<string, string> {
  const pages = fileNames
    .filter((file) => mirrorPathIssue(file, '') !== 'unaddressable')
    .map((file) => ({ file, pagePath: toPagePath(file) }));
  return new Map([...findMirrorOwners(siteUrl, pages)].map(([page, owner]) => [page.file, owner.file]));
}

function buildCanonicalUrl(siteUrl: string, pagePath: string): string {
  const base = siteUrl.replace(/\/$/, '');
  return pagePath === '/' ? `${base}/` : `${base}${pagePath}`;
}

function getAssetText(source: string | Uint8Array): string {
  return typeof source === 'string'
    ? source
    : new TextDecoder().decode(source);
}

function getBundleAsset(
  bundle: Record<string, unknown>,
  fileName: string
): AssetLike | null {
  const entry = bundle[fileName];
  if (!isAssetLike(entry)) {
    return null;
  }

  return entry;
}

function resolveHeadersPatchInputs(
  bundle: Record<string, unknown>,
  publicDir: string | undefined,
  headersFileName: string
): {
  existingHeadersAsset: AssetLike | null;
  existingHeadersText: string | null;
} {
  const existingHeadersAsset = getBundleAsset(bundle, headersFileName);
  const existingHeaders = existingHeadersAsset
    ? getAssetText(existingHeadersAsset.source)
    : null;

  let publicHeaders: string | null = null;
  if (!existingHeaders && publicDir) {
    const publicHeadersPath = join(publicDir, headersFileName);
    if (existsSync(publicHeadersPath)) {
      publicHeaders = readFileSync(publicHeadersPath, 'utf8');
    }
  }

  return {
    existingHeadersAsset,
    existingHeadersText: existingHeaders ?? publicHeaders,
  };
}

function ensureTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value : `${value}\n`;
}

function isAssetLike(value: unknown): value is AssetLike {
  if (!value || typeof value !== 'object') {
    return false;
  }

  return (
    'type' in value &&
    value.type === 'asset' &&
    'source' in value
  );
}

function isFeatureEnabled(
  config: { enabled?: boolean } | undefined
): boolean {
  return Boolean(config && config.enabled !== false);
}

/**
 * A later writeBundle hook can replace HTML or add mirrors. Check coverage and
 * rebuild generated llms-full.txt from the same final files, reading each once.
 */
async function processFinalOutput(
  outputDir: string,
  config: AgentMarkupConfig,
  rewriteFull: boolean,
  results: ValidationResult[]
): Promise<number | null> {
  const validate = !config.validation?.disabled;
  if (!validate && !rewriteFull) return null;

  const validateMirrors = validate && isFeatureEnabled(config.markdownPages);
  const basePath = getSiteBasePath(config.site);
  const markdownByUrl: Record<string, string> = {};
  const availableMarkdownUrls = new Set<string>();

  const fileNames = (await findOutputFiles(outputDir)).map((file) =>
    relative(outputDir, file).split(sep).join('/')
  );
  const pageOwners = findPageOwners(config.site, fileNames.filter((name) => name.endsWith('.html')));
  const markdownOwners = findPageOwners(
    config.site,
    fileNames.filter((name) => name.endsWith('.md')),
    resolveOutputMarkdownPagePath
  );

  for (const fileName of fileNames) {
    const file = join(outputDir, fileName);
    // Its page path would be cut to the path of another page.
    const unaddressable = mirrorPathIssue(fileName, '') === 'unaddressable';
    if (fileName.endsWith('.html')) {
      if (!validate) continue;
      const html = await readFile(file, 'utf8');
      if (!isHtmlDocument(html)) continue;
      const pagePath = resolveOutputPagePath(fileName);
      results.push(...validateHtmlContent(html, pagePath));
      if (
        validateMirrors &&
        !unaddressable &&
        !pageOwners.has(fileName) &&
        !isPageTooLong(html) &&
        !isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude)
      ) {
        // Expects the escaped link, and reports it under the page path every other finding uses.
        results.push(
          ...validateMarkdownAlternateLink(html, escapePercent(pagePath), basePath).map(
            (result) => ({ ...result, path: pagePath })
          )
        );
      }
      continue;
    }

    if (unaddressable || (!validateMirrors && !rewriteFull)) continue;
    const pagePath = resolveOutputMarkdownPagePath(fileName);
    if (isMarkdownPageExcluded(pagePath, config.markdownPages?.exclude)) continue;
    const owner = markdownOwners.get(fileName);
    if (owner) {
      results.push(mirrorOwnerWarning(fileName, owner));
      continue;
    }

    const markdown = await readFile(file, 'utf8');
    const url = buildAbsoluteMarkdownUrl(config.site, pagePath);
    if (rewriteFull) markdownByUrl[url] = markdown;
    if (validateMirrors) {
      availableMarkdownUrls.add(url);
      results.push(...validateMarkdownContent(markdown, pagePath));
    }
  }

  const sections = resolveLlmsTxtSections(config);
  if (validateMirrors) {
    results.push(...validateLlmsTxtMarkdownCoverage(sections, availableMarkdownUrls));
  }
  if (!rewriteFull) return null;

  const content = generateLlmsFullTxt(config, { contentByUrl: markdownByUrl });
  if (!content) return null;

  await writeFile(join(outputDir, 'llms-full.txt'), content, 'utf8');
  if (validate) results.push(...validateLlmsTxt(content));
  return countInlinedLlmsFullEntries(sections, markdownByUrl);
}

async function findOutputFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await findOutputFiles(entryPath)));
    } else if (entry.isFile() && /\.(?:html|md)$/.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
}

function shouldAdvertiseLlmsTxt(
  config: AgentMarkupConfig,
  publicDir: string | undefined
): boolean {
  if (config.llmsTxt) {
    return true;
  }

  return Boolean(publicDir && existsSync(join(publicDir, 'llms.txt')));
}

function resolveOutputMarkdownPagePath(fileName: string): string {
  if (fileName === 'index.md') {
    return '/';
  }

  return normalizePagePath(`/${fileName.replace(/\.md$/, '')}`);
}
