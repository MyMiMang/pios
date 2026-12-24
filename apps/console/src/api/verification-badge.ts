import type { ArtifactSummary } from "@pios/contracts";

export type ShowcaseBadgeTone = "ok" | "accent" | "warn" | "muted";

export interface ShowcaseVerificationBadge {
  readonly level: ArtifactSummary["verificationLevel"];
  readonly label: string;
  readonly tone: ShowcaseBadgeTone;
  readonly description: string;
}

const VERIFICATION_BADGES: Readonly<Record<ArtifactSummary["verificationLevel"], ShowcaseVerificationBadge>> = {
  peer_reviewed: {
    level: "peer_reviewed",
    label: "内部已复核",
    tone: "ok",
    description: "已完成小组内部复核与检查，可直接查看或导出。",
  },
  owner_accepted: {
    level: "owner_accepted",
    label: "已归档确认",
    tone: "ok",
    description: "已归档留存的历史版本，可随时回看或导出备份。",
  },
  checked: {
    level: "checked",
    label: "已自动校验",
    tone: "accent",
    description: "已通过内容完整性与基础规范校验。",
  },
  unverified: {
    level: "unverified",
    label: "待内部校验",
    tone: "warn",
    description: "阶段性过程产物，团队仍在推进内部复核。",
  },
};

export function formatVerificationBadge(
  level: ArtifactSummary["verificationLevel"],
): ShowcaseVerificationBadge {
  return VERIFICATION_BADGES[level] ?? VERIFICATION_BADGES.unverified;
}
