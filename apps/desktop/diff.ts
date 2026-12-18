import { isUtf8 } from "node:buffer";
import { CompanyError, type CompanyStore } from "../../packages/company/src/index.ts";
import type { ArtifactDiff, ArtifactId, DiffLine } from "../../packages/contracts/src/index.ts";

const MAX_DIFF_BYTES = 262_144;
const MAX_LCS_CELLS = 2_500_000;

function decodeText(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_DIFF_BYTES || !isUtf8(bytes)) {
    throw new CompanyError("bad_request", "Artifact is binary or exceeds diff size limit");
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

/** Deterministic line-level diff using Myers/LCS with linear fallback for very large line counts. */
export function computeLineDiff(beforeText: string, afterText: string): { hunks: DiffLine[]; added: number; removed: number } {
  const a = splitLines(beforeText);
  const b = splitLines(afterText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const hunks: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) hunks.push(Object.freeze({ kind: "same", text: a[i]! }));

  let added = 0;
  let removed = 0;

  if (midA.length === 0) {
    for (const line of midB) { hunks.push(Object.freeze({ kind: "add", text: line })); added++; }
  } else if (midB.length === 0) {
    for (const line of midA) { hunks.push(Object.freeze({ kind: "del", text: line })); removed++; }
  } else if (midA.length * midB.length > MAX_LCS_CELLS) {
    for (const line of midA) { hunks.push(Object.freeze({ kind: "del", text: line })); removed++; }
    for (const line of midB) { hunks.push(Object.freeze({ kind: "add", text: line })); added++; }
  } else {
    const n = midA.length;
    const m = midB.length;
    const dp = new Int32Array((n + 1) * (m + 1));
    const stride = m + 1;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * stride + j] = midA[i] === midB[j]
          ? dp[(i + 1) * stride + (j + 1)]! + 1
          : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        hunks.push(Object.freeze({ kind: "same", text: midA[i]! }));
        i++; j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        hunks.push(Object.freeze({ kind: "del", text: midA[i]! }));
        removed++;
        i++;
      } else {
        hunks.push(Object.freeze({ kind: "add", text: midB[j]! }));
        added++;
        j++;
      }
    }
    while (i < n) { hunks.push(Object.freeze({ kind: "del", text: midA[i++]! })); removed++; }
    while (j < m) { hunks.push(Object.freeze({ kind: "add", text: midB[j++]! })); added++; }
  }

  for (let i = a.length - suffix; i < a.length; i++) hunks.push(Object.freeze({ kind: "same", text: a[i]! }));
  return { hunks, added, removed };
}

export function artifactDiff(store: CompanyStore, id: ArtifactId, compareToId?: ArtifactId): ArtifactDiff {
  const target = store.getArtifact(id);
  const toText = decodeText(store.exportArtifact(target.id));

  let baseline = null;
  if (compareToId !== undefined) {
    baseline = store.getArtifact(compareToId);
    if (baseline.missionId !== target.missionId) {
      throw new CompanyError("denied", "Cannot diff artifacts across missions");
    }
  } else if (target.parentArtifactId) {
    baseline = store.getArtifact(target.parentArtifactId);
  } else if (target.version > 1) {
    const siblings = store.listArtifacts(target.missionId)
      .filter(a => a.logicalId === target.logicalId && a.version < target.version)
      .sort((a, b) => b.version - a.version);
    baseline = siblings[0] ?? null;
  }

  const fromText = baseline ? decodeText(store.exportArtifact(baseline.id)) : "";
  const { hunks, added, removed } = computeLineDiff(fromText, toText);
  return Object.freeze({
    fromId: baseline?.id ?? null,
    fromVersion: baseline?.version ?? 0,
    toId: target.id,
    toVersion: target.version,
    added,
    removed,
    hunks: Object.freeze(hunks),
  });
}
