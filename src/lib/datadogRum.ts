/**
 * Client-only Datadog RUM helpers. Call initDatadogRum() from a client component
 * after the datadog-rum.js script has loaded (e.g. useEffect).
 */

const BOT_USER_AGENT_PATTERN =
  '(googlebot\\/|bot|Googlebot-Mobile|Googlebot-Image|Google favicon|Mediapartners-Google|bingbot|slurp|java|wget|curl|Commons-HttpClient|Python-urllib|libwww|httpunit|nutch|phpcrawl|msnbot|jyxobot|FAST-WebCrawler|FAST Enterprise Crawler|biglotron|teoma|convera|seekbot|gigablast|exabot|ngbot|ia_archiver|GingerCrawler|webmon |httrack|webcrawler|grub.org|UsineNouvelleCrawler|antibot|netresearchserver|speedy|fluffy|bibnum.bnf|findlink|msrbot|panscient|yacybot|AISearchBot|IOI|ips-agent|tagoobot|MJ12bot|dotbot|woriobot|yanga|buzzbot|mlbot|yandexbot|purebot|Linguee Bot|Voyager|CyberPatrol|voilabot|baiduspider|citeseerxbot|spbot|twengabot|postrank|turnitinbot|scribdbot|page2rss|sitebot|linkdex|Adidxbot|blekkobot|ezooms|dotbot|Mail.RU_Bot|discobot|heritrix|findthatfile|europarchive.org|NerdByNature.Bot|sistrix crawler|ahrefsbot|Aboundex|domaincrawler|wbsearchbot|summify|ccbot|edisterbot|seznambot|ec2linkfinder|gslfbot|aihitbot|intelium_bot|facebookexternalhit|yeti|RetrevoPageAnalyzer|lb-spider|sogou|lssbot|careerbot|wotbox|wocbot|ichiro|DuckDuckBot|lssrocketcrawler|drupact|webcompanycrawler|acoonbot|openindexspider|gnam gnam spider|web-archive-net.com.bot|backlinkcrawler|coccoc|integromedb|content crawler spider|toplistbot|seokicks-robot|it2media-domain-crawler|ip-web-crawler.com|siteexplorer.info|elisabot|proximic|changedetection|blexbot|arabot|WeSEE:Search|niki-bot|CrystalSemanticsBot|rogerbot|360Spider|psbot|InterfaxScanBot|Lipperhey SEO Service|CC Metadata Scaper|g00g1e.net|GrapeshotCrawler|urlappendbot|brainobot|fr-crawler|binlar|SimpleCrawler|Livelapbot|Twitterbot|cXensebot|smtbot|bnf.fr_bot|A6-Indexer|ADmantX|Facebot|Twitterbot|OrangeBot|memorybot|AdvBot|MegaIndex|SemanticScholarBot|ltx71|nerdybot|xovibot|BUbiNG|Qwantify|archive.org_bot|Applebot|TweetmemeBot|crawler4j|findxbot|SemrushBot|yoozBot|lipperhey|y!j-asr|Domain Re-Animator Bot|AddThis)';

const botUserAgentRegex = new RegExp(BOT_USER_AGENT_PATTERN, 'i');

export function isLikelyBotUserAgent(userAgent: string): boolean {
  return botUserAgentRegex.test(userAgent);
}

/** 0 for bots (discard RUM session), 100 for real browsers. */
export function getRumSessionSampleRate(): number {
  if (typeof navigator === 'undefined') return 100;
  return isLikelyBotUserAgent(navigator.userAgent) ? 0 : 100;
}

type DatadogRumGlobal = {
  init: (config: Record<string, unknown>) => void;
};

function getDatadogRumGlobal(): DatadogRumGlobal | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as Window & { DD_RUM?: DatadogRumGlobal };
  return w.DD_RUM;
}

const MAX_INIT_ATTEMPTS = 60;
const INIT_RETRY_MS = 50;

/**
 * Initializes Datadog RUM once DD_RUM is available. No-op if credentials are missing.
 * Retries briefly if the v6 script has not finished loading.
 */
export function initDatadogRum(): void {
  const applicationId = process.env.NEXT_PUBLIC_DD_RUM_APPLICATION_ID || '';
  const clientToken = process.env.NEXT_PUBLIC_DD_RUM_CLIENT_TOKEN || '';
  if (!applicationId || !clientToken) {
    return;
  }

  const tryInit = (attempt: number) => {
    const DD_RUM = getDatadogRumGlobal();
    if (DD_RUM?.init) {
      const sessionSampleRate = getRumSessionSampleRate();
      const replayRate = sessionSampleRate === 0 ? 0 : 100;

      DD_RUM.init({
        applicationId,
        clientToken,
        site: 'datadoghq.com',
        service: 'lazy-bread-web',
        env: process.env.NEXT_PUBLIC_DD_ENV || '',
        version: process.env.NEXT_PUBLIC_DD_VERSION || '',
        sessionSampleRate,
        sessionReplaySampleRate: replayRate,
        trackUserInteractions: true,
        trackResources: true,
        trackLongTasks: true,
        defaultPrivacyLevel: 'mask-user-input',
        // Needed by the browser SDK for RUM operations (see startRumOperation).
        enableExperimentalFeatures: ['feature_operation_vital'],
      });
      return;
    }
    if (attempt < MAX_INIT_ATTEMPTS) {
      window.setTimeout(() => tryInit(attempt + 1), INIT_RETRY_MS);
    }
  };

  tryInit(0);
}

/*
 * RUM operations (Operations Monitoring): track whether a customer journey
 * succeeds, fails or is abandoned. Every started operation must end with a
 * succeed or a fail, or Datadog times it out with no outcome.
 *
 * Running operations are remembered in sessionStorage, so one that starts on
 * /order can end on /order/payment, and an end without a start is not sent.
 */

export type RumOperation = 'order_to_payment' | 'collect_payment';
export type RumFailureReason = 'error' | 'abandoned' | 'other';

const RUNNING_OPERATIONS_KEY = 'ddRumRunningOperations';

type RumOperationsApi = Record<string, ((...args: unknown[]) => void) | undefined>;

function callRum(name: string, legacyName: string, ...args: unknown[]): void {
  const DD_RUM = getDatadogRumGlobal() as unknown as RumOperationsApi | undefined;
  if (!DD_RUM) return;
  // Newer SDKs name these *Operation; earlier ones *FeatureOperation.
  const fn = DD_RUM[name] ?? DD_RUM[legacyName];
  try {
    fn?.call(DD_RUM, ...args);
  } catch {
    // Monitoring must never break checkout.
  }
}

function readRunning(): RumOperation[] {
  try {
    const raw = sessionStorage.getItem(RUNNING_OPERATIONS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as RumOperation[]) : [];
  } catch {
    return [];
  }
}

function writeRunning(operations: RumOperation[]): void {
  try {
    sessionStorage.setItem(RUNNING_OPERATIONS_KEY, JSON.stringify(operations));
  } catch {
    // storage unavailable: operations are still sent, only not deduplicated
  }
}

export function isRumOperationRunning(operation: RumOperation): boolean {
  if (typeof window === 'undefined') return false;
  return readRunning().includes(operation);
}

/** Starts the operation unless it is already running. */
export function startRumOperation(operation: RumOperation): void {
  if (typeof window === 'undefined' || isRumOperationRunning(operation)) return;
  writeRunning([...readRunning(), operation]);
  callRum('startOperation', 'startFeatureOperation', operation);
}

/** Ends the operation as a success, if it is running. */
export function succeedRumOperation(operation: RumOperation): void {
  if (!isRumOperationRunning(operation)) return;
  writeRunning(readRunning().filter((op) => op !== operation));
  callRum('succeedOperation', 'succeedFeatureOperation', operation);
}

/** Ends the operation as a failure, if it is running. */
export function failRumOperation(
  operation: RumOperation,
  reason: RumFailureReason,
  context?: Record<string, unknown>
): void {
  if (!isRumOperationRunning(operation)) return;
  writeRunning(readRunning().filter((op) => op !== operation));
  callRum(
    'failOperation',
    'failFeatureOperation',
    operation,
    reason,
    context ? { context } : undefined
  );
}

/**
 * Identifies the RUM session's user once the order form has captured who they
 * are (name and email, no phone). The email is the user id, so one customer's
 * sessions group together. Lives for the page; call again after a full reload.
 */
export function setRumUser(user: { name?: string; email?: string }): void {
  const email = user.email?.trim().toLowerCase();
  const name = user.name?.trim();
  if (!email && !name) return;
  callRum('setUser', 'setUser', {
    ...(email ? { id: email, email } : {}),
    ...(name ? { name } : {}),
  });
}
