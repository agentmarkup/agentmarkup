/**
 * Guarded fetch used by every audit probe. Before each request, on every
 * redirect hop, it refuses non-http(s) URLs, ports other than 80/443, reserved
 * host names, literal addresses outside globally routable unicast space, and
 * host names for which the system resolver returns such an address or no
 * answer.
 *
 * It does not pin the connection: the transport resolves the name again, so a
 * DNS answer that changes between the check and the connect (DNS rebinding) is
 * not caught, and behind an HTTP proxy the proxy resolves the name. Do not rely
 * on it as the only barrier in front of a private network: a hosted or
 * multi-tenant use needs a transport that connects to the checked address.
 */
import { lookup as dnsLookup } from 'node:dns/promises';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The delay to hand to `setTimeout`: above 2^31-1 ms (24.8 days) Node fires the
 * timer after 1 ms, which would turn a very long timeout into the shortest one.
 */
export function timerDelay(ms: number): number {
  return Math.min(ms, MAX_TIMER_MS);
}

export interface FetchOptions {
  userAgent: string;
  /** Limit for the whole call: address checks, every redirect hop and the body. */
  timeoutMs?: number;
  maxBytes?: number;
  /** Read and return the response body (default true). */
  readBody?: boolean;
  /** Resolves each hop's host name for the address check; defaults to `systemResolver`. */
  resolveHost?: HostResolver;
  /** Ends the call early with the error `deadline-exceeded`, e.g. the deadline of a run. */
  signal?: AbortSignal;
}

/** `FetchResult.error` for a host name that resolves to an address that is not public. */
export const NON_PUBLIC_HOST_ERROR = 'host-resolves-to-non-public-address';

/** Every address a host name resolves to. A rejection or an empty list refuses the host. */
export type HostResolver = (
  hostname: string
) => Promise<ReadonlyArray<{ address: string; family?: number }>>;

/**
 * The lookup Node's `fetch` makes (`getaddrinfo`, so hosts file and search
 * domains included), with every A and AAAA address instead of the first one.
 */
export const systemResolver: HostResolver = (hostname) => dnsLookup(hostname, { all: true });

export interface FetchResult {
  requestedUrl: string;
  finalUrl: string;
  status: number | null;
  ok: boolean;
  headers: Record<string, string>;
  body: string | null;
  bodyBytes: number;
  redirects: number;
  blocked: boolean;
  error?: string;
}

export function parseIpv4(value: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.some((octet) => octet > 255) ? null : octets;
}

/** Special-purpose IPv4 space (IANA registry): nothing here is a public website. */
function isBlockedIpv4(octets: number[]): boolean {
  const [first, second, third] = octets;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) || // CGNAT
    (first === 169 && second === 254) || // link-local
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0 && third === 0) || // protocol assignments
    (first === 192 && second === 0 && third === 2) || // documentation
    (first === 192 && second === 88 && third === 99) || // 6to4 relay anycast
    (first === 198 && (second === 18 || second === 19)) || // benchmarking
    (first === 198 && second === 51 && third === 100) || // documentation
    (first === 203 && second === 0 && third === 113) || // documentation
    first >= 224 // multicast, reserved, broadcast
  );
}

export function parseIpv6(value: string): number[] | null {
  if (!value.includes(':')) return null;

  let head = value;
  const embedded: number[] = [];
  const lastColon = value.lastIndexOf(':');
  const suffix = value.slice(lastColon + 1);
  if (suffix.includes('.')) {
    const v4 = parseIpv4(suffix);
    if (!v4) return null;
    embedded.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
    head = value.slice(0, lastColon);
  }

  const halves = head.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] =>
    part === ''
      ? []
      : part
          .split(':')
          .map((group) =>
            /^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN
          );

  const left = parseGroups(halves[0]);
  const right = halves.length === 2 ? parseGroups(halves[1]) : null;

  let groups: number[];
  if (right === null) {
    groups = [...left, ...embedded];
  } else {
    const known = left.length + right.length + embedded.length;
    const missing = 8 - known;
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill(0), ...right, ...embedded];
  }

  if (groups.length !== 8 || groups.some((group) => Number.isNaN(group))) {
    return null;
  }
  return groups;
}

/**
 * An allowlist: only global unicast (`2000::/3`) minus its special-purpose
 * blocks passes, so `::1`, `fc00::/7`, `fe80::/10`, multicast and any space
 * assigned later are refused without being named. Two prefixes carry an IPv4
 * address and take its verdict: IPv4-mapped, and the NAT64 well-known prefix,
 * which is how every IPv4-only public site resolves on an IPv6-only network.
 */
function isBlockedIpv6(groups: number[]): boolean {
  const [first, second] = groups;
  const mapped =
    groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  const nat64 =
    first === 0x64 &&
    second === 0xff9b &&
    groups.slice(2, 6).every((group) => group === 0);
  if (mapped || nat64) {
    return isBlockedIpv4([
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ]);
  }
  return (
    (first & 0xe000) !== 0x2000 ||
    (first === 0x2001 && second < 0x200) || // 2001::/23: Teredo, protocol assignments
    (first === 0x2001 && second === 0xdb8) || // documentation
    first === 0x2002 || // 6to4
    (first === 0x3fff && second < 0x1000) // documentation, 3fff::/20
  );
}

/** Lowercase, without the trailing dots that name the DNS root (`localhost.`). */
export function normalizeHostname(hostname: string): string {
  let end = hostname.length;
  while (end > 0 && hostname[end - 1] === '.') end -= 1;
  return hostname.slice(0, end).toLowerCase();
}

/** Names reserved for the local machine or a private network, subdomains included. */
const LOCAL_NAMES = ['localhost', 'local', 'internal', 'home.arpa'];

/** The verdict on the text of a URL's hostname alone; no name is resolved. */
export function isBlockedHostname(hostname: string): boolean {
  const name = normalizeHostname(hostname);
  if (name === '') return true;
  if (LOCAL_NAMES.some((local) => name === local || name.endsWith(`.${local}`))) {
    return true;
  }
  const ipv4 = parseIpv4(name);
  if (ipv4) return isBlockedIpv4(ipv4);
  if (name.startsWith('[') || name.includes(':')) {
    const ipv6 = parseIpv6(name.replace(/^\[|\]$/g, ''));
    return ipv6 === null || isBlockedIpv6(ipv6);
  }
  return false;
}

/**
 * The verdict on an address as a resolver returns it. Anything that does not
 * parse is blocked. `URL` rewrites the textual IPv6 forms (`::127.0.0.1`) to
 * plain groups first.
 */
export function isBlockedAddress(address: string): boolean {
  if (typeof address !== 'string') return true;
  const value = address.trim().toLowerCase();
  if (!value.includes(':')) {
    const ipv4 = parseIpv4(value);
    return ipv4 === null || isBlockedIpv4(ipv4);
  }
  const [unzoned] = value.split('%');
  if (!/^[0-9a-f:.]+$/.test(unzoned)) return true;
  try {
    const ipv6 = parseIpv6(new URL(`http://[${unzoned}]/`).hostname.slice(1, -1));
    return ipv6 === null || isBlockedIpv6(ipv6);
  } catch {
    return true;
  }
}

/**
 * http(s) only, no blocked hostname, and no port other than 80/443. `URL`
 * elides a default port, so `url.port` is empty for `http://host:80/` and
 * `https://host:443/`. Text only: `checkHopTarget` also looks at what the
 * hostname resolves to.
 */
export function isFetchableUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (isBlockedHostname(url.hostname)) return false;
  return url.port === '' || url.port === '80' || url.port === '443';
}

/** Settles like `promise`, or rejects with an `AbortError` once `signal` aborts. */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const error = new Error('This operation was aborted');
      error.name = 'AbortError';
      reject(error);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * The check that runs directly before each request: the text rules, then every
 * address the hostname resolves to. One blocked address refuses the host, and
 * so does a resolver that fails or returns nothing. The name goes to the
 * resolver exactly as the transport will ask for it (trailing dot kept), and no
 * verdict is cached. Literal addresses are judged by the text rules alone,
 * because the transport makes no lookup for them. Rejects with an `AbortError`
 * when `signal` aborts first: a system lookup cannot be cancelled.
 */
export async function checkHopTarget(
  url: URL,
  resolveHost: HostResolver,
  signal: AbortSignal
): Promise<'ok' | 'blocked' | 'blocked-address' | 'dns-error'> {
  if (!isFetchableUrl(url)) return 'blocked';
  const { hostname } = url;
  if (hostname.startsWith('[') || parseIpv4(hostname)) return 'ok';
  let addresses: Awaited<ReturnType<HostResolver>>;
  try {
    addresses = await raceAbort((async () => resolveHost(hostname))(), signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return 'dns-error';
  }
  if (!Array.isArray(addresses) || addresses.length === 0) return 'dns-error';
  return addresses.some((entry) => isBlockedAddress(entry?.address)) ? 'blocked-address' : 'ok';
}

async function readBounded(
  response: Response,
  maxBytes: number
): Promise<{ text: string; bytes: number }> {
  if (!response.body) {
    const text = await response.text();
    return { text: text.slice(0, maxBytes), bytes: Buffer.byteLength(text) };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let kept = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (kept < maxBytes) {
      const room = maxBytes - kept;
      const slice = value.byteLength <= room ? value : value.slice(0, room);
      chunks.push(slice);
      kept += slice.byteLength;
    }
    if (total >= maxBytes) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  const buffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return { text: buffer.toString('utf8'), bytes: total };
}

/**
 * Releases a body nobody reads. Raced against `signal` because a stream's
 * `cancel()` may never settle, and that wait must end with the timeout too.
 */
function discardBody(response: Response, signal: AbortSignal): Promise<void> {
  const cancelled = Promise.resolve(response.body?.cancel()).catch(() => undefined);
  return raceAbort(cancelled, signal);
}

/**
 * Fetch a URL with a spoofed user-agent, manual redirects re-checked per hop
 * (see the file header for what the check covers), one timeout for the whole
 * call, and a size bound.
 */
export async function safeFetch(
  targetUrl: string,
  options: FetchOptions
): Promise<FetchResult> {
  const base: FetchResult = {
    requestedUrl: targetUrl,
    finalUrl: targetUrl,
    status: null,
    ok: false,
    headers: {},
    body: null,
    bodyBytes: 0,
    redirects: 0,
    blocked: false,
  };

  let currentUrl: string;
  try {
    currentUrl = new URL(targetUrl).toString();
  } catch {
    return { ...base, error: 'invalid-url' };
  }

  const outer = options.signal;
  if (outer?.aborted) return { ...base, error: 'deadline-exceeded' };
  // The abort reason is the error the result reports.
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort('timeout'),
    timerDelay(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  );
  const onOuterAbort = () => controller.abort('deadline-exceeded');
  outer?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    return await followRedirects(currentUrl, base, options, controller.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  }
}

/** The hops of one `safeFetch` call. `signal` ends every wait, also in a transport that ignores it. */
async function followRedirects(
  startUrl: string,
  base: FetchResult,
  options: FetchOptions,
  signal: AbortSignal
): Promise<FetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const readBody = options.readBody ?? true;
  const resolveHost = options.resolveHost ?? systemResolver;

  let currentUrl = startUrl;
  // The redirect answer that led to the current hop: a refused hop reports it.
  let redirect: Pick<FetchResult, 'finalUrl' | 'status' | 'headers' | 'redirects'> | null = null;

  for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
    try {
      const verdict = await checkHopTarget(new URL(currentUrl), resolveHost, signal);
      if (verdict === 'blocked') {
        return { ...base, ...redirect, blocked: true, error: 'blocked-by-ssrf-rules' };
      }
      if (verdict === 'blocked-address') {
        return { ...base, ...redirect, blocked: true, error: NON_PUBLIC_HOST_ERROR };
      }
      if (verdict === 'dns-error') {
        return { ...base, finalUrl: currentUrl, redirects: hop, error: 'network-error' };
      }
      const request = fetch(currentUrl, {
        redirect: 'manual',
        signal,
        headers: {
          'user-agent': options.userAgent,
          accept:
            'text/html,text/plain,application/xml,application/json;q=0.9,*/*;q=0.1',
        },
      });
      const response = await raceAbort(request, signal);

      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return {
            ...base,
            finalUrl: currentUrl,
            status: response.status,
            headers,
            redirects: hop,
            error: 'redirect-without-location',
          };
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          return {
            ...base,
            finalUrl: currentUrl,
            status: response.status,
            headers,
            redirects: hop,
            error: 'invalid-redirect-target',
          };
        }
        // Also covers the last hop, whose target never reaches the check above.
        if (!isFetchableUrl(nextUrl)) {
          return {
            ...base,
            finalUrl: nextUrl.toString(),
            status: response.status,
            headers,
            redirects: hop,
            blocked: true,
            error: 'blocked-by-ssrf-rules',
          };
        }
        await discardBody(response, signal);
        currentUrl = nextUrl.toString();
        redirect = { finalUrl: currentUrl, status: response.status, headers, redirects: hop };
        continue;
      }

      let body: string | null = null;
      let bodyBytes = 0;
      if (readBody) {
        const read = await raceAbort(readBounded(response, maxBytes), signal);
        body = read.text;
        bodyBytes = read.bytes;
      } else {
        await discardBody(response, signal);
      }

      return {
        requestedUrl: base.requestedUrl,
        finalUrl: currentUrl,
        status: response.status,
        ok: response.ok,
        headers,
        body,
        bodyBytes,
        redirects: hop,
        blocked: false,
      };
    } catch {
      return {
        ...base,
        finalUrl: currentUrl,
        redirects: hop,
        error: signal.aborted ? String(signal.reason) : 'network-error',
      };
    }
  }

  return { ...base, finalUrl: currentUrl, error: 'too-many-redirects' };
}
