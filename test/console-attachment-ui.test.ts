import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_FILE_BYTES, formatAttachmentBytes,
  type ImportBatchNormalizeReply, type ImportedFileRef, type ImportedFileSummary,
} from "@pios/contracts";
import { clearImportedMediaCache, loadImportedMediaObjectUrl } from "../apps/console/src/api/attachment-media.ts";
import { resolveAttachmentFallbackPrompt } from "../apps/console/src/api/chat-format.ts";
import { createDemoTransport } from "../apps/console/src/api/demo-transport.ts";
import { toImportedFileRef } from "../apps/console/src/api/tools-admin-format.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONSOLE_ROOT = join(REPO_ROOT, "apps", "console");
const COMPONENTS_DIR = join(CONSOLE_ROOT, "src", "components");

function makeRef(
  id: string,
  name: string,
  mediaType: string,
  sizeBytes = 24_576,
): ImportedFileRef {
  return { id, name, mediaType, sizeBytes, sha256: `sha-${id}` };
}

function makeFiftyImageRefs(): readonly ImportedFileRef[] {
  return Array.from({ length: ATTACHMENT_MAX_COUNT }, (_, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const ext = idx % 3 === 0 ? "png" : (idx % 3 === 1 ? "jpg" : "webp");
    const mime = ext === "png" ? "image/png" : (ext === "jpg" ? "image/jpeg" : "image/webp");
    return makeRef(`img-${num}`, `photo-${num}.${ext}`, mime, 100_000 + idx * 1024);
  });
}

async function createUiHarness(t: test.TestContext) {
  const virtualId = "\0console-attachment-ui-harness";
  const harnessSource = `
import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import {
  AttachmentVideoCard, ChatAttachmentGallery, INITIAL_VISIBLE_IMAGES, partitionAttachments, resolveVisibleImages,
} from "/src/components/ChatAttachmentGallery.tsx";
import {
  ChatImageBar, COMPOSER_PREVIEW_LIMIT, countAttachmentsByCategory, prepareOutgoingAttachments, validateChatAttachmentFile,
} from "/src/components/ChatImageBar.tsx";
import { ChatImportPicker } from "/src/components/ChatImportPicker.tsx";
import { ChatMediaContext } from "/src/components/ChatMediaContext.tsx";
import { ChatMediaLightbox, stepLightboxIndex } from "/src/components/ChatMediaLightbox.tsx";
import { UserMessageBubble } from "/src/components/ChatMessageQuote.tsx";
import { ImportPreviewPane } from "/src/components/FilePreviewPane.tsx";

async function streamToHtml(element) {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let html = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    html += decoder.decode(chunk.value, { stream: true });
  }
  return html + decoder.decode();
}

export const helpers = {
  INITIAL_VISIBLE_IMAGES,
  COMPOSER_PREVIEW_LIMIT,
  partitionAttachments,
  resolveVisibleImages,
  stepLightboxIndex,
  countAttachmentsByCategory,
  prepareOutgoingAttachments,
  validateChatAttachmentFile,
};

export const renderBubbleAsync = (props, mediaValue = { mediaTransport: null }) =>
  streamToHtml(
    createElement(ChatMediaContext.Provider, { value: mediaValue }, createElement(UserMessageBubble, props)),
  );

export const renderGallery = (props, mediaValue = { mediaTransport: null }) =>
  renderToStaticMarkup(
    createElement(ChatMediaContext.Provider, { value: mediaValue }, createElement(ChatAttachmentGallery, props)),
  );

export const renderVideoCard = (props) =>
  renderToStaticMarkup(createElement(AttachmentVideoCard, props));

export const renderLightbox = (props, mediaValue = { mediaTransport: null }) =>
  renderToStaticMarkup(
    createElement(ChatMediaContext.Provider, { value: mediaValue }, createElement(ChatMediaLightbox, props)),
  );

export const renderImageBar = (props) =>
  renderToStaticMarkup(createElement(ChatImageBar, props));

export const renderPicker = (props) =>
  renderToStaticMarkup(createElement(ChatImportPicker, props));

export const renderImportPreview = (props, mediaValue = { mediaTransport: null }) =>
  renderToStaticMarkup(
    createElement(ChatMediaContext.Provider, { value: mediaValue }, createElement(ImportPreviewPane, props)),
  );
`;

  const vite = await createServer({
    root: CONSOLE_ROOT,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "console-attachment-ui-harness",
      resolveId(id) { return id === virtualId ? virtualId : null; },
      load(id) { return id === virtualId ? harnessSource : null; },
    }],
  });
  t.after(async () => { await vite.close(); });

  return (await vite.ssrLoadModule(virtualId)) as {
    helpers: {
      INITIAL_VISIBLE_IMAGES: number;
      COMPOSER_PREVIEW_LIMIT: number;
      partitionAttachments: (items: readonly ImportedFileRef[]) => {
        images: readonly ImportedFileRef[];
        videos: readonly ImportedFileRef[];
        files: readonly ImportedFileRef[];
      };
      resolveVisibleImages: (images: readonly ImportedFileRef[], expanded: boolean) => {
        visible: readonly ImportedFileRef[];
        hiddenCount: number;
      };
      stepLightboxIndex: (current: number, delta: number, total: number) => number;
      countAttachmentsByCategory: (
        refs: readonly ImportedFileRef[],
        extra?: number,
      ) => { imageCount: number; videoCount: number; fileCount: number };
      prepareOutgoingAttachments: (
        refs: readonly ImportedFileRef[],
        normalize?: (items: readonly ImportedFileRef[]) => Promise<ImportBatchNormalizeReply | null>,
        onNotify?: (msg: string) => void,
      ) => Promise<{ ok: true; items: readonly ImportedFileRef[] } | { ok: false; message: string }>;
      validateChatAttachmentFile: (file: File) => string | null;
    };
    renderBubbleAsync: (props: Record<string, unknown>, mediaValue?: Record<string, unknown>) => Promise<string>;
    renderGallery: (props: Record<string, unknown>, mediaValue?: Record<string, unknown>) => string;
    renderVideoCard: (props: Record<string, unknown>) => string;
    renderLightbox: (props: Record<string, unknown>, mediaValue?: Record<string, unknown>) => string;
    renderImageBar: (props: Record<string, unknown>) => string;
    renderPicker: (props: Record<string, unknown>) => string;
    renderImportPreview: (props: Record<string, unknown>, mediaValue?: Record<string, unknown>) => string;
  };
}

test("static guard: no legacy 4 MB / 4 image limits remain in chat attachment UI components", () => {
  const files = readdirSync(COMPONENTS_DIR).filter(f => /\.(?:ts|tsx)$/.test(f));
  const chatAttachmentFiles = new Set([
    "ChatImageBar.tsx",
    "ChatImportPicker.tsx",
    "FilesView.tsx",
    "FilePreviewPane.tsx",
    "ChatView.tsx",
    "ChatComposer.tsx",
    "DepartmentAgentChat.tsx",
    "DepartmentAgentComposer.tsx",
    "ChatMessageQuote.tsx",
    "ChatAttachmentGallery.tsx",
    "ChatMediaLightbox.tsx",
    "ChatMediaContext.tsx",
  ]);
  for (const name of files) {
    const src = readFileSync(join(COMPONENTS_DIR, name), "utf8");
    assert.doesNotMatch(src, /\bMAX_CHAT_IMAGES\b|\bMAX_CHAT_IMAGE_BYTES\b|\bCHAT_IMAGE_MIMES\b/, name);
    if (chatAttachmentFiles.has(name)) {
      assert.doesNotMatch(src, /4\s*\*\s*1024\s*\*\s*1024|单文件\s*≤\s*4\s*MB|最多\s*4\s*张|超过\s*4\s*MB|PNG\/JPG\/WebP\/GIF/, name);
    }
  }

  const quoteSrc = readFileSync(join(COMPONENTS_DIR, "ChatMessageQuote.tsx"), "utf8");
  assert.match(quoteSrc, /lazy\(\(\)\s*=>\s*\n?\s*import\("\.\/ChatAttachmentGallery\.tsx"\)/);
  const gallerySrc = readFileSync(join(COMPONENTS_DIR, "ChatAttachmentGallery.tsx"), "utf8");
  assert.match(gallerySrc, /lazy\(\(\)\s*=>\s*\n?\s*import\("\.\/ChatMediaLightbox\.tsx"\)/);

  const cssSrc = readFileSync(join(CONSOLE_ROOT, "src", "styles", "attachments.css"), "utf8");
  assert.doesNotMatch(
    cssSrc,
    /transition\s*:[^;]*\b(?:width|height|max-height|top|left|right|bottom|margin|padding|font-size|border-width|all)\b/i,
  );
});

test("50 images render smoothly in UserMessageBubble & history with collapse/expand and 1..50 lightbox navigation", async t => {
  const ui = await createUiHarness(t);
  const images50 = makeFiftyImageRefs();

  // 1) Lazy-loaded through UserMessageBubble (live + historical message format)
  const bubbleHtml = await ui.renderBubbleAsync({
    text: "请对比这 50 张截图",
    timeLabel: "13:20",
    importedFiles: images50,
    importedFileNames: images50.map(i => i.name),
    onCopy: () => true,
    onQuote: () => {},
    onContextMenu: () => {},
  });
  assert.match(bubbleHtml, /data-att-gallery="true"/);
  assert.match(bubbleHtml, /data-total-images="50"/);
  assert.match(bubbleHtml, /data-visible-images="9"/);
  assert.match(bubbleHtml, /展开全部 50 张图片/);
  assert.match(bubbleHtml, /\+41/);
  assert.equal((bubbleHtml.match(/data-att-image="/g) ?? []).length, ui.helpers.INITIAL_VISIBLE_IMAGES);

  // 2) Expanded shows all 50 image tiles cleanly without errors
  const expandedHtml = ui.renderGallery({ importedFiles: images50, defaultExpanded: true });
  assert.match(expandedHtml, /data-total-images="50"/);
  assert.match(expandedHtml, /data-visible-images="50"/);
  assert.match(expandedHtml, /收起图片（共 50 张）/);
  assert.equal((expandedHtml.match(/data-att-image="/g) ?? []).length, 50);
  assert.match(expandedHtml, /data-att-image="img-50"/);

  const collapsedSlice = ui.helpers.resolveVisibleImages(images50, false);
  assert.equal(collapsedSlice.visible.length, 9);
  assert.equal(collapsedSlice.hiddenCount, 41);
  const expandedSlice = ui.helpers.resolveVisibleImages(images50, true);
  assert.equal(expandedSlice.visible.length, 50);
  assert.equal(expandedSlice.hiddenCount, 0);

  // 3) Lightbox navigation across all 50 images (1/50 -> 2/50 -> wrap back to 50/50)
  const lightboxItems = images50.map(ref => ({
    ref,
    category: "image" as const,
    url: `blob:mock/${ref.id}`,
  }));
  const lbFirst = ui.renderLightbox({
    items: lightboxItems,
    activeIndex: 0,
    onChangeIndex: () => {},
    onClose: () => {},
  });
  assert.match(lbFirst, /data-media-lightbox="true"/);
  assert.match(lbFirst, /第 1 \/ 50 张/);
  assert.match(lbFirst, /photo-01\.png/);
  assert.match(lbFirst, /data-lightbox-prev="true"/);
  assert.match(lbFirst, /data-lightbox-next="true"/);

  const nextIdx = ui.helpers.stepLightboxIndex(0, 1, 50);
  assert.equal(nextIdx, 1);
  const lbSecond = ui.renderLightbox({
    items: lightboxItems,
    activeIndex: nextIdx,
    onChangeIndex: () => {},
    onClose: () => {},
  });
  assert.match(lbSecond, /第 2 \/ 50 张/);
  assert.match(lbSecond, /photo-02\.jpg/);

  const prevWrapIdx = ui.helpers.stepLightboxIndex(0, -1, 50);
  assert.equal(prevWrapIdx, 49);
  const lbLast = ui.renderLightbox({
    items: lightboxItems,
    activeIndex: prevWrapIdx,
    onChangeIndex: () => {},
    onClose: () => {},
  });
  assert.match(lbLast, /第 50 \/ 50 张/);
  assert.match(lbLast, /photo-50\.jpg/);

  // 4) Legacy history without importedFiles still renders simple tags
  const legacyHtml = await ui.renderBubbleAsync({
    text: "旧记录",
    importedFileNames: ["old-note.md"],
    onCopy: () => true,
    onQuote: () => {},
    onContextMenu: () => {},
  });
  assert.match(legacyHtml.replace(/<!-- -->/g, ""), /附件：old-note\.md/);

  // 5) 50-image batch on-demand media loading stays bounded (<= 4 concurrent) and returns valid URLs
  clearImportedMediaCache();
  let activeLoads = 0;
  let peakLoads = 0;
  const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const stableTransport = {
    async readImportChunk(id: string) {
      activeLoads += 1;
      peakLoads = Math.max(peakLoads, activeLoads);
      await new Promise(resolve => setTimeout(resolve, 2));
      activeLoads -= 1;
      return {
        id,
        offsetBytes: 0,
        nextOffsetBytes: pngBytes.length,
        sizeBytes: pngBytes.length,
        dataBase64: pngBytes.toString("base64"),
        done: true,
      };
    },
  };
  const fiftySmallRefs = images50.map(ref => ({ ...ref, sizeBytes: pngBytes.length }));
  const loadedUrls = await Promise.all(fiftySmallRefs.map(ref => loadImportedMediaObjectUrl(ref, stableTransport)));
  assert.equal(loadedUrls.filter(u => Boolean(u?.startsWith("blob:"))).length, 50);
  assert.ok(peakLoads > 0 && peakLoads <= 4, `expected concurrency <= 4, got ${peakLoads}`);
  clearImportedMediaCache();
});

test("video attachments render playable video controls in chat, lightbox, and fail gracefully in plain Chinese", async t => {
  const ui = await createUiHarness(t);
  const demo = createDemoTransport("empty");
  t.after(() => clearImportedMediaCache());

  const videoPayload = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const stored = await demo.putImport!({
    name: "walkthrough.mp4",
    mediaType: "video/mp4",
    encoding: "base64",
    data: videoPayload.toString("base64"),
    autoTransform: true,
  });
  const videoRef = toImportedFileRef(stored.item);

  // On-demand chunk assembly yields a playable blob URL
  const mediaTransport = {
    readImportChunk: demo.readImportChunk!,
    readImport: demo.readImport!,
  };
  const blobUrl = await loadImportedMediaObjectUrl(videoRef, mediaTransport);
  assert.ok(blobUrl && blobUrl.startsWith("blob:"));

  // Chat bubble (and historical turn) renders <video controls playsInline preload="metadata">
  const bubbleHtml = await ui.renderBubbleAsync({
    text: "请看这段录屏",
    importedFiles: [videoRef],
    onCopy: () => true,
    onQuote: () => {},
    onContextMenu: () => {},
  }, { mediaTransport });
  assert.match(bubbleHtml, /data-att-video="/);
  assert.match(bubbleHtml, /<video[^>]*controls/);
  assert.match(bubbleHtml, /preload="metadata"/);
  assert.match(bubbleHtml, /walkthrough\.mp4/);
  assert.match(bubbleHtml, /放大播放/);

  // Lightbox video playback mode
  const videoLightbox = ui.renderLightbox({
    items: [{ ref: videoRef, category: "video", url: blobUrl }],
    activeIndex: 0,
    onChangeIndex: () => {},
    onClose: () => {},
  });
  assert.match(videoLightbox, /<video[^>]*controls/);
  assert.match(videoLightbox, /autoPlay=""|autoplay=""/i);

  // File preview pane recognizes video badge
  const previewHtml = ui.renderImportPreview({
    item: stored.item,
    busyKey: null,
    onMobileBack: () => {},
    onReadImport: async () => null,
    onRemoveImport: async () => true,
  }, { mediaTransport });
  assert.match(previewHtml, />视频</);

  // Video load failure degrades to plain Chinese with retry button and no English error codes
  const brokenUrl = await loadImportedMediaObjectUrl(videoRef, {
    readImportChunk: async () => null,
    readImport: async () => null,
  });
  assert.equal(brokenUrl, null);
  const failedCardHtml = ui.renderVideoCard({
    item: videoRef,
    transport: null,
    initialFailed: true,
    onExpand: () => {},
  });
  assert.match(failedCardHtml, /data-att-video-error="true"/);
  assert.match(failedCardHtml, /暂时无法播放/);
  assert.match(failedCardHtml, /重新加载/);
  assert.doesNotMatch(failedCardHtml, /ENOENT|bad_request|Error:|undefined|null/);
});

test("mixed images, videos, and ordinary files (.zip/.pdf/.docx/.xlsx/.txt/.ts) all render without extension allowlist", async t => {
  const ui = await createUiHarness(t);
  const mixed: readonly ImportedFileRef[] = [
    makeRef("f-img", "ui-shot.png", "image/png", 120_000),
    makeRef("f-vid", "bug-repro.mov", "video/quicktime", 2_500_000),
    makeRef("f-zip", "logs.zip", "application/zip", 880_000),
    makeRef("f-pdf", "spec.pdf", "application/pdf", 512_000),
    makeRef("f-doc", "report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 96_000),
    makeRef("f-xls", "budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 64_000),
    makeRef("f-txt", "notes.txt", "text/plain", 4_096),
    makeRef("f-ts", "index.ts", "text/plain", 8_192),
  ];

  const html = ui.renderGallery({ importedFiles: mixed, onPreviewImport: () => {} });
  assert.match(html, /data-att-image="f-img"/);
  assert.match(html, /data-att-video="f-vid"/);
  for (const id of ["f-zip", "f-pdf", "f-doc", "f-xls", "f-txt", "f-ts"]) {
    assert.match(html, new RegExp(`data-att-file="${id}"`));
  }
  assert.match(html, /logs\.zip/);
  assert.match(html, /spec\.pdf/);
  assert.match(html, /report\.docx/);
  assert.match(html, /budget\.xlsx/);

  const counts = ui.helpers.countAttachmentsByCategory(mixed);
  assert.deepEqual(counts, { imageCount: 1, videoCount: 1, fileCount: 6 });
  assert.equal(resolveAttachmentFallbackPrompt(counts), "请查看我发送的图片、视频和附带的文件");

  // Validation only blocks empty files, never rejects > 50 MB or arbitrary extensions upfront
  assert.match(ui.helpers.validateChatAttachmentFile(new File([], "empty.zip")) ?? "", /空的/);
  const oversizedStub = { name: "movie.mkv", size: ATTACHMENT_MAX_FILE_BYTES + 1024, type: "video/x-matroska" } as File;
  assert.equal(ui.helpers.validateChatAttachmentFile(oversizedStub), null);

  // Picker wording uses contract constants cleanly
  const pickerHtml = ui.renderPicker({
    importedFiles: [] as readonly ImportedFileSummary[],
    artifacts: [],
    pendingImageIds: [],
    selectedImportIds: [],
    selectedArtifactIds: [],
    busyKey: null,
    onPickLocalFiles: async () => {},
    onToggleImport: () => {},
    onRemovePendingImage: () => {},
    onPreviewImport: () => {},
    onRemoveImport: async () => true,
    onToggleArtifact: () => {},
    onClose: () => {},
  });
  assert.match(pickerHtml, new RegExp(formatAttachmentBytes(ATTACHMENT_MAX_FILE_BYTES)));
  assert.match(pickerHtml, new RegExp(`每条最多 ${ATTACHMENT_MAX_COUNT} 个`));
});

test("over-50 attachments display plain-Chinese bundling hint and normalize before send without losing drafts on failure", async t => {
  const ui = await createUiHarness(t);
  const demo = createDemoTransport("empty");

  // 1) Composer bar with 55 pending items stays compact and shows plain Chinese overflow notice
  const pending55 = Array.from({ length: ATTACHMENT_MAX_COUNT + 5 }, (_, idx) => {
    const ref = makeRef(`p-${idx + 1}`, idx === 0 ? "clip.mp4" : `pic-${idx + 1}.png`, idx === 0 ? "video/mp4" : "image/png", 64_000);
    return {
      id: ref.id,
      name: ref.name,
      previewUrl: idx === 0 ? "" : `blob:local/${ref.id}`,
      category: idx === 0 ? ("video" as const) : ("image" as const),
      ref,
    };
  });
  const barHtml = ui.renderImageBar({
    images: pending55,
    uploading: false,
    modelSupportsImage: true,
    onRemove: () => {},
    onClearAll: () => {},
  });
  assert.equal((barHtml.match(/data-chat-img-id="/g) ?? []).length, ui.helpers.COMPOSER_PREVIEW_LIMIT);
  assert.match(barHtml, /展开全部 55 个/);
  assert.match(barHtml, /一键清空/);
  assert.match(barHtml, /data-chat-overflow-hint="true"/);
  assert.match(barHtml, /当前已选 55 个附件，超出每条 50 个上限，发送时会自动帮您打包整理/);
  assert.match(barHtml, /data-chat-media-kind="video"/);

  // Even 55 non-image documents still trigger overflow notice via extraCount
  const docsOnlyOverflowHtml = ui.renderImageBar({
    images: [],
    extraCount: 55,
    uploading: false,
    modelSupportsImage: true,
    onRemove: () => {},
  });
  assert.match(docsOnlyOverflowHtml, /当前已选 55 个附件，超出每条 50 个上限/);

  // 2) Real over-50 batch normalization succeeds and shrinks count <= 50
  const uploadedRefs: ImportedFileRef[] = [];
  for (let i = 0; i < ATTACHMENT_MAX_COUNT + 5; i += 1) {
    const saved = await demo.putImport!({
      name: `doc-${i + 1}.txt`,
      mediaType: "text/plain",
      encoding: "base64",
      data: Buffer.from(`sample content ${i + 1}`).toString("base64"),
      autoTransform: true,
    });
    uploadedRefs.push(toImportedFileRef(saved.item));
  }
  const okResult = await ui.helpers.prepareOutgoingAttachments(uploadedRefs, demo.normalizeImportBatch);
  assert.equal(okResult.ok, true);
  if (okResult.ok) {
    assert.ok(okResult.items.length > 0 && okResult.items.length <= ATTACHMENT_MAX_COUNT);
  }

  // 3) Normalization failure keeps caller drafts untouched and yields plain Chinese advice (no error codes)
  const notices: string[] = [];
  const failResult = await ui.helpers.prepareOutgoingAttachments(
    uploadedRefs,
    async () => ({
      ok: false,
      reason: "batch_too_large",
      originalBytes: 60 * 1024 * 1024,
      limitBytes: ATTACHMENT_MAX_FILE_BYTES,
      originalCount: 55,
      limitCount: ATTACHMENT_MAX_COUNT,
      message: "这次一共选了 55 个附件，打包后仍超过单个 50 兆字节上限，请分成两次发送。",
    }),
    msg => notices.push(msg),
  );
  assert.equal(failResult.ok, false);
  assert.equal(uploadedRefs.length, 55);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /55|50 兆字节/);
  assert.doesNotMatch(notices[0]!, /batch_too_large|file_too_large|importedFiles|ATTACHMENT_MAX/i);

  // Null/exception failure also produces plain Chinese guidance with size & limit
  const crashNotices: string[] = [];
  const crashResult = await ui.helpers.prepareOutgoingAttachments(
    uploadedRefs,
    async () => { throw new Error("ECONNRESET"); },
    msg => crashNotices.push(msg),
  );
  assert.equal(crashResult.ok, false);
  assert.equal(crashNotices.length, 1);
  assert.match(crashNotices[0]!, /55 个附件/);
  assert.match(crashNotices[0]!, /50 个上限/);
  assert.match(crashNotices[0]!, /保留全部附件/);
  assert.doesNotMatch(crashNotices[0]!, /ECONNRESET|Error|batch_too_large/i);
});
