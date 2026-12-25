import type { LearningPolicy } from "../../contracts/src/index.ts";
import { permits } from "./invariants.ts";
import { describe, replay } from "./replay.ts";
import { publishable, safeMemory, safeText } from "./sanitize.ts";

export { departmentSemanticNamespace, recall, semanticNamespace, type SemanticAdapter, type SemanticCandidate,
  type SemanticObservation, type SemanticQuery, type SemanticReflection } from "./semantic.ts";
export { checkMemorySafety, publishable, safeMemory, safeText } from "./sanitize.ts";
export const learningPolicy: LearningPolicy = Object.freeze({ safeText, safeMemory, publishable, permits, describe, replay });
