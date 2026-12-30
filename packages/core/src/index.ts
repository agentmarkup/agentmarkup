export type {
  AgentMarkupConfig,
  JsonLdBase,
  SchemaConfig,
  SchemaPreset,
  CustomSchema,
  WebSiteSchema,
  OrganizationSchema,
  OrganizationContactPoint,
  OrganizationPostalAddress,
  ArticleSchema,
  FaqPageSchema,
  ProductSchema,
  OfferSchema,
  OfferData,
  LlmsTxtConfig,
  LlmsTxtSection,
  LlmsTxtEntry,
  AgentCard,
  AgentCardConfig,
  EnabledAgentCardConfig,
  DisabledAgentCardConfig,
  AgentCardInterface,
  AgentCardProvider,
  AgentCardCapabilities,
  AgentCardExtension,
  AgentCardSecurityScheme,
  AgentCardSecurityRequirement,
  AgentCardSkill,
  AgentCardSignature,
  LlmsFullTxtConfig,
  ResolvedLlmsTxtEntry,
  ResolvedLlmsTxtSection,
  MarkdownPagesConfig,
  ContentSignalDirective,
  ContentSignalHeadersConfig,
  AiCrawlersConfig,
  CrawlerDirective,
  PageConfig,
  ValidationResult,
  ValidationSeverity,
} from './types.js';
export type {
  AnalysisStatus,
  BlockedKind,
  BonusSummary,
  CheckAvailability,
  CheckBucket,
  CheckChallenge,
  CheckClientSentence,
  CheckDefinition,
  CheckPlatformFixes,
  CheckResult,
  CheckStatus,
  CheckTier,
  ClientSummaryOptions,
  EvaluateOptions,
  EvidenceResourceKey,
  FetchSummary,
  GainContext,
  Grade,
  NotApplicableCheck,
  RemoteResource,
  ReportComparison,
  ResourceOutcome,
  ScoreRange,
  ScoreReport,
  ScoredCheck,
  SiteEvaluation,
  SiteEvidence,
  SitePlatform,
  SurfaceDetection,
  SurfaceId,
  TierSummary,
} from './score/index.js';
export {
  collectSchemasForPage,
  filterJsonLdByExistingTypes,
  findExistingJsonLdTypes,
  hasExistingJsonLdScripts,
  extractJsonLdScriptContents,
  injectHeadContent,
  injectJsonLdTags,
  isHtmlDocument,
  markdownFileNameFromHtmlFile,
  isMarkdownPageExcluded,
  markdownHrefForPagePath,
  matchesPage,
  normalizePagePath,
} from './html.js';
export { hasMarkdownAlternateLink } from './alternate-links.js';
export {
  A2A_AGENT_CARD_PATH,
  A2A_AGENT_CARD_FILE_NAME,
  buildAgentCard,
  generateAgentCard,
} from './generators/agent-card.js';
export {
  serializeJsonLd,
  generateJsonLdTags,
} from './generators/json-ld.js';
export {
  generatePageMarkdown,
  generateMarkdownAlternateLink,
  isPageTooLong,
  missingMirrorWarning,
  resolveMarkdownCanonicalUrl,
} from './generators/markdown.js';
export {
  buildAbsoluteMarkdownUrl,
  countInlinedLlmsFullEntries,
  generateLlmsTxt,
  generateLlmsFullTxt,
  generateLlmsTxtDiscoveryLink,
  getSiteBasePath,
  hasLlmsTxtDiscoveryLink,
  resolveLlmsTxtSections,
} from './generators/llms-txt.js';
export {
  generateCrawlerRules,
  generateContentSignalRobotsBlock,
  patchRobotsTxt,
  findBlockedCrawlers,
} from './generators/robots-txt.js';
export {
  generateContentSignalHeaderValue,
  generateContentSignalHeaders,
  generateMarkdownCanonicalHeaders,
  mirrorPathIssue,
  mirrorPathWarning,
  patchHeadersFile,
  patchMarkdownCanonicalHeaders,
} from './generators/headers.js';
export type { MarkdownCanonicalHeaderEntry, MirrorPathIssue } from './generators/headers.js';
export { findMirrorOwners, mirrorOwnerWarning } from './generators/mirror-owners.js';
export type { MirrorFile } from './generators/mirror-owners.js';
export {
  buildWebSite,
  buildOrganization,
  buildArticle,
  buildFaqPage,
  buildProduct,
  buildOffer,
  presetToJsonLd,
} from './presets/index.js';
export {
  validateAgentCard,
  validateAgentCardConfig,
  validateAgentCardJson,
} from './validation/agent-card.js';
export {
  validateSchema,
  validateExistingJsonLd,
  validateJsonLdNode,
} from './validation/schema.js';
export { validateRobotsTxt } from './validation/robots.js';
export { validateLlmsTxt } from './validation/llms-txt.js';
export { validateHtmlContent } from './validation/html.js';
export {
  validateMarkdownAlternateLink,
  validateMarkdownContent,
  validateLlmsTxtMarkdownCoverage,
} from './validation/markdown.js';
export { printReport } from './validation/reporter.js';
export { sanitizeForTerminal } from './terminal.js';
export {
  AI_SEARCH_AGENTS,
  BASELINE_JSONLD_TYPES,
  BONUS_CAP,
  BONUS_PER_SIGNAL,
  CHALLENGE_HEADERS,
  CHALLENGE_MARKERS,
  CHALLENGE_MARKERS_NON_2XX,
  CHALLENGE_STATUSES,
  GRADE_BANDS,
  GRADE_LABELS,
  IDENTITY_TYPES,
  INJECTION_PATTERNS,
  NOT_FOUND_PROBE_ACCEPT,
  NOT_FOUND_PROBE_PATH,
  POOLS,
  SCORE_CATALOG,
  SCORE_CATALOG_VERSION,
  SCORE_FORMULA_VERSION,
  TRAINING_CRAWLERS,
  classifyResource,
  clientSentenceFor,
  compareReports,
  detectPlatform,
  detectSurfaces,
  estimatedGain,
  evaluateSiteChecks,
  fixActionFor,
  getCheckDefinition,
  gradeFor,
  platformFixesApply,
  rankTopFixes,
  renderClientSummary,
  reportsComparable,
  scoreChecks,
  scoreRange,
} from './score/index.js';
// The linear tag tokenizer the score engine uses, shared with @agentmarkup/audit's
// client-discovery link extraction so it needs no whole-document regex.
export { tokenizeTags } from './score/html-lite.js';
export type { TagToken } from './score/html-lite.js';
