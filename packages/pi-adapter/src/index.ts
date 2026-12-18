import { parseSkillBlock, VERSION } from "@earendil-works/pi-coding-agent";

export const PI_SDK_VERSION: string = VERSION;
export { parseSkillBlock };
export { createPiDirectPerform, type PiDirectPerformOptions } from "./session-runner.ts";
export {
  createPiSkillsAdapter, type PiSkillDocument, type PiSkillsAdapter, type SkillRegistryPort,
} from "./skills.ts";
