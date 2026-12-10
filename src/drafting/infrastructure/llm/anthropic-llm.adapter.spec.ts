import Anthropic from '@anthropic-ai/sdk';
import { AnthropicLlmAdapter } from './anthropic-llm.adapter';
import { fetchAndExtract } from './fetch-url-content';
import type { WebSearchPort } from '../../domain/ports/web-search.port';
import type { VerifiedClaim } from '../../domain/ports/llm.port';
import { fingerprintResearchRequest, type ResearchBundle } from '../../domain/research-bundle';
import { LlmError } from '../../domain/errors/llm.error';
import type { AppConfigService } from '../../../config/app-config.service';
import type { PinoLogger } from 'nestjs-pino';
import { ClientSettings } from '../../../client-configs/application/client-settings.service';
import { runInClientContext } from '../../../client-configs/domain/client-context';

type CreateParams = Anthropic.Messages.MessageCreateParamsNonStreaming;

const createMock = jest.fn<Promise<Anthropic.Messages.Message>, [CreateParams]>();

jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ messages: { create: createMock } })),
}));

// fetch_url's network IO mocked; the REAL isFetchAllowed runs so the SSRF
// allowlist (search-surfaced + required-sources URLs, private-IP rejections)
// is exercised, not bypassed, by the wiring tests at the bottom of this file.
jest.mock('./fetch-url-content', () => ({
  ...jest.requireActual<typeof import('./fetch-url-content')>('./fetch-url-content'),
  fetchAndExtract: jest.fn(),
}));

/**
 * The mocked `fetchAndExtract`. `jest.mocked` only re-types — it does not
 * fetch the mock — so this must read the ordinary (hoisted, therefore mocked)
 * import rather than requireActual, which yields the real function.
 *
 * Typing it from the real export is what makes `mockResolvedValue` checked
 * against FetchExtractResult. The `jest.requireMock(...) as {...}` this
 * replaces was dead weight: requireMock's default type argument is `any`, and
 * asserting away from `any` changes nothing, which is precisely what
 * no-unnecessary-type-assertion rejects.
 */
const fetchAndExtractMock = jest.mocked(fetchAndExtract);

function fakeLogger(): PinoLogger {
  const fake: Pick<PinoLogger, 'setContext' | 'info' | 'warn' | 'error' | 'debug'> = {
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return fake as unknown as PinoLogger;
}

function fakeConfig(): AppConfigService {
  return {
    anthropic: { apiKey: 'test-key', model: 'claude-test', baseUrl: undefined },
  } as unknown as AppConfigService;
}

function fakeWebSearch(): WebSearchPort {
  return {
    search: jest.fn().mockResolvedValue([
      { title: 'Example', url: 'https://example.com/story', snippet: 'An example result.' },
    ]),
  };
}

function toolUseResponse(): Anthropic.Messages.Message {
  return {
    content: [{ type: 'tool_use', id: 'tu_1', name: 'web_search', input: { query: 'gta 6 unlock time' } }],
    stop_reason: 'tool_use',
    usage: { input_tokens: 10, output_tokens: 5 },
  } as Anthropic.Messages.Message;
}

function textResponse(text: string): Anthropic.Messages.Message {
  return {
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 20, output_tokens: 10 },
  } as Anthropic.Messages.Message;
}

/** A turn that produced nothing — max_tokens truncation with no completed block. */
function emptyResponse(stopReason: string = 'max_tokens'): Anthropic.Messages.Message {
  return {
    content: [],
    stop_reason: stopReason,
    usage: { input_tokens: 5, output_tokens: 0 },
  } as unknown as Anthropic.Messages.Message;
}

const LEDGER = [
  {
    id: 'c1',
    claim: 'GTA 6 unlocks at 05:00 UTC on 19 Nov 2026.',
    source_url: 'https://example.com/story',
    tier: 'secondary',
    source_date: '2026-10-01',
    derived: false,
    quote: 'The listing shows a single worldwide timestamp of 05:00 UTC on November 19, 2026.',
    status: 'reported',
  },
];

function ledgerResponse(): Anthropic.Messages.Message {
  return textResponse(JSON.stringify(LEDGER));
}

const REQUEST = {
  topic: 'What time does GTA 6 unlock in the US?',
  site: 'headlinebulletin.com',
  personaDescription: 'A concise gaming reporter.',
  asOfDate: '2026-10-02',
};

const ENVELOPE = {
  title: 'GTA 6 unlock times by US time zone',
  excerpt: 'When GTA 6 goes live in the US, time zone by time zone.',
  metaDescription:
    'GTA 6 unlocks in the US at midnight Eastern on Nov 19, 2026 — 11 p.m. Central, 10 p.m. Mountain and 9 p.m. Pacific the evening before.',
  tags: ['gaming', 'gta-6', 'release-times'],
  body: 'PlayStation Store listings show a 05:00 UTC unlock on 19 Nov 2026.',
};

describe('AnthropicLlmAdapter — tool declaration across the conversation', () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  // Regression for the live 400s that killed real draft jobs (2026-10,
  // ship manifests 06063700 / 6b75e809):
  //   "invalid params, tool call and result not match (2013)"
  // The tool loop itself always declared `tools`, but the critique pass,
  // the corrective reprompt, and the max-turns fallback passed
  // allowSearch=false — omitting `tools` from requests whose history
  // contained tool_use/tool_result blocks, which the API rejects.
  it('declares `tools` on EVERY request once the history has tool blocks (critique pass included)', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary: the store listing shows 05:00 UTC.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.title).toBe(ENVELOPE.title);
    expect(createMock).toHaveBeenCalledTimes(5);
    // Call 1: the tool-loop request — tools declared (unchanged behavior).
    // Calls 2-5: post-search requests (research summary, claim-ledger
    // pass, write phase, and the critique/envelope pass) — these used to
    // omit `tools` and 400. ALL declared tools are present, not just
    // web_search: the API requires every history-referenced tool on
    // every request.
    for (const call of createMock.mock.calls) {
      expect(call[0].tools).toHaveLength(5);
      expect(call[0].tools?.[0]).toMatchObject({ name: 'web_search' });
    }
    // The parsed claim ledger flows into the result and the critique
    // message carries the VERIFIED CLAIM LEDGER block.
    expect(result.claimLedger).toEqual(LEDGER);
    const critiqueMessages = createMock.mock.calls[4][0].messages;
    const critiquePrompt = critiqueMessages[critiqueMessages.length - 1].content as string;
    expect(critiquePrompt).toContain('VERIFIED CLAIM LEDGER');
    expect(critiquePrompt).toContain(LEDGER[0].claim);
    // The write-phase message (call 4) asks for the article FROM the
    // ledger, with inline claim tags.
    const writeMessages = createMock.mock.calls[3][0].messages;
    const writePrompt = writeMessages[writeMessages.length - 1].content as string;
    expect(writePrompt).toContain('WRITE PHASE');
    expect(writePrompt).toContain('[c1]');
    // The tool result must actually be in the history handed to call 2 —
    // the API pairs every tool_use with its tool_result.
    const secondMessages = createMock.mock.calls[1][0].messages;
    const lastBlock = (secondMessages[secondMessages.length - 1].content as Anthropic.Messages.ContentBlockParam[])[0];
    expect(lastBlock.type).toBe('tool_result');
  });

  it('strips inline claim-id tags from the shipped body and keeps taggedBody for the verifier', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    const taggedEnvelope = {
      ...ENVELOPE,
      body: 'The store lists a 05:00 UTC unlock. [c1]\n\nPre-load opens Nov 12. [c2, c4]',
    };
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('The store lists a 05:00 UTC unlock. [c1]\n\nPre-load opens Nov 12. [c2, c4]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(taggedEnvelope)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.body).not.toContain('[c1]');
    expect(result.body).not.toContain('[c2, c4]');
    expect(result.body).toContain('05:00 UTC unlock');
    expect(result.taggedBody).toBe(taggedEnvelope.body);
  });

  it('strips a body-leading H1 that duplicates the title (live bb4727bd rendered the headline twice)', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    const h1Envelope = {
      ...ENVELOPE,
      body: `# ${ENVELOPE.title}\n\nPlayStation Store listings show a 05:00 UTC unlock. [c1]`,
    };
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(h1Envelope)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.body.startsWith('#')).toBe(false);
    expect(result.body).toContain('05:00 UTC unlock');
    // A DIFFERENT leading H1 is editorial structure and must survive.
    const otherH1Envelope = { ...ENVELOPE, body: `# A different angle\n\nPlayStation Store listings show a 05:00 UTC unlock. [c1]` };
    createMock.mockReset();
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(otherH1Envelope)));
    const kept = await adapter.draftArticle(REQUEST);
    expect(kept.body.startsWith('# A different angle')).toBe(true);
  });

  it('declares `tools` on the corrective reprompt when the first envelope is unparseable', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse('definitely not json'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.title).toBe(ENVELOPE.title);
    expect(createMock).toHaveBeenCalledTimes(6);
    for (const call of createMock.mock.calls) {
      expect(call[0].tools).toHaveLength(5);
    }
  });

  it('fails OPEN when the ledger pass never produces parseable JSON — draft still ships without claimLedger', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(textResponse('not json'))
      .mockResolvedValueOnce(textResponse('still not json'))
      .mockResolvedValueOnce(textResponse('Draft body from evidence, no ledger available.'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.title).toBe(ENVELOPE.title);
    expect(createMock).toHaveBeenCalledTimes(6);
    expect(result.claimLedger).toBeUndefined();
    // The write phase falls back to the ledger-less prompt.
    const writeMessages = createMock.mock.calls[4][0].messages;
    const writePrompt = writeMessages[writeMessages.length - 1].content as string;
    expect(writePrompt).toContain('claim-ledger pass failed');
    // The critique prompt falls back to the ledger-less text.
    const critiqueMessages = createMock.mock.calls[5][0].messages;
    const critiquePrompt = critiqueMessages[critiqueMessages.length - 1].content as string;
    expect(critiquePrompt).not.toContain('VERIFIED CLAIM LEDGER');
    expect(critiquePrompt).toContain('Before finalizing, critique the draft above against these standards:');
  });

  it('omits `tools` only when the conversation has never touched tools (judge-style call)', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock.mockResolvedValueOnce(
      textResponse(JSON.stringify({ verdicts: [], internal_contradictions: [], misrepresentations: [] })),
    );

    const result = await adapter.verifyClaims('Some body.', LEDGER as VerifiedClaim[], [
      { url: 'https://example.com/story', content: 'evidence' },
    ]);

    expect(result.verdicts).toEqual([]);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock.mock.calls[0][0]).not.toHaveProperty('tools');
  });
});

describe('AnthropicLlmAdapter — tool budget exhaustion flag (round-2 external review, 2026-10)', () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  it('flags toolBudgetExhausted when the loop hits MAX_TOOL_LOOP_TURNS and forces a final answer', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    // Initial call + 10 loop turns all keep requesting a search; the 11th
    // response is still tool_use, so the loop exits with the budget spent
    // and one extra forced text-only call produces the research summary.
    for (let i = 0; i < 11; i++) createMock.mockResolvedValueOnce(toolUseResponse());
    createMock
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.title).toBe(ENVELOPE.title);
    expect(result.toolBudgetExhausted).toBe(true);
  });

  it('leaves toolBudgetExhausted undefined when the loop ends normally', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.toolBudgetExhausted).toBeUndefined();
  });
});

describe('AnthropicLlmAdapter — research-phase nudge recovery (live REVISING failures, 2026-10)', () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  // Live symptom: jobs died at REVISING with "Claude returned no text
  // content after the tool loop completed." Revising burns the tool budget
  // far more often (it re-researches the feedback's demands), and the forced
  // budget-exhausted call comes back with ANOTHER tool_use — tools must stay
  // declared once the history has tool blocks — so the turn has no text.
  // A run that ends with no text gets one nudge; the Anthropic
  // one threw immediately. This is the exact production failure path:
  // budget exhausted, forced call still tool_use, nudge ends the turn.
  it('recovers when the forced budget-exhausted call returns tool_use instead of text', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    for (let i = 0; i < 12; i++) createMock.mockResolvedValueOnce(toolUseResponse());
    createMock
      .mockResolvedValueOnce(textResponse('Research summary after the nudge.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.title).toBe(ENVELOPE.title);
    expect(result.toolBudgetExhausted).toBe(true);
    // The forced call (index 11) must already carry the synthetic
    // tool_result pairing the unexecuted tool_use — a live 400
    // "tool call result does not follow tool call (2013)" happened when
    // any later message followed an unpaired tool_use.
    const forcedMessages = createMock.mock.calls[11][0].messages;
    const forcedLast = forcedMessages[forcedMessages.length - 1].content as Anthropic.Messages.ContentBlockParam[];
    const forcedPair = forcedLast.find((b) => b.type === 'tool_result') as { tool_use_id: string; content: string };
    expect(forcedPair).toBeDefined();
    expect(forcedPair.tool_use_id).toBe('tu_1');
    expect(forcedPair.content).toContain('Tool budget exhausted');
    // Call 12 is the nudge: the textless forced turn's tool_use is paired
    // in the SAME user turn as the nudge text (role alternation preserved),
    // and the nudge asks for a findings summary, not the article.
    const nudgeMessages = createMock.mock.calls[12][0].messages;
    const nudgeContent = nudgeMessages[nudgeMessages.length - 1].content as Anthropic.Messages.ContentBlockParam[];
    const nudgeText = nudgeContent.find((b) => b.type === 'text') as { type: 'text'; text: string };
    expect(nudgeText.text).toContain('summarize what you found');
    expect(nudgeText.text).not.toContain('write the full article');
    expect(nudgeContent.some((b) => b.type === 'tool_result')).toBe(true);
  });

  it('recovers when the loop exits on max_tokens with no completed block', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(emptyResponse('max_tokens'))
      .mockResolvedValueOnce(textResponse('Research summary after the nudge.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST);

    expect(result.title).toBe(ENVELOPE.title);
    expect(result.toolBudgetExhausted).toBeUndefined();
  });

  it('throws with stop_reason/turn diagnostics when the nudge also yields no text', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(emptyResponse('max_tokens'))
      .mockResolvedValueOnce(emptyResponse('max_tokens'));

    await expect(adapter.draftArticle(REQUEST)).rejects.toThrow(/stop_reason=max_tokens, turns=1/);
  });
});

describe('AnthropicLlmAdapter — call-level retry and timeout (never-fail batch B1)', () => {
  beforeEach(() => {
    createMock.mockReset();
    delete process.env.EQ_LLM_CALL_TIMEOUT_MS;
  });

  afterEach(() => {
    delete process.env.EQ_LLM_CALL_TIMEOUT_MS;
  });

  /** A provider-style error carrying an HTTP status, like Anthropic.APIError. */
  function apiError(status: number): Error {
    return Object.assign(new Error(`HTTP ${status} from api.anthropic.com`), { status });
  }

  const VERIFY_RESPONSE = textResponse(JSON.stringify({ verdicts: [], internal_contradictions: [], misrepresentations: [] }));

  it('retries retryable statuses (429, then 500) and succeeds on the third call', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockRejectedValueOnce(apiError(429))
      .mockRejectedValueOnce(apiError(500))
      .mockResolvedValueOnce(VERIFY_RESPONSE);

    const result = await adapter.verifyClaims('Some body.', LEDGER as VerifiedClaim[], [
      { url: 'https://example.com/story', content: 'evidence' },
    ]);

    expect(result.verdicts).toEqual([]);
    expect(createMock).toHaveBeenCalledTimes(3);
  });

  it('classifies 429/5xx as retryable and 400 as non-retryable on the thrown LlmError', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    // 429: retried once, then the recovered call succeeds — the WRAPPED
    // error from the failed attempt is what carries the classification, so
    // catch it from a permanently-failing call instead.
    createMock.mockRejectedValueOnce(apiError(429)).mockRejectedValueOnce(apiError(429)).mockRejectedValueOnce(apiError(429));
    const retryableErr = await adapter
      .verifyClaims('Some body.', LEDGER as VerifiedClaim[], [{ url: 'https://example.com/story', content: 'evidence' }])
      .catch((e: unknown) => e);
    expect(retryableErr).toBeInstanceOf(LlmError);
    expect((retryableErr as LlmError).retryable).toBe(true);
    expect((retryableErr as LlmError).statusCode).toBe(429);
    expect(createMock).toHaveBeenCalledTimes(3);

    createMock.mockReset();
    createMock.mockRejectedValueOnce(apiError(400));
    const badRequestErr = await adapter
      .verifyClaims('Some body.', LEDGER as VerifiedClaim[], [{ url: 'https://example.com/story', content: 'evidence' }])
      .catch((e: unknown) => e);
    expect(badRequestErr).toBeInstanceOf(LlmError);
    expect((badRequestErr as LlmError).retryable).toBe(false);
    expect((badRequestErr as LlmError).statusCode).toBe(400);
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('fails fast on a non-retryable 400 without burning retries', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock.mockRejectedValue(apiError(400));

    await expect(
      adapter.verifyClaims('Some body.', LEDGER as VerifiedClaim[], [{ url: 'https://example.com/story', content: 'evidence' }]),
    ).rejects.toThrow(/Anthropic Messages API call failed: HTTP 400/);

    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('retries a network error (no HTTP status) and surfaces it as retryable', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(VERIFY_RESPONSE);

    const result = await adapter.verifyClaims('Some body.', LEDGER as VerifiedClaim[], [
      { url: 'https://example.com/story', content: 'evidence' },
    ]);

    expect(result.verdicts).toEqual([]);
    expect(createMock).toHaveBeenCalledTimes(3);
  });

  it('aborts a hung call after EQ_LLM_CALL_TIMEOUT_MS and surfaces a retryable timeout error', async () => {
    process.env.EQ_LLM_CALL_TIMEOUT_MS = '25';
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    // Respect the AbortController signal like the real SDK: never resolve,
    // reject when the adapter aborts.
    createMock.mockImplementation(
      ((...args: unknown[]) =>
        new Promise((_resolve, reject) => {
          const opts = args[1] as { signal: AbortSignal };
          opts.signal.addEventListener('abort', () => reject(new Error('The operation was aborted.')));
        })) as unknown as (params: CreateParams) => Promise<Anthropic.Messages.Message>,
    );

    const err = await adapter
      .verifyClaims('Some body.', LEDGER as VerifiedClaim[], [{ url: 'https://example.com/story', content: 'evidence' }])
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).message).toMatch(/timed out after 25ms/);
    expect((err as LlmError).retryable).toBe(true);
    // 1 initial attempt + 2 retries, every one aborted by the timeout.
    expect(createMock).toHaveBeenCalledTimes(3);
  });

  it('classifies the final parse-reprompt failure as retryable (claim-verification path)', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    // One real reprompt is spent inside the adapter; the final failure must
    // be retryable so the job-level loop can restart the whole pipeline.
    createMock.mockResolvedValueOnce(textResponse('not json')).mockResolvedValueOnce(textResponse('still not json'));

    const err = await adapter
      .verifyClaims('Some body.', LEDGER as VerifiedClaim[], [{ url: 'https://example.com/story', content: 'evidence' }])
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).retryable).toBe(true);
    expect(createMock).toHaveBeenCalledTimes(2);
  });
});

describe('AnthropicLlmAdapter — fetch_url accepts the brief\'s REQUIRED SOURCES (2026-10 headlinebulletin pilot)', () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  function fetchUrlToolUse(url: string): Anthropic.Messages.Message {
    return {
      content: [{ type: 'tool_use', id: 'tu_fetch', name: 'fetch_url', input: { url } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 5 },
    } as unknown as Anthropic.Messages.Message;
  }

  function happyPathAfterResearch(): void {
    createMock
      .mockResolvedValueOnce(textResponse('Research summary: the announcement names the S26 first wave.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));
  }

  it('fetches a URL straight from the assignment\'s requiredSources without a prior search hit', async () => {
    fetchAndExtractMock.mockResolvedValue({
      ok: true,
      text: 'FULL announcement text from the brief URL.',
      truncated: false,
    });
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock.mockResolvedValueOnce(fetchUrlToolUse('https://news.samsung.com/global/rollout-announcement'));
    happyPathAfterResearch();

    const request = { ...REQUEST, requiredSources: ['https://news.samsung.com/global/rollout-announcement'] };
    const result = await adapter.draftArticle(request);

    expect(fetchAndExtractMock).toHaveBeenCalledWith(
      'https://news.samsung.com/global/rollout-announcement',
    );
    expect(result.title).toBe(ENVELOPE.title);
    // The model must actually RECEIVE the fetched text in the tool result —
    // the tool_use/tool_result pair sits in the history of the second call.
    const secondMessages = createMock.mock.calls[1][0].messages;
    const toolResult = (secondMessages[secondMessages.length - 1].content as Anthropic.Messages.ContentBlockParam[])[0];
    expect(toolResult).toMatchObject({ type: 'tool_result', content: 'FULL announcement text from the brief URL.' });
  });

  it('still REJECTS a URL that is neither search-surfaced nor a required source (SSRF guard intact)', async () => {
    fetchAndExtractMock.mockReset();
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock.mockResolvedValueOnce(fetchUrlToolUse('https://evil.example.com/phish'));
    happyPathAfterResearch();

    await adapter.draftArticle(REQUEST);

    expect(fetchAndExtractMock).not.toHaveBeenCalled();
    const secondMessages = createMock.mock.calls[1][0].messages;
    const toolResult = (secondMessages[secondMessages.length - 1].content as Anthropic.Messages.ContentBlockParam[])[0];
    expect(toolResult).toMatchObject({ type: 'tool_result', is_error: true });
    expect(String((toolResult as { content?: unknown }).content)).toContain('REQUIRED SOURCES');
  });

  it('still REJECTS internal/metadata addresses even when they appear in requiredSources', async () => {
    fetchAndExtractMock.mockReset();
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock.mockResolvedValueOnce(fetchUrlToolUse('http://169.254.169.254/latest/meta-data'));
    happyPathAfterResearch();

    await adapter.draftArticle({ ...REQUEST, requiredSources: ['http://169.254.169.254/latest/meta-data'] });

    expect(fetchAndExtractMock).not.toHaveBeenCalled();
  });

  it('persists a cleaned sources log: junk domains dropped, tracking-param duplicates collapsed', async () => {
    const webSearch: WebSearchPort = {
      search: jest.fn().mockResolvedValue([
        { title: 'Junk', url: 'https://xhamsterlive.com/SomeModel', snippet: 'adult spam result' },
        { title: 'Samsung UK', url: 'https://www.samsung.com/uk/?msockid=aaaa1111', snippet: 'samsung uk a' },
        { title: 'Samsung UK again', url: 'https://www.samsung.com/uk/?msockid=bbbb2222', snippet: 'samsung uk b' },
      ]),
    };
    const adapter = new AnthropicLlmAdapter(fakeConfig(), webSearch, fakeLogger());
    createMock.mockResolvedValueOnce(toolUseResponse());
    happyPathAfterResearch();

    const result = await adapter.draftArticle(REQUEST);

    expect(result.sources).toEqual(['https://www.samsung.com/uk']);
  });
});

describe('AnthropicLlmAdapter — research bundle resume (B2/B3 reuse)', () => {
  beforeEach(() => {
    createMock.mockReset();
  });

  function researchedBundle(
    model = 'claude-test',
    provider?: string,
    fingerprint: string = fingerprintResearchRequest(REQUEST),
  ): ResearchBundle {
    return {
      fingerprint,
      ...(provider !== undefined ? { provider } : {}),
      model,
      messages: [{ role: 'user', content: 'Research phase already completed; these are its messages.' }],
      sources: ['https://example.com/story'],
      evidence: [{ url: 'https://example.com/story', content: 'An example result.' }],
      toolCalls: [],
      claimLedger: LEDGER as unknown as readonly VerifiedClaim[],
      researchSummary: 'Research summary: the store listing shows 05:00 UTC.',
      usage: { inputTokens: 50, outputTokens: 25 },
      createdAt: new Date().toISOString(),
    };
  }

  function happyPathWritePhase(): void {
    createMock
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));
  }

  it('draftArticle(request, bundle) with a matching model resumes at the write phase — 2 calls, no research', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    const bundle = researchedBundle();
    happyPathWritePhase();

    const result = await adapter.draftArticle(REQUEST, bundle);

    expect(createMock).toHaveBeenCalledTimes(2);
    // The write phase continues the bundle's conversation, not a bare topic.
    const firstCallMessages = createMock.mock.calls[0][0].messages as unknown[];
    expect(firstCallMessages[0]).toEqual(bundle.messages[0]);
    // Usage covers ONLY the write phase (20+20 in / 10+10 out); the research
    // half was accounted when the bundle was produced.
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 20 });
    // Sources come from the bundle, not a fresh search.
    expect(result.sources).toEqual(['https://example.com/story']);
    expect(result.body).toContain('PlayStation Store listings');
  });

  it('a bundle from a different model is ignored — full research re-runs (5 calls, fail-safe)', async () => {
    const warn = jest.fn();
    const logger = { ...fakeLogger(), warn } as unknown as PinoLogger;
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), logger);
    const bundle = researchedBundle('claude-opus-4');
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary: the store listing shows 05:00 UTC.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST, bundle);

    expect(createMock).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ bundleModel: 'claude-opus-4', configuredModel: 'claude-test' }),
      expect.stringContaining('model does not match'),
    );
    expect(result.body).toContain('PlayStation Store listings');
  });

  it('a bundle from a different provider is ignored even when the model string matches — full research re-runs (5 calls, fail-safe)', async () => {
    // Sentinel NIT 2026-10-27: providers can share a model string; the
    // bundle's message format belongs to the provider that produced it, so
    // the provider discriminator must gate reuse alongside the model.
    const warn = jest.fn();
    const logger = { ...fakeLogger(), warn } as unknown as PinoLogger;
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), logger);
    const bundle = researchedBundle('claude-test', 'openai');
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary: the store listing shows 05:00 UTC.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST, bundle);

    expect(createMock).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ bundleProvider: 'openai', bundleModel: 'claude-test', configuredModel: 'claude-test' }),
      expect.stringContaining('provider does not match'),
    );
    expect(result.body).toContain('PlayStation Store listings');
  });

  it('a bundle from a DIFFERENT request (fingerprint mismatch) is ignored — full research re-runs (5 calls, fail-safe)', async () => {
    // Sentinel review WARN 2026-10-27: the use case filters by fingerprint
    // today, but the adapter must enforce the gate itself — a direct caller
    // passing requestB's prompt with requestA's bundle would otherwise write
    // a draft grounded in the wrong evidence, silently.
    const warn = jest.fn();
    const logger = { ...fakeLogger(), warn } as unknown as PinoLogger;
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), logger);
    const bundle = researchedBundle('claude-test', undefined, 'stale-fingerprint-from-another-request');
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary: the store listing shows 05:00 UTC.'))
      .mockResolvedValueOnce(ledgerResponse())
      .mockResolvedValueOnce(textResponse('Draft body with real content. [c1]'))
      .mockResolvedValueOnce(textResponse(JSON.stringify(ENVELOPE)));

    const result = await adapter.draftArticle(REQUEST, bundle);

    expect(createMock).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        bundleFingerprint: 'stale-fingerprint-from-another-request',
        requestFingerprint: fingerprintResearchRequest(REQUEST),
      }),
      expect.stringContaining('fingerprint does not match'),
    );
    expect(result.body).toContain('PlayStation Store listings');
  });

  it('a legacy bundle with no provider field still matches on model alone', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    const bundle = researchedBundle('claude-test');
    expect(bundle.provider).toBeUndefined();
    happyPathWritePhase();

    const result = await adapter.draftArticle(REQUEST, bundle);

    expect(createMock).toHaveBeenCalledTimes(2);
    expect(result.body).toContain('PlayStation Store listings');
  });

  it('research(request) returns a serializable bundle capturing summary, ledger, and research-only usage', async () => {
    const adapter = new AnthropicLlmAdapter(fakeConfig(), fakeWebSearch(), fakeLogger());
    createMock
      .mockResolvedValueOnce(toolUseResponse())
      .mockResolvedValueOnce(textResponse('Research summary: the store listing shows 05:00 UTC.'))
      .mockResolvedValueOnce(ledgerResponse());

    const bundle = await adapter.research(REQUEST);

    expect(createMock).toHaveBeenCalledTimes(3);
    expect(bundle.provider).toBe('anthropic');
    expect(bundle.model).toBe('claude-test');
    expect(bundle.fingerprint).toBe(fingerprintResearchRequest(REQUEST));
    expect(bundle.researchSummary).toContain('05:00 UTC');
    expect(bundle.claimLedger).toEqual(LEDGER);
    // Research-half usage only: toolUse 10/5 + summary 20/10 + ledger 20/10.
    expect(bundle.usage).toEqual({ inputTokens: 50, outputTokens: 25 });
    expect(() => JSON.stringify(bundle)).not.toThrow();
  });
});

describe('AnthropicLlmAdapter — per-client LLM for calls that take no clientKey', () => {
  const reply = { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' };
  const sdk = Anthropic as unknown as jest.Mock;

  const build = (perClient: { apiKey: string | null; model: string | null; baseUrl: string | null } | null, env: { apiKey?: string } = {}) => {
    const clientSettings = { resolveLlm: jest.fn(() => Promise.resolve(perClient && { provider: 'anthropic', source: 'DB', ...perClient })) };
    const moduleRef = { get: jest.fn((token: unknown) => (token === ClientSettings ? clientSettings : null)) };
    const config = { anthropic: { apiKey: env.apiKey, model: 'claude-env', baseUrl: undefined } } as unknown as AppConfigService;
    return { adapter: new AnthropicLlmAdapter(config, fakeWebSearch(), fakeLogger(), moduleRef as never), clientSettings };
  };

  beforeEach(() => {
    createMock.mockReset();
    createMock.mockResolvedValue(reply as unknown as Anthropic.Messages.Message);
    sdk.mockClear();
  });

  it("completeText uses the surrounding client's OWN key, model and endpoint, not the env", async () => {
    const { adapter, clientSettings } = build({ apiKey: 'tenant-key', model: 'MiniMax-M3', baseUrl: 'https://api.minimax.io/anthropic' });
    const out = await runInClientContext({ clientKey: 'globex', blogUuid: 'b', cerberusApp: null }, () => adapter.completeText('hi'));
    expect(out.text).toBe('ok');
    expect(clientSettings.resolveLlm).toHaveBeenCalledWith('globex');
    expect(sdk).toHaveBeenCalledWith({ apiKey: 'tenant-key', baseURL: 'https://api.minimax.io/anthropic' });
    expect(createMock.mock.calls[0]?.[0].model).toBe('MiniMax-M3');
  });

  it('completeText fails with "not configured" when neither the client nor the env has a key', async () => {
    const { adapter } = build(null);
    await expect(
      runInClientContext({ clientKey: 'globex', blogUuid: 'b', cerberusApp: null }, () => adapter.completeText('hi')),
    ).rejects.toThrow(/ANTHROPIC_API_KEY is not configured/);
  });

  it('outside any client context it still uses the env defaults (CLI, legacy single-tenant)', async () => {
    const { adapter, clientSettings } = build(null, { apiKey: 'env-key' });
    await adapter.completeText('hi');
    expect(clientSettings.resolveLlm).not.toHaveBeenCalled();
    expect(sdk).toHaveBeenCalledWith({ apiKey: 'env-key' });
  });
});
