import { natsEvents } from "./events";
import { natsFlagExposures } from "./flag-exposures";
import { natsFlagMetrics } from "./flag-metrics";
import { natsLlmCalls } from "./llm-calls";
import { natsLlmScores } from "./llm-scores";
import { natsMetrics } from "./metrics";

export const natsTables = [
  natsEvents,
  natsMetrics,
  natsFlagExposures,
  natsFlagMetrics,
  natsLlmCalls,
  natsLlmScores,
];
