export interface PageFaqItem {
  question: string;
  answer: string;
}

export const homeFaqs: PageFaqItem[] = [
  {
    question: 'What does agentmarkup actually do?',
    answer: 'It checks whether AI systems can find, understand, and access your website, then gives you clear next steps. Developers can also use AgentMarkup packages to improve machine-readable website output.',
  },
  {
    question: 'Does this improve my search rankings?',
    answer: 'Structured data can support richer search results, but AgentMarkup does not promise rankings or traffic. It helps make your website easier for people, search engines, and AI systems to read.',
  },
  {
    question: 'Is llms.txt a standard?',
    answer: 'It is a proposal from llmstxt.org, not an official standard. The website checks and structured-data features remain useful without it.',
  },
  {
    question: 'Is the config the same for Next.js, Vite, Astro, and Nuxt?',
    answer: 'The shared AgentMarkupConfig object is the same across all adapters. The integration point changes: Next.js uses withAgentmarkup, Vite uses plugins, Astro uses integrations, and Nuxt uses the agentmarkup key. The same config also drives the CLI.',
  },
  {
    question: 'What is @agentmarkup/core for?',
    answer: 'The core package contains the generators and validators without any framework binding. Use it for a custom build script, prerender pipeline, or a route that needs direct integration instead of an adapter-owned build step.',
  },
  {
    question: 'Does @agentmarkup/next handle fully dynamic SSR routes automatically?',
    answer: 'No. The Next adapter is strongest where Next emits build-time HTML. For fully dynamic SSR routes with no build-time HTML file, use the re-exported @agentmarkup/core helpers directly in the route.',
  },
  {
    question: 'Does it add any runtime JavaScript?',
    answer: 'No browser runtime is added by AgentMarkup. The adapters run during build or post-build processing and output static files or server header rules.',
  },
  {
    question: 'Do I need markdown mirrors on every page?',
    answer: 'No. They are most useful when raw HTML is thin, noisy, or heavily client-rendered. If pages already serve substantial HTML, keep HTML as the primary fetch target.',
  },
  {
    question: 'Can I use my own JSON-LD schemas instead of presets?',
    answer: 'Yes. Pass any object with an @type field. AgentMarkup adds the @context, escapes the output for XSS safety, and validates that the @type is present.',
  },
  {
    question: 'Will this break my existing robots.txt?',
    answer: 'No. The plugin updates only its marked section and leaves your existing rules intact.',
  },
];

export const checkerFaqs: PageFaqItem[] = [
  {
    question: 'What does the website checker inspect?',
    answer: 'It reads your public homepage and one internal page, their markdown mirrors, llms.txt, robots.txt, the sitemap and a path that cannot exist, then scores bot detection, readable HTML, document structure and labelling, redirect and 404 hygiene, canonical and language metadata, JSON-LD identity, trust pages, llms.txt guidance, and robots.txt access for AI search and agent user agents.',
  },
  {
    question: 'Does the checker change or install anything on my website?',
    answer: 'No. It only makes read-only requests to public URLs. It does not log in, edit a page, install a package, or crawl your entire website.',
  },
  {
    question: 'Is this the same as the security scan?',
    answer: 'No. The website checker focuses on whether machines can find, understand, and access your content. The security scan focuses on public safety signals such as HTTPS, response headers, cookie flags, mixed content, security.txt, and public DNS records.',
  },
  {
    question: 'How is the score computed?',
    answer: 'From a published formula, not a hidden weighting. Required checks share the largest pool at even weight, recommended checks share a smaller pool, bonus signals add a capped extra and never subtract, and a check whose evidence did not arrive in time is left out of the score instead of lowering the number. Every point is traceable to a check you can see, each finding keeps its evidence and a practical next step, and the full method is published at agentmarkup.dev/score/.',
  },
];

export const securityScanFaqs: PageFaqItem[] = [
  {
    question: 'What does the passive security scan check?',
    answer: 'It checks public HTTPS and HSTS behavior, security response headers, cookie flags, mixed content, Subresource Integrity, security.txt, and public SPF, DMARC, and DNSSEC records.',
  },
  {
    question: 'Is this a penetration test or vulnerability scan?',
    answer: 'No. It uses ordinary read-only web and DNS requests. It does not scan ports, enumerate private paths, send attack payloads, authenticate, fuzz inputs, or certify that a website is secure or insecure.',
  },
  {
    question: 'Can I scan any website?',
    answer: 'Only scan a website you own or are authorized to assess. The authorization checkbox is required before the scan runs.',
  },
  {
    question: 'How is this different from the website checker?',
    answer: 'The security scan reviews public safety signals. The website checker reviews machine readability, structured information, discovery files, and AI crawler access. They answer different questions and do not share findings.',
  },
];

export const llmsTxtFaqs: PageFaqItem[] = [
  { question: 'Do AI models actually read llms.txt?', answer: 'Some AI systems like Perplexity have started checking for llms.txt. The format is still early, but the cost of generating it is near zero and it provides a clean machine-readable overview of your site.' },
  { question: 'Can I have both llms.txt and llms-full.txt?', answer: 'Yes. llms.txt is the summary. llms-full.txt is optional expanded context. agentmarkup can generate both, and when markdown mirrors are enabled it inlines the same-site mirror content into llms-full.txt automatically.' },
  { question: 'What happens if I do not configure llmsTxt?', answer: 'No llms.txt file is generated. The other features (JSON-LD, markdown mirrors, robots.txt, optional headers, and validation) still work independently. You can enable features selectively.' },
];

export const jsonLdFaqs: PageFaqItem[] = [
  { question: 'Do I need JSON-LD if I already have meta tags?', answer: 'Yes. Meta tags (title, description) help search engines understand a single page. JSON-LD tells them what kind of thing the page represents (a product, an article, an FAQ) with structured fields they can use for rich results.' },
  { question: 'Can I add multiple schemas to one page?', answer: 'Yes. Use the pages config to add multiple schemas per path. Each schema generates its own <script type="application/ld+json"> tag. Global schemas are also added to every page.' },
  { question: 'What if I need a schema type that is not a preset?', answer: 'Pass any object with an @type field. agentmarkup will add @context automatically and serialize it safely. Presets just save you from remembering required fields.' },
];

export const aiCrawlersFaqs: PageFaqItem[] = [
  { question: 'Does blocking an AI crawler actually work?', answer: 'Most major AI companies (OpenAI, Anthropic, Google) have committed to respecting robots.txt directives for their crawlers. Compliance is voluntary but widely honored. Smaller or unknown crawlers may not comply.' },
  { question: 'What is the difference between GPTBot and ChatGPT-User?', answer: 'GPTBot crawls pages for training data. ChatGPT-User is used when a ChatGPT user asks the model to browse a specific URL. They are separate user agents with separate purposes. agentmarkup supports both.' },
  { question: 'Can I add custom crawler names?', answer: 'Yes. The aiCrawlers config accepts any string as a key, not just the built-in names. This lets you add rules for new or niche crawlers as they appear.' },
];

export const installFaqs: PageFaqItem[] = [
  { question: 'Which agentmarkup package should I install?', answer: 'Install the one that owns your final HTML: @agentmarkup/vite, @agentmarkup/astro, @agentmarkup/next or @agentmarkup/nuxt for those frameworks, @agentmarkup/cli for any other directory of built HTML, and @agentmarkup/core for a custom post-build script.' },
  { question: 'Can I use agentmarkup without a package.json?', answer: 'Yes. From the parent of the folder you publish, run npx @agentmarkup/cli init ./site --site https://example.com, then npx @agentmarkup/cli generate, then npx @agentmarkup/cli check ./site.' },
  { question: 'Will it overwrite my existing llms.txt or robots.txt?', answer: 'No, not by default. A curated llms.txt is kept, and in robots.txt agentmarkup manages its own marked block while leaving your matching crawler rules in place. Set llmsTxt.replaceExisting to regenerate llms.txt.' },
];

export const auditFaqs: PageFaqItem[] = [
  { question: 'Does a 403 for GPTBot mean my site blocks AI?', answer: "Not necessarily. The audit spoofs the user-agent from a generic IP, so a 403 can be a user-agent WAF rule (which does block the real bot) or IP allowlisting (where the verified bot, from the vendor's published IP ranges, is fine). The audit reports this as a warning with both explanations, not as a definitive block." },
  { question: 'Is it safe to point at any URL?', answer: 'Requests go through a guarded fetch. Before every request, including each redirect hop, it refuses anything that is not http(s) on port 80 or 443, the names localhost, .localhost, .local, .internal and home.arpa, literal loopback, private, link-local, CGNAT, multicast, reserved and documentation addresses in IPv4 and in their IPv6 forms, and any hostname that the system resolver maps to one of those addresses or cannot resolve. Responses are size- and time-bounded. This is a check before the connection, not a pinned connection. The name is resolved again when the request is sent, so a DNS server that changes its answer between the two lookups (DNS rebinding) can still steer a request to a private address, and behind an HTTP proxy the proxy resolves the name. If you run the audit where private services are reachable and the URLs are untrusted, isolate it at the network level.' },
  { question: 'How is this different from the website checker?', answer: 'The checker starts at the site root and identifies itself on requests. @agentmarkup/audit checks the URL you supply with browser and crawler user agents. Add --score to run the same site scoring checks from the command line.' },
];
