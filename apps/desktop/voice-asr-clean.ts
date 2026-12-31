const events = new Set([
  "音乐", "背景音乐", "掌声", "鼓掌", "笑声", "噪声", "噪音", "静音", "空白音频", "空白_音频", "听不清",
  "applause", "music", "background music", "laughter", "laugh", "noise", "silence", "blank_audio", "inaudible",
]);
const hallucinations = new Set([
  "谢谢观看", "感谢观看", "感谢收看", "谢谢收看", "谢谢大家观看", "感谢大家的观看", "字幕由amara.org社区提供",
  "thank you for watching", "thanks for watching", "thanks for listening", "please subscribe", "subscribe",
  "subtitles by the amara.org community", "amara.org", "ご視聴ありがとうございました", "mbc 뉴스 이덕영입니다",
]);

/** Match complete recognizer boilerplate, not words mentioned inside a real command. */
export function isAsrHallucination(text: string): boolean {
  const sentence = text.replace(/^[\p{P}\s]+|(?<![\p{P}\s])[\p{P}\s]+$/gu, "").toLowerCase();
  return hallucinations.has(sentence) || /^(?:字幕由.{1,20}提供|请不吝点赞.{0,20}订阅.{0,20}转发.*)$/u.test(sentence);
}

export function cleanAsrText(raw: string): string {
  const text = raw.replace(/[\u200B-\u200D\uFEFF]/gu, "").replace(/\p{Cc}/gu, " ")
    .replace(/<([|｜])[^<>]*?\1>/gu, " ")
    .replace(/♪[^♪]*♪/gu, " ")
    .replace(/\[([^\[\]]{1,40})\]|\(([^()]{1,40})\)|【([^【】]{1,40})】|（([^（）]{1,40})）/gu,
      (tag, square, paren, corner, wide) => events.has((square ?? paren ?? corner ?? wide).trim().toLowerCase()) ? " " : tag)
    .replace(/\s+/gu, " ").trim();
  return /[\p{L}\p{N}]/u.test(text) && !isAsrHallucination(text) ? text : "";
}
