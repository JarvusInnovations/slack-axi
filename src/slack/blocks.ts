import { markdownToBlocks } from "@jarvus/mack";
import type { KnownBlock } from "@slack/web-api";
import { protectSlackTokens, restoreSlackTokens, splitOnTokens } from "./mrkdwn.js";

/**
 * Outgoing rendering, bot mode: Markdown → Block Kit, chunked the way claude-assist posts
 * (`packages/chat/src/index.ts` → chunkBlocks/postResponse). See specs/behaviors/mrkdwn.md.
 */

/** Slack's per-message block limit. */
export const MAX_BLOCKS_PER_MESSAGE = 50;
/** The `text` fallback on the first chunk is the Markdown source, capped here. */
export const FALLBACK_TEXT_MAX = 3000;

export interface BlocksRendering {
  /** Block chunks, each postable as one message. */
  chunks: KnownBlock[][];
  /** `text` fallback for the first chunk (notifications/search); later chunks use `(continued)`. */
  fallbackText: string;
}

/**
 * Split blocks into message-sized chunks: at most 50 blocks each, at most one `table` block each, and a
 * flush right after a table so the next table starts its own message.
 */
export function chunkBlocks(blocks: KnownBlock[]): KnownBlock[][] {
  const chunks: KnownBlock[][] = [];
  let current: KnownBlock[] = [];
  for (const block of blocks) {
    const isTable = (block as { type: string }).type === "table";
    const currentHasTable = current.some((b) => (b as { type: string }).type === "table");
    if (current.length >= MAX_BLOCKS_PER_MESSAGE || (isTable && currentHasTable)) {
      if (current.length > 0) chunks.push(current);
      current = [];
    }
    current.push(block);
    if (isTable) {
      chunks.push(current);
      current = [];
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Render Markdown to chunked Block Kit, protecting Slack-native tokens through the parser.
 *
 * Escaping follows the target (specs/behaviors/mrkdwn.md, "Escaping by target"): the renderer
 * escapes `&`, `<`, `>` once and only into mrkdwn text objects; rich_text elements, plain_text and
 * raw_text carry the text as written. Protected tokens go back the same way: verbatim into text
 * fields, and as `user` / `channel` / `usergroup` / `broadcast` / `link` elements in rich_text
 * prose, where `<@U…>` as text would be shown literally and notify nobody.
 */
export async function renderBlocks(markdown: string): Promise<BlocksRendering> {
  const { text, tokens } = protectSlackTokens(markdown);
  const blocks = (await markdownToBlocks(text)) as unknown as Json[];
  const withElements = blocks.map((b) => splitRichTextTokens(b, tokens)) as unknown[];
  const restored = JSON.parse(
    restoreSlackTokens(
      JSON.stringify(withElements),
      tokens.map((t) => JSON.stringify(t).slice(1, -1)),
    ),
  ) as KnownBlock[];
  return { chunks: chunkBlocks(restored), fallbackText: fallbackTextFor(markdown) };
}

type Json = { [key: string]: unknown };
type Style = Record<string, boolean>;

/** The three entities Slack decodes in mrkdwn, and nothing else. */
export function decodeMrkdwnEntities(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** Escape `&`, `<`, `>` for a mrkdwn text object. */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The rich_text element for a Slack-native token, or undefined when it has none (it then stays
 * text). Mention styles cannot include `code`.
 */
export function tokenElement(token: string, style?: Style): Json | undefined {
  const styled = (el: Json): Json => {
    if (!style) return el;
    const { code: _code, ...rest } = style;
    return Object.keys(rest).length > 0 ? { ...el, style: rest } : el;
  };
  let m: RegExpExecArray | null;
  if ((m = /^<@(U[A-Z0-9]+)(?:\|[^>]*)?>$/.exec(token))) {
    return styled({ type: "user", user_id: m[1] });
  }
  if ((m = /^<#(C[A-Z0-9]+)(?:\|[^>]*)?>$/.exec(token))) {
    return styled({ type: "channel", channel_id: m[1] });
  }
  if ((m = /^<!(here|channel|everyone)(?:\|[^>]*)?>$/.exec(token))) {
    return styled({ type: "broadcast", range: m[1] });
  }
  if ((m = /^<!subteam\^([A-Z0-9]+)(?:\|[^>]*)?>$/.exec(token))) {
    return styled({ type: "usergroup", usergroup_id: m[1] });
  }
  if ((m = /^<(https?:\/\/[^|>]+)(?:\|([^>]*))?>$/.exec(token))) {
    // The writer typed mrkdwn, where `&amp;` means `&`; a link element holds the literal URL.
    const label = m[2] ? decodeMrkdwnEntities(m[2]) : undefined;
    return {
      type: "link",
      url: decodeMrkdwnEntities(m[1]),
      ...(label ? { text: label } : {}),
      ...(style ? { style } : {}),
    };
  }
  return undefined;
}

/**
 * In rich_text sections and quotes (list items are sections), split protected-token placeholders
 * out of prose `text` elements into their own elements. Code-styled text and preformatted blocks
 * are left alone: a token the writer put inside code stays literal.
 */
function splitRichTextTokens(node: Json, tokens: string[]): Json {
  if (tokens.length === 0) return node;
  const out: Json = { ...node };
  if (Array.isArray(node.elements)) {
    const isProse = node.type === "rich_text_section" || node.type === "rich_text_quote";
    out.elements = (node.elements as Json[]).flatMap((child) => {
      if (!isProse) return [splitRichTextTokens(child, tokens)];
      const style = child.style as Style | undefined;
      if (child.type !== "text" || style?.code) return [child];
      return splitOnTokens(child.text as string, tokens).map((part) => {
        if ("text" in part) return { ...child, text: part.text };
        return tokenElement(part.token, style) ?? { ...child, text: part.token };
      });
    });
  }
  return out;
}

/** First 3000 chars of the source, for the first chunk's `text`. */
export function fallbackTextFor(markdown: string): string {
  return markdown.slice(0, FALLBACK_TEXT_MAX);
}

/** One rich_text element as mrkdwn: prose escaped, code as written, tokens in Slack form. */
function richElementMrkdwn(el: Json): string {
  const style = el.style as Style | undefined;
  switch (el.type) {
    case "text":
      return style?.code ? `\`${el.text as string}\`` : escapeMrkdwn(el.text as string);
    case "link": {
      const url = (el.url as string).replace(/&/g, "&amp;").replace(/\|/g, "%7C");
      return el.text ? `<${url}|${escapeMrkdwn(el.text as string)}>` : `<${url}>`;
    }
    case "user":
      return `<@${el.user_id as string}>`;
    case "channel":
      return `<#${el.channel_id as string}>`;
    case "usergroup":
      return `<!subteam^${el.usergroup_id as string}>`;
    case "broadcast":
      return `<!${el.range as string}>`;
    default:
      return typeof el.text === "string" ? escapeMrkdwn(el.text) : "";
  }
}

/** One rich_text element as the reader sees it: the literal text, a mention as `@U…`. */
function richElementDisplay(el: Json): string {
  switch (el.type) {
    case "link":
      return (el.text as string | undefined) ?? (el.url as string);
    case "user":
      return `@${el.user_id as string}`;
    case "channel":
      return `#${el.channel_id as string}`;
    case "usergroup":
      return `@${el.usergroup_id as string}`;
    case "broadcast":
      return `@${el.range as string}`;
    default:
      return typeof el.text === "string" ? el.text : "";
  }
}

/** A rich_text block's lines, each element rendered by `render`. */
function richTextLines(block: Json, render: (el: Json) => string, mrkdwn: boolean): string[] {
  const inline = (sub: Json) => ((sub.elements as Json[]) ?? []).map(render).join("");
  return ((block.elements as Json[]) ?? []).flatMap((sub) => {
    switch (sub.type) {
      case "rich_text_list": {
        const indent = "    ".repeat((sub.indent as number | undefined) ?? 0);
        return ((sub.elements as Json[]) ?? []).map(
          (item, i) => `${indent}${sub.style === "ordered" ? `${i + 1}.` : "•"} ${inline(item)}`,
        );
      }
      case "rich_text_preformatted":
        // Code is written as is, the way human mode writes it into mrkdwn.
        return mrkdwn
          ? [`\`\`\`\n${((sub.elements as Json[]) ?? []).map(richElementDisplay).join("")}\n\`\`\``]
          : [inline(sub)];
      case "rich_text_quote":
        return inline(sub)
          .split("\n")
          .map((l) => `> ${l}`);
      default:
        return [inline(sub)];
    }
  });
}

/**
 * The text content of a chunk's blocks as mrkdwn, joined — the plain-text fallback when Slack
 * rejects blocks. Section text is already mrkdwn; headers and rich_text are converted and escaped.
 */
export function blocksText(chunk: KnownBlock[]): string {
  return (chunk as unknown as Json[])
    .map((b) => {
      const text = b.text as { type?: string; text?: string } | undefined;
      if (b.type === "rich_text") return richTextLines(b, richElementMrkdwn, true).join("\n");
      if (typeof text?.text !== "string") return "";
      return text.type === "plain_text" ? `*${escapeMrkdwn(text.text)}*` : text.text;
    })
    .filter(Boolean)
    .join("\n\n");
}

/**
 * What a reader sees for one block, as plain characters: mrkdwn with Slack's three entities
 * decoded, everything else as written. Formatting marks in mrkdwn (`*`, `_`, `` ` ``) are left in.
 * Feeds `--preview`/the draft echo, and the round-trip tests.
 */
export function blockDisplay(block: KnownBlock): string {
  const b = block as unknown as Json;
  if (b.type === "rich_text") return richTextLines(b, richElementDisplay, false).join("\n");
  if (b.type === "table") {
    return ((b.rows as Json[][]) ?? [])
      .map((row) => row.map((cell) => (cell.text as string) ?? "").join(" | "))
      .join("\n");
  }
  const text = b.text as { type?: string; text?: string } | undefined;
  if (typeof text?.text !== "string") return `(${b.type as string})`;
  return text.type === "mrkdwn" ? mrkdwnDisplay(text.text) : text.text;
}

/**
 * mrkdwn as the reader sees it: control sequences become what Slack shows for them (a link's
 * label or URL, a mention as `@U…`), then `&amp;`, `&lt;`, `&gt;` decode.
 */
function mrkdwnDisplay(text: string): string {
  const shown = text.replace(/<([^<>]*)>/g, (_m, inner: string) => {
    const [target, label] = inner.split("|", 2);
    if (label !== undefined && !/^[@#!]/.test(target)) return label;
    if (target.startsWith("@")) return label ? `@${label}` : target;
    if (target.startsWith("#")) return label ? `#${label}` : target;
    if (/^!(here|channel|everyone)$/.test(target)) return `@${target.slice(1)}`;
    if (target.startsWith("!")) return label ?? target;
    return target;
  });
  return decodeMrkdwnEntities(shown);
}

/** `blocks: 7 in 2 chunk(s)` plus each chunk's block types, for the draft echo and --preview. */
export function summarizeBlocks(chunks: KnownBlock[][]): Record<string, unknown> {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  return {
    blocks: `${total} in ${chunks.length} chunk(s)`,
    chunks: chunks.map(
      (c, i) => `${i + 1}: ${c.map((b) => (b as { type: string }).type).join(", ")}`,
    ),
  };
}
