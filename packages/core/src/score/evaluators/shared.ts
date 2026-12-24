// Shared evaluation context and result helpers for the per-check evaluators.
import {
  HOST_REFUSAL_ERRORS,
  classifyResource,
  findChallengeMarker,
  isHtmlBody,
  isMarkdownResource,
  isTextResource,
  readEvaluatedBody,
} from '../evidence.js';
import {
  collectAnchors,
  collectControls,
  collectFields,
  extractBodyText,
  extractHead,
  headingSequence,
  parseJsonLd,
  type AnchorEntry,
  type ControlSummary,
  type FieldSummary,
  type HeadingEntry,
  type JsonLdSummary,
} from '../html-lite.js';
import { roundTo } from '../formula.js';
import type {
  CheckChallenge,
  CheckResult,
  CheckStatus,
  CheckTier,
  EvidenceResourceKey,
  RemoteResource,
  ResourceOutcome,
  SiteEvidence,
} from '../types.js';

export const MAX_EVIDENCE_CHARS = 600;

/**
 * Evidence strings carry counts, ids, URLs, attribute and header values only. They
 * can hold control characters from the page: whatever prints one to a terminal
 * passes it through `sanitizeForTerminal` first.
 */
export function evidenceText(parts: Array<string | null | undefined>): string {
  const joined = parts.filter((part): part is string => Boolean(part && part.trim())).join('; ');
  const cleaned = joined.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.length > MAX_EVIDENCE_CHARS ? `${cleaned.slice(0, MAX_EVIDENCE_CHARS - 3)}...` : cleaned;
}

export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

/**
 * A fetched resource with its classification and the capped body. The cap is applied
 * once, here: `resource` is a copy whose body is cut at 1,048,576 characters, and every
 * derived value (classification, text/markdown/HTML detection, frontmatter, parsed
 * HTML) reads that copy, so no evaluator can see past the cap. The truncation note is
 * attached centrally to every check that reads a truncated resource (evaluate.ts).
 */
export class ResourceView {
  readonly resource: RemoteResource | null;
  readonly outcome: ResourceOutcome;
  readonly body: string;
  readonly truncated: boolean;

  constructor(resource: RemoteResource | null | undefined) {
    const evaluated = readEvaluatedBody(resource);
    this.truncated = evaluated.truncated;
    this.body = evaluated.text;
    this.resource = resource ? (evaluated.truncated ? { ...resource, body: evaluated.text } : resource) : null;
    this.outcome = classifyResource(this.resource);
  }

  get status(): number {
    return this.resource?.status ?? 0;
  }

  get contentType(): string {
    return (this.resource?.contentType ?? '').toLowerCase();
  }

  get mediaType(): string {
    return this.contentType.split(';')[0].trim() || 'no content-type';
  }

  get finalUrl(): string | null {
    return this.resource?.finalUrl || this.resource?.requestedUrl || null;
  }

  get ok(): boolean {
    return this.outcome === 'ok';
  }

  get unverified(): boolean {
    return this.outcome === 'unverified';
  }

  get absent(): boolean {
    return this.outcome === 'absent';
  }

  get isText(): boolean {
    return isTextResource(this.resource);
  }

  get isMarkdown(): boolean {
    return isMarkdownResource(this.resource);
  }

  get isHtml(): boolean {
    return this.ok && (this.contentType.includes('text/html') || isHtmlBody(this.body));
  }

  header(name: string): string | null {
    const headers = this.resource?.headers;
    if (!headers) {
      return null;
    }
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === name && typeof value === 'string') {
        return value;
      }
    }
    return null;
  }

  get hasHeaders(): boolean {
    return Boolean(this.resource?.headers);
  }

  /** `not fetched (reason)` when the collector did not send the request (spent budget, refused host), else null. */
  notFetchedState(): string | null {
    const error = this.resource?.error ?? '';
    if (this.resource?.skipped) {
      return `not fetched (${/\btime budget\b/i.test(error) ? 'time' : 'request'} budget exhausted)`;
    }
    return HOST_REFUSAL_ERRORS.includes(error) ? `not fetched (${error.replace(/\.$/, '')})` : null;
  }

  /** Short description of why a resource is not usable, for evidence strings. */
  describeState(): string {
    const resource = this.resource;
    if (!resource) {
      return 'not requested';
    }
    if (this.outcome === 'unverified') {
      const notFetched = this.notFetchedState();
      if (notFetched) {
        return notFetched;
      }
      if (resource.error) {
        return `could not be verified in time (${resource.error.replace(/\.$/, '')})`;
      }
      if (resource.status > 0 && resource.status < 300) {
        return `HTTP ${resource.status} with no readable body`;
      }
      // A completed answer (429 or 5xx without challenge markers): it answered, so
      // never say "in time".
      if (resource.status > 0) {
        return `answered HTTP ${resource.status} without a usable page`;
      }
      return `could not be verified in time (HTTP ${resource.status})`;
    }
    return `HTTP ${resource.status} ${this.mediaType}`;
  }

  /** The marker reach.bot-detection reads, when this resource answered a challenge page. */
  get challengeMarker(): string | null {
    return this.outcome === 'challenge' && this.resource ? findChallengeMarker(this.resource) : null;
  }

  /** `HTTP 403 with a bot challenge (cf-mitigated: challenge)`, or null without a challenge. */
  challengeState(): string | null {
    const marker = this.challengeMarker;
    return marker ? `HTTP ${this.status} with a bot challenge (${marker})` : null;
  }

  /** The challenge note for a check this resource decided, or undefined without a challenge. */
  challengeNote(resource: EvidenceResourceKey): CheckChallenge | undefined {
    const marker = this.challengeMarker;
    return marker ? { resource, url: this.finalUrl, status: this.status, marker } : undefined;
  }
}

/** Lazily parsed HTML page (homepage or sample page). */
export class PageView extends ResourceView {
  private textCache: string | null = null;
  private headCache: string | null = null;
  private headingsCache: HeadingEntry[] | null = null;
  private jsonLdCache: JsonLdSummary | null = null;
  private controlsCache: ControlSummary | null = null;
  private fieldsCache: FieldSummary | null = null;
  private anchorsCache: AnchorEntry[] | null = null;

  get text(): string {
    if (this.textCache === null) {
      this.textCache = extractBodyText(this.body);
    }
    return this.textCache;
  }

  get head(): string {
    if (this.headCache === null) {
      this.headCache = extractHead(this.body);
    }
    return this.headCache;
  }

  get headings(): HeadingEntry[] {
    if (this.headingsCache === null) {
      this.headingsCache = headingSequence(this.body);
    }
    return this.headingsCache;
  }

  get jsonLd(): JsonLdSummary {
    if (this.jsonLdCache === null) {
      this.jsonLdCache = parseJsonLd(this.body);
    }
    return this.jsonLdCache;
  }

  get controls(): ControlSummary {
    if (this.controlsCache === null) {
      this.controlsCache = collectControls(this.body);
    }
    return this.controlsCache;
  }

  get fields(): FieldSummary {
    if (this.fieldsCache === null) {
      this.fieldsCache = collectFields(this.body);
    }
    return this.fieldsCache;
  }

  anchors(baseUrl: string): AnchorEntry[] {
    if (this.anchorsCache === null) {
      this.anchorsCache = collectAnchors(this.body, baseUrl);
    }
    return this.anchorsCache;
  }
}

export interface EvaluationContext {
  evidence: SiteEvidence;
  /** ISO timestamp used for freshness rules. */
  now: string;
  nowMs: number;
  /** Origin of the final homepage URL (never the requested URL). */
  origin: string;
  homepageUrl: string;
  homepage: PageView;
  sample: PageView;
  llms: ResourceView;
  robots: ResourceView;
  sitemap: ResourceView;
  probe: ResourceView;
  homepageMarkdown: ResourceView;
  sampleMarkdown: ResourceView;
  /** Results of checks evaluated earlier in catalog order. */
  results: Map<string, CheckResult>;
}

export interface EvaluatorOutput {
  fraction?: number | null;
  status?: Extract<CheckStatus, 'na' | 'unverified'>;
  reason?: string;
  evidence: string;
  resources: EvidenceResourceKey[];
  challenge?: CheckChallenge;
  sentenceVariant?: string;
}

/** Extra result fields a scored output may carry (see `CheckResult`). */
export type ScoredExtras = Pick<EvaluatorOutput, 'challenge' | 'sentenceVariant'>;

export type Evaluator = (context: EvaluationContext) => EvaluatorOutput;

export interface EvaluatorEntry {
  run: Evaluator;
  /** True when the check reads the homepage body; `na` when the homepage is blocked. */
  needsHomepage: boolean;
}

export function scored(
  fraction: number,
  evidence: string,
  resources: EvidenceResourceKey[],
  extras: ScoredExtras = {}
): EvaluatorOutput {
  const output: EvaluatorOutput = { fraction: roundTo(Math.min(1, Math.max(0, fraction)), 3), evidence, resources };
  if (extras.challenge) output.challenge = extras.challenge;
  if (extras.sentenceVariant) output.sentenceVariant = extras.sentenceVariant;
  return output;
}

export function notApplicable(
  reason: string,
  evidence: string,
  resources: EvidenceResourceKey[]
): EvaluatorOutput {
  return { status: 'na', reason, evidence, resources };
}

export function unverified(
  reason: string,
  evidence: string,
  resources: EvidenceResourceKey[]
): EvaluatorOutput {
  return { status: 'unverified', reason, evidence, resources };
}

export function toCheckResult(id: string, tier: CheckTier, output: EvaluatorOutput): CheckResult {
  const evidence = evidenceText([output.evidence]);
  if (output.status === 'na' || output.status === 'unverified') {
    return {
      id,
      tier,
      status: output.status,
      fraction: null,
      evidence,
      reason: output.reason ?? output.status,
      resources: output.resources,
    };
  }
  const fraction = output.fraction ?? 0;
  const status: CheckStatus = fraction >= 1 ? 'pass' : fraction <= 0 ? 'fail' : 'partial';
  const result: CheckResult = {
    id,
    tier,
    status,
    fraction: fraction >= 1 ? 1 : fraction <= 0 ? 0 : fraction,
    evidence,
    resources: output.resources,
  };
  if (output.challenge) result.challenge = output.challenge;
  if (output.sentenceVariant) result.sentenceVariant = output.sentenceVariant;
  return result;
}

/** `about N tokens` at 4 characters per token. */
export function tokenEstimate(chars: number): string {
  return `about ${formatCount(Math.round(chars / 4))} tokens at 4 chars per token`;
}

export function sampleState(context: EvaluationContext): string {
  const sample = context.sample;
  if (sample.absent) {
    return 'no sample page (no same-origin link on the homepage)';
  }
  if (sample.unverified) {
    return `sample page ${sample.finalUrl ?? ''} ${sample.describeState()}`.trim();
  }
  if (!sample.ok) {
    return `sample page ${sample.finalUrl ?? ''} answered HTTP ${sample.status}`;
  }
  if (!sample.isHtml) {
    return `sample page ${sample.finalUrl ?? ''} is not HTML (${sample.mediaType})`;
  }
  return `sample page ${sample.finalUrl ?? ''}`;
}

/** Sample page usable as an HTML page for content rules. */
export function sampleUsable(context: EvaluationContext): boolean {
  return context.sample.ok && context.sample.isHtml;
}
