import { logger } from '@librechat/data-schemas';
import { EModelEndpoint } from 'librechat-data-provider';
import { Providers, initializeModel } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { japaneseAdviceSchema, japaneseLearningProfileSchema } from 'librechat-data-provider';
import type {
  Agent,
  TJapaneseAdvice,
  TJapaneseLearningProfile,
  TJapaneseLearningRegister,
} from 'librechat-data-provider';
import type { ClientOptions } from '@librechat/agents';
import type { ServerRequest, EndpointDbMethods } from '~/types';
import { getProviderConfig } from '~/endpoints/config/providers';

export const JAPANESE_ADVICE_EVENT = 'japanese_advice';

const JAPANESE_TEXT_PATTERN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;

/** The subset of the current chat's agent the advisor needs: its provider
 *  (SDK-level), endpoint (librechat.yaml entry holding credentials), and model. */
type AdvisorAgentContext = Pick<Agent, 'provider' | 'endpoint' | 'model' | 'model_parameters'>;

export type AdvisorHistoryTurn = {
  role: 'user' | 'assistant';
  text: string;
};

export type MessageForHistory = {
  messageId?: string;
  id?: string;
  parentMessageId?: string | null;
  text?: string;
  content?: unknown;
  isCreatedByUser?: boolean;
};

export type RunJapaneseAdvisorParams = {
  text: string;
  profile?: TJapaneseLearningProfile | null;
  signal?: AbortSignal;
  /** The main chat's request — carries `req.config` so the advisor resolves
   *  the same provider credentials the chat itself uses. */
  req?: ServerRequest;
  /** The main chat's initialized agent (from `client.options.agent`), or an
   *  equivalent `{ provider, endpoint, model }` context. */
  agent?: AdvisorAgentContext | null;
  /** Database methods for user-provided key resolution (inject `~/models`). */
  db?: EndpointDbMethods | null;
  /** Recent conversation turns before the learner message, oldest first.
   *  Context only — gives the advisor enough to disambiguate references
   *  (quotes, follow-ups) without pulling the advisor into the chat. */
  history?: AdvisorHistoryTurn[] | null;
};

type AdvisorRequestContext = {
  req: ServerRequest;
  db: EndpointDbMethods;
};

function now(): string {
  return new Date().toISOString();
}

function getAgentModel(agent: AdvisorAgentContext): string {
  const model = agent.model ?? agent.model_parameters?.model ?? '';
  return model.replace(/^models\//, '');
}

/** Low temperature keeps JSON verdicts deterministic. It is passed through
 *  `getOptions` (see `resolveClientOptions`) rather than stamped on afterwards:
 *  each provider's option transform strips sampling params the model rejects
 *  (OpenAI reasoning models accept only the default temperature of 1, newer
 *  Anthropic models omit sampling params entirely, Gemini Flash models drop
 *  `temperature`), so forcing `0.1` post-transform reintroduces values the
 *  transform deliberately removed and providers answer 400
 *  `Unsupported value: 'temperature' must be 1`. */
const ADVISOR_TEMPERATURE = 0.1;

type TemperatureCarrier = {
  temperature?: number;
  modelKwargs?: Record<string, unknown>;
  additionalModelRequestFields?: Record<string, unknown>;
};

function getSentTemperature(clientOptions: ClientOptions): unknown {
  const carrier = clientOptions as TemperatureCarrier;
  return (
    carrier.temperature ??
    carrier.modelKwargs?.temperature ??
    carrier.additionalModelRequestFields?.temperature
  );
}

function withoutTemperature(clientOptions: ClientOptions): ClientOptions {
  const carrier = clientOptions as TemperatureCarrier;
  const next: TemperatureCarrier = { ...carrier };
  delete next.temperature;
  if (next.modelKwargs?.temperature != null) {
    next.modelKwargs = { ...next.modelKwargs };
    delete next.modelKwargs.temperature;
  }
  if (next.additionalModelRequestFields?.temperature != null) {
    next.additionalModelRequestFields = { ...next.additionalModelRequestFields };
    delete next.additionalModelRequestFields.temperature;
  }
  return next as ClientOptions;
}

/** True for the provider rejections a temperature retry can fix: OpenAI's
 *  `Unsupported value: 'temperature' ... Only the default (1) value is
 *  supported`, Anthropic's `temperature is not supported when thinking is
 *  enabled` (thrown client-side by the agents SDK), and equivalents. */
function isTemperatureRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /temperature/i.test(message) &&
    /(unsupported|not supported|must be 1|only the default|non-default)/i.test(message)
  );
}

/** Mirrors the title-generation flow: resolve the main agent's provider config
 *  through `getProviderConfig` + the provider's `getOptions`, so the advisor
 *  inherits the exact credentials (api key, base URL, headers, param
 *  transforms, user-provided keys) the chat itself uses. */
async function resolveClientOptions({
  agent,
  model,
  context,
}: {
  agent: AdvisorAgentContext;
  model: string;
  context: AdvisorRequestContext;
}): Promise<{ provider: string; model: string; clientOptions: ClientOptions }> {
  const { req, db } = context;
  const endpoint = agent.endpoint ?? agent.provider ?? EModelEndpoint.openAI;
  const providerConfig = getProviderConfig({ provider: endpoint, appConfig: req.config });

  const options = await providerConfig.getOptions({
    req,
    endpoint,
    model_parameters: { model, temperature: ADVISOR_TEMPERATURE },
    db,
  });

  let provider = options.provider ?? providerConfig.overrideProvider ?? agent.provider ?? endpoint;
  if (endpoint === EModelEndpoint.azureOpenAI) {
    const instanceName = (options.llmConfig as { azureOpenAIApiInstanceName?: string })
      .azureOpenAIApiInstanceName;
    if (instanceName == null) {
      provider = Providers.OPENAI;
    } else if (provider !== Providers.AZURE) {
      provider = Providers.AZURE;
    }
  }

  const clientOptions = {
    ...options.llmConfig,
    model,
    ...(options.configOptions != null ? { configuration: options.configOptions } : {}),
  } as ClientOptions;

  return { provider, model, clientOptions };
}

function getContentText(response: { content: unknown }): string {
  const { content } = response;
  if (typeof content === 'string') {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((part) =>
      part != null && typeof part === 'object' && typeof part.text === 'string' ? part.text : '',
    )
    .join('')
    .trim();
}

function normalizeProfile(profile?: TJapaneseLearningProfile | null): TJapaneseLearningProfile {
  const parsed = japaneseLearningProfileSchema.safeParse(profile ?? {});
  if (!parsed.success) {
    return {};
  }
  return parsed.data;
}

function normalizeRegister(register?: TJapaneseLearningRegister): TJapaneseLearningRegister {
  return register ?? 'auto';
}

function shouldSkip(text: string, profile: TJapaneseLearningProfile): TJapaneseAdvice | null {
  if (profile.enabled !== true || profile.advisorEnabled === false) {
    return {
      status: 'skipped',
      checkedAt: now(),
    };
  }

  if (!JAPANESE_TEXT_PATTERN.test(text)) {
    return {
      status: 'skipped',
      summaryEnglish: 'No Japanese text was detected.',
      checkedAt: now(),
    };
  }

  return null;
}

function stripJsonFence(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('```')) {
    return trimmed;
  }
  return trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
}

function parseAdvice(value: string, model: string): TJapaneseAdvice {
  try {
    const parsedJson = JSON.parse(stripJsonFence(value)) as unknown;
    const parsedAdvice = japaneseAdviceSchema.safeParse(parsedJson);
    if (!parsedAdvice.success) {
      return {
        status: 'error',
        summaryEnglish: 'The advisor returned an invalid response.',
        error: parsedAdvice.error.message,
        checkedAt: now(),
        model,
      };
    }

    return {
      ...parsedAdvice.data,
      checkedAt: parsedAdvice.data.checkedAt ?? now(),
      model: parsedAdvice.data.model ?? model,
    };
  } catch (error) {
    return {
      status: 'error',
      summaryEnglish: 'The advisor response could not be parsed.',
      error: error instanceof Error ? error.message : 'Unknown parse error',
      checkedAt: now(),
      model,
    };
  }
}

function buildRegisterInstruction(profile: TJapaneseLearningProfile): string {
  const register = normalizeRegister(profile.targetRegister);
  if (register === 'casual') {
    return 'Target register: casual Japanese for a familiar friend. Flag wording that is too formal or stiff.';
  }
  if (register === 'polite') {
    return 'Target register: polite conversational Japanese using desu/masu naturally.';
  }
  if (register === 'formal') {
    return 'Target register: formal Japanese suitable for a supervisor, mentor, or senior club advisor.';
  }
  return 'Target register: infer from the partner role. A close friend role should prefer casual speech; a supervisor or mentor role should prefer polite or formal speech.';
}

/**
 * Walks up the parentMessageId chain from parentMessageId so the advisor
 * receives only the active branch preceding the current message, excluding
 * any edit history, sibling branches, or descendant turns.
 */
export function buildAdvisorHistory({
  messages,
  parentMessageId,
  limit = 8,
}: {
  messages?: MessageForHistory[] | null;
  parentMessageId?: string | null;
  limit?: number;
}): AdvisorHistoryTurn[] {
  if (!messages || messages.length === 0 || !parentMessageId) {
    return [];
  }

  const messagesById = new Map<string, MessageForHistory>();
  for (const msg of messages) {
    const id = msg.messageId ?? msg.id;
    if (id) {
      messagesById.set(id, msg);
    }
  }

  const visited = new Set<string>();
  const turns: AdvisorHistoryTurn[] = [];
  let currentId: string | null | undefined = parentMessageId;

  while (
    currentId &&
    currentId !== '00000000-0000-0000-0000-000000000000' &&
    !visited.has(currentId)
  ) {
    visited.add(currentId);
    const msg = messagesById.get(currentId);
    if (!msg) {
      break;
    }

    let text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (!text && Array.isArray(msg.content)) {
      text = msg.content
        .map((part) =>
          part != null &&
          typeof part === 'object' &&
          typeof (part as { text?: string }).text === 'string'
            ? (part as { text: string }).text
            : '',
        )
        .join('')
        .trim();
    }

    if (text.length > 0) {
      turns.push({
        role: msg.isCreatedByUser === true ? 'user' : 'assistant',
        text,
      });
      if (turns.length >= limit) {
        break;
      }
    }

    currentId = msg.parentMessageId;
  }

  turns.reverse();
  return turns;
}

const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS_PER_TURN = 500;

function buildHistoryBlock(
  history?: Array<{ role: 'user' | 'assistant'; text: string }> | null,
): string[] {
  if (history == null || history.length === 0) {
    return [];
  }
  const turns = history
    .slice(-MAX_HISTORY_TURNS)
    .map((turn) => {
      const role = turn.role === 'user' ? 'Learner' : 'Partner';
      return `${role}: ${turn.text.slice(0, MAX_HISTORY_CHARS_PER_TURN).replace(/\s+/g, ' ').trim()}`;
    })
    .filter((line) => line.length > `${'Learner'}: `.length);
  if (turns.length === 0) {
    return [];
  }
  return [
    'Recent conversation (context only, for understanding what the learner message refers to):',
    ...turns,
    'End of recent conversation.',
  ];
}

function buildPrompt(
  text: string,
  profile: TJapaneseLearningProfile,
  history?: Array<{ role: 'user' | 'assistant'; text: string }> | null,
): string {
  const learnerLevel = profile.learnerLevel ?? 'N5';
  const partnerRole = profile.partnerRole?.trim() || 'Japanese conversation partner';
  const register = normalizeRegister(profile.targetRegister);

  return [
    'You are a Japanese language advisor running outside the main chat context.',
    'Analyze only the learner message below. Do not answer the learner conversationally.',
    ...(history != null && history.length > 0
      ? [
          "The conversation history is reference material: use it to resolve references and quotations in the learner message, never to judge the partner's own Japanese or to change the register of the learner message.",
        ]
      : []),
    'Give feedback in English. Keep explanations concise and practical.',
    'If the sentence is natural for the target role/register, return status "ok" with a short summaryEnglish.',
    'If it is understandable but unnatural or incorrect, return status "needs_improvement".',
    'If the text cannot be checked as Japanese, return status "skipped".',
    buildRegisterInstruction(profile),
    `Learner level: ${learnerLevel}. Keep suggested Japanese near this level when reasonable.`,
    `Partner role: ${partnerRole}.`,
    `Normalized targetRegister field to return when applicable: ${register}.`,
    ...buildHistoryBlock(history),
    'Return JSON only with this shape:',
    '{"status":"ok|needs_improvement|skipped","targetRegister":"auto|casual|polite|formal","correctedJapanese":"...","naturalJapanese":"...","summaryEnglish":"...","issues":[{"original":"...","suggestion":"...","explanationEnglish":"...","severity":"minor|major"}]}',
    'Learner message:',
    text.slice(0, 4000),
  ].join('\n');
}

async function runAdvisor({
  text,
  profile,
  history,
  signal,
  provider,
  model,
  clientOptions,
}: {
  text: string;
  profile: TJapaneseLearningProfile;
  history?: Array<{ role: 'user' | 'assistant'; text: string }> | null;
  signal?: AbortSignal;
  provider: string;
  model: string;
  clientOptions: ClientOptions;
}): Promise<TJapaneseAdvice> {
  const prompt = buildPrompt(text, profile, history);
  // Streaming is useless for a one-shot JSON verdict and breaks against
  // endpoints whose stream framing differs from the OpenAI SDK's. Temperature
  // is deliberately not set here: `resolveClientOptions` already routed
  // ADVISOR_TEMPERATURE through the provider's option transform, which strips
  // it for models that only accept the default (see ADVISOR_TEMPERATURE).
  const invokeAdvisor = (options: ClientOptions) =>
    initializeModel({
      provider: provider as Providers,
      clientOptions: { ...options, streaming: false },
    })
      .withConfig({ runName: 'JapaneseAdvisor' })
      .invoke([new HumanMessage(prompt)], { signal });

  let response;
  try {
    response = await invokeAdvisor(clientOptions);
  } catch (error) {
    // A transform that does not know the model (e.g. an OpenAI-compatible
    // custom endpoint fronting a reasoning model under an unfamiliar name)
    // lets the temperature through and upstream rejects it. Retry once
    // without it — omitting temperature always yields the provider default,
    // which is the `1` those models require.
    if (
      signal?.aborted === true ||
      getSentTemperature(clientOptions) == null ||
      !isTemperatureRejection(error)
    ) {
      throw error;
    }
    logger.warn('[JapaneseAdvisor] Provider rejected temperature; retrying without it', error);
    response = await invokeAdvisor(withoutTemperature(clientOptions));
  }

  const responseText = getContentText(response);
  if (!responseText) {
    return {
      status: 'error',
      summaryEnglish: 'The advisor returned an empty response.',
      checkedAt: now(),
      model,
    };
  }

  return parseAdvice(responseText, model);
}

/** Runs the Japanese advisor against the main chat's provider: same
 *  credentials, same endpoint transforms, and the currently selected chat
 *  model (unless `profile.advisorModel` explicitly overrides it). */
export async function runJapaneseAdvisor({
  text,
  profile: rawProfile,
  signal,
  req,
  agent,
  db,
  history,
}: RunJapaneseAdvisorParams): Promise<TJapaneseAdvice> {
  const profile = normalizeProfile(rawProfile);
  const skipped = shouldSkip(text, profile);
  if (skipped) {
    return skipped;
  }

  if (req == null || agent == null || db == null) {
    return {
      status: 'skipped',
      summaryEnglish:
        'Japanese advisor is enabled, but the main chat provider context is unavailable.',
      checkedAt: now(),
    };
  }

  const fallbackModel = getAgentModel(agent);
  if (!fallbackModel) {
    return {
      status: 'error',
      summaryEnglish: 'The advisor request failed.',
      error: 'No model is associated with the current conversation.',
      checkedAt: now(),
    };
  }
  const model = profile.advisorModel?.trim().replace(/^models\//, '') || fallbackModel;

  try {
    const { provider, clientOptions } = await resolveClientOptions({
      agent,
      model,
      context: { req, db },
    });

    return await runAdvisor({ text, profile, history, signal, provider, model, clientOptions });
  } catch (error) {
    if (signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')) {
      return {
        status: 'skipped',
        summaryEnglish: 'The advisor request was cancelled.',
        checkedAt: now(),
        model,
      };
    }

    logger.error('[JapaneseAdvisor] Request failed', error);
    return {
      status: 'error',
      summaryEnglish: 'The advisor request failed.',
      error: error instanceof Error ? error.message : 'Unknown advisor error',
      checkedAt: now(),
      model,
    };
  }
}
