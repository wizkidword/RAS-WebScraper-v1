// Verified against OpenAI pricing/model docs on 2026-04-11.

export const OPENAI_IMAGE_MODEL = "gpt-5-mini";
export const OPENAI_TEXT_MODEL = "gpt-5-nano";
export const OPENAI_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";

export const OPENAI_OCR_MAX_OUTPUT_TOKENS = 500;
export const OPENAI_TAG_MAX_OUTPUT_TOKENS = 120;
export const OPENAI_SUMMARY_MAX_OUTPUT_TOKENS = 160;

export const OPENAI_PRICING_VERIFIED_ON = "2026-04-11";

export const OPENAI_PRICING = {
  image: {
    inputUsdPer1MTokens: 0.25,
    outputUsdPer1MTokens: 2
  },
  text: {
    inputUsdPer1MTokens: 0.05,
    outputUsdPer1MTokens: 0.4
  },
  transcription: {
    audioInputUsdPer1MTokens: 1.25,
    outputUsdPer1MTokens: 5,
    approxUsdPerMinute: 0.003
  }
} as const;

export const OPENAI_COST_ASSUMPTIONS = {
  imageInputTokensLow: 250,
  imageInputTokensHigh: 1100,
  imageOcrPromptTokens: 12,
  imageTagPromptTokens: 18,
  imageOcrOutputTokensLow: 80,
  imageOcrOutputTokensHigh: OPENAI_OCR_MAX_OUTPUT_TOKENS,
  imageTagOutputTokensLow: 20,
  imageTagOutputTokensHigh: OPENAI_TAG_MAX_OUTPUT_TOKENS,
  summaryInputCharsPerTokenLow: 5,
  summaryInputCharsPerTokenHigh: 3,
  summaryOutputTokensLow: 40,
  summaryOutputTokensHigh: OPENAI_SUMMARY_MAX_OUTPUT_TOKENS,
  transcriptionMinutesPerMbLow: 0.8,
  transcriptionMinutesPerMbHigh: 1.1
} as const;
