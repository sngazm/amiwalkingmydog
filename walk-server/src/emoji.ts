/** 1文字に見える絵文字の、最大の長さ。家族や旗は、いくつもの符号の組み合わせでできている。 */
const MAX_LENGTH = 40;
const PARTS = /^[\p{Emoji}\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\u20e3\u{e0020}-\u{e007f}]+$/u;
const CORE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;
const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

/** 絵文字ちょうど1つか。本人のアプリにそのまま出るので、文字や複数の絵文字は受け取らない。 */
export function isEmoji(v: unknown): v is string {
  if (typeof v !== "string" || v.length > MAX_LENGTH || !PARTS.test(v) || !CORE.test(v)) return false;
  return [...segmenter.segment(v)].length === 1;
}
