import { describe, expect, it } from "vitest";
import { blockDisplay, blocksText, renderBlocks, tokenElement } from "../src/slack/blocks.js";
import { renderMrkdwn } from "../src/slack/mrkdwn.js";
import { describeOutgoing, renderOutgoing } from "../src/commands/write.js";

/*
 * Escaping by target (specs/behaviors/mrkdwn.md). Slack decodes `&amp;`, `&lt;`, `&gt;` in mrkdwn
 * text objects and shows rich_text elements, plain_text and raw_text as written. The matrix below
 * pins the exact bot-mode block JSON for each Markdown context × value, and a round trip checks
 * that what a reader would see contains what the writer wrote.
 */

const mrkdwn = (text: string) => [{ type: "section", text: { type: "mrkdwn", text } }];
const t = (text: string) => ({ type: "text", text });
const code = (text: string) => ({ type: "text", text, style: { code: true } });
const rich = (...elements: object[]) => [
  { type: "rich_text", elements: [{ type: "rich_text_section", elements }] },
];
const pre = (text: string) => [
  { type: "rich_text", elements: [{ type: "rich_text_preformatted", elements: [t(text)] }] },
];
const bullet = (...elements: object[]) => [
  {
    type: "rich_text",
    elements: [
      {
        type: "rich_text_list",
        style: "bullet",
        elements: [{ type: "rich_text_section", elements }],
      },
    ],
  },
];
const header = (text: string) => [{ type: "header", text: { type: "plain_text", text } }];
const cell = (text: string) => [
  {
    type: "table",
    rows: [[{ type: "raw_text", text: "h" }], [{ type: "raw_text", text }]],
    column_settings: [{ align: "left" }],
  },
];

const URL = "https://x.test/?a=1&b=2";
const LINK = "<https://x.test/?a=1&amp;b=2|https://x.test/?a=1&amp;b=2>";
const MENTION = "<@U0TEST0001>";
const user = { type: "user", user_id: "U0TEST0001" };
const link = { type: "link", url: URL, text: URL };

/** The values a writer types. */
const VALUES = {
  placeholder: "<id>",
  and: "a && b",
  gt: "x > y",
  typedEntity: "&amp;",
  url: URL,
  mention: MENTION,
} as const;
type Value = keyof typeof VALUES;

/** Markdown context → the Markdown for a value, the exact blocks per value, and what a reader sees. */
const CONTEXTS: Record<
  string,
  {
    md: (v: string) => string;
    blocks: Record<Value, unknown>;
    sees?: Partial<Record<Value, string>>;
  }
> = {
  paragraph: {
    md: (v) => `see ${v} now`,
    blocks: {
      placeholder: mrkdwn("see &lt;id&gt; now"),
      and: mrkdwn("see a &amp;&amp; b now"),
      gt: mrkdwn("see x &gt; y now"),
      typedEntity: mrkdwn("see &amp; now"),
      url: mrkdwn(`see ${LINK}  now`),
      mention: mrkdwn(`see ${MENTION} now`),
    },
  },
  bold: {
    md: (v) => `**see ${v}**`,
    blocks: {
      placeholder: mrkdwn("*see &lt;id&gt;*"),
      and: mrkdwn("*see a &amp;&amp; b*"),
      gt: mrkdwn("*see x &gt; y*"),
      typedEntity: mrkdwn("*see &amp;*"),
      url: mrkdwn(`*see ${LINK} *`),
      mention: mrkdwn(`*see ${MENTION}*`),
    },
  },
  italic: {
    md: (v) => `_see ${v}_`,
    blocks: {
      placeholder: mrkdwn("_see &lt;id&gt;_"),
      and: mrkdwn("_see a &amp;&amp; b_"),
      gt: mrkdwn("_see x &gt; y_"),
      typedEntity: mrkdwn("_see &amp;_"),
      url: mrkdwn(`_see ${LINK} _`),
      mention: mrkdwn(`_see ${MENTION}_`),
    },
  },
  inlineCode: {
    md: (v) => `run \`${v}\``,
    blocks: {
      placeholder: rich(t("run "), code("<id>")),
      and: rich(t("run "), code("a && b")),
      gt: rich(t("run "), code("x > y")),
      typedEntity: rich(t("run "), code("&amp;")),
      url: rich(t("run "), code(URL)),
      mention: rich(t("run "), code(MENTION)),
    },
    sees: { typedEntity: "&amp;", mention: MENTION },
  },
  fencedCode: {
    md: (v) => `\`\`\`\n${v}\n\`\`\``,
    blocks: {
      placeholder: pre("<id>"),
      and: pre("a && b"),
      gt: pre("x > y"),
      typedEntity: pre("&amp;"),
      url: pre(URL),
      mention: pre(MENTION),
    },
    sees: { typedEntity: "&amp;", mention: MENTION },
  },
  listItemText: {
    md: (v) => `- see ${v}`,
    blocks: {
      placeholder: bullet(t("see "), t("<id>")),
      and: bullet(t("see a && b")),
      gt: bullet(t("see x > y")),
      typedEntity: bullet(t("see &")),
      url: bullet(t("see "), link),
      mention: bullet(t("see "), user),
    },
  },
  listItemCode: {
    md: (v) => `- run \`${v}\``,
    blocks: {
      placeholder: bullet(t("run "), code("<id>")),
      and: bullet(t("run "), code("a && b")),
      gt: bullet(t("run "), code("x > y")),
      typedEntity: bullet(t("run "), code("&amp;")),
      url: bullet(t("run "), code(URL)),
      mention: bullet(t("run "), code(MENTION)),
    },
    sees: { typedEntity: "&amp;", mention: MENTION },
  },
  quote: {
    md: (v) => `> see ${v}`,
    blocks: {
      placeholder: mrkdwn("see &lt;id&gt;"),
      and: mrkdwn("see a &amp;&amp; b"),
      gt: mrkdwn("see x &gt; y"),
      typedEntity: mrkdwn("see &amp;"),
      url: mrkdwn(`see ${LINK} `),
      mention: mrkdwn(`see ${MENTION}`),
    },
  },
  heading: {
    md: (v) => `# see ${v}`,
    blocks: {
      placeholder: header("see <id>"),
      and: header("see a && b"),
      gt: header("see x > y"),
      typedEntity: header("see &"),
      url: header(`see ${URL}`),
      // #47: plain_text cannot carry a mention; it stays literal text.
      mention: header(`see ${MENTION}`),
    },
    sees: { mention: MENTION },
  },
  tableCell: {
    md: (v) => `| h |\n|---|\n| see ${v} |`,
    blocks: {
      placeholder: cell("see <id>"),
      and: cell("see a && b"),
      gt: cell("see x > y"),
      typedEntity: cell("see &"),
      url: cell(`see ${URL}`),
      // #47: raw_text cannot carry a mention; it stays literal text.
      mention: cell(`see ${MENTION}`),
    },
    sees: { mention: MENTION },
  },
  linkLabel: {
    md: (v) => `[see ${v}](https://x.test/)`,
    blocks: {
      placeholder: mrkdwn("<https://x.test/|see &lt;id&gt;> "),
      and: mrkdwn("<https://x.test/|see a &amp;&amp; b> "),
      gt: mrkdwn("<https://x.test/|see x &gt; y> "),
      typedEntity: mrkdwn("<https://x.test/|see &amp;> "),
      url: mrkdwn("<https://x.test/|see https://x.test/?a=1&amp;b=2> "),
      // #47: a token inside a link label nests `<…|…<@U…>>` and breaks the link.
      mention: mrkdwn(`<https://x.test/|see ${MENTION}> `),
    },
    sees: { mention: "" },
  },
};

/** What the reader should see for a value, outside code: the character a Markdown writer meant. */
const SEES: Record<Value, string> = {
  placeholder: "<id>",
  and: "a && b",
  gt: "x > y",
  typedEntity: "&",
  url: URL,
  mention: "@U0TEST0001",
};

describe("bot-mode escaping matrix: exact blocks", () => {
  for (const [context, spec] of Object.entries(CONTEXTS)) {
    for (const value of Object.keys(VALUES) as Value[]) {
      it(`${context} × ${value}`, async () => {
        const r = await renderBlocks(spec.md(VALUES[value]));
        expect(r.chunks).toEqual([spec.blocks[value]]);
      });
    }
  }
});

describe("bot-mode escaping matrix: round trip", () => {
  for (const [context, spec] of Object.entries(CONTEXTS)) {
    for (const value of Object.keys(VALUES) as Value[]) {
      const sees = spec.sees?.[value] ?? SEES[value];
      if (!sees) continue; // a known-broken placement (#47), pinned above
      it(`${context} × ${value} shows ${JSON.stringify(sees)}`, async () => {
        const r = await renderBlocks(spec.md(VALUES[value]));
        const shown = r.chunks.flat().map(blockDisplay).join("\n");
        expect(shown).toContain(sees);
        expect(shown).not.toMatch(entityUnlessTyped(value, sees));
      });
    }
  }
});

/** A shown entity is a bug unless the writer typed it inside code. */
function entityUnlessTyped(value: Value, sees: string): RegExp {
  return value === "typedEntity" && sees === "&amp;" ? /&(lt|gt);|&amp;amp;/ : /&(amp|lt|gt);/;
}

describe("link URL context", () => {
  it("escapes & in a Markdown link URL once in mrkdwn", async () => {
    const r = await renderBlocks(`[label](${URL})`);
    expect(r.chunks).toEqual([mrkdwn("<https://x.test/?a=1&amp;b=2|label> ")]);
    expect(blockDisplay(r.chunks[0][0])).toBe("label ");
  });
  it("keeps the URL literal in a list item link element", async () => {
    const r = await renderBlocks(`- [label](${URL})`);
    expect(r.chunks).toEqual([bullet({ type: "link", url: URL, text: "label" })]);
  });
  it("percent-encodes characters that would end or split a mrkdwn link", async () => {
    const r = await renderBlocks("[l](https://x.test/?q=x>y|z)");
    expect(r.chunks).toEqual([mrkdwn("<https://x.test/?q=x%3Ey%7Cz|l> ")]);
  });
});

describe("the reported cases", () => {
  it("a list of commands with placeholders shows them as written (ops bot message)", async () => {
    const md =
      "To get access:\n\n- run `tool grant <id>`\n- run `tool access site --add <their address>`\n\nThen reload.";
    const r = await renderBlocks(md);
    expect(r.chunks).toEqual([
      [
        ...mrkdwn("To get access:"),
        {
          type: "rich_text",
          elements: [
            {
              type: "rich_text_list",
              style: "bullet",
              elements: [
                { type: "rich_text_section", elements: [t("run "), code("tool grant <id>")] },
                {
                  type: "rich_text_section",
                  elements: [t("run "), code("tool access site --add <their address>")],
                },
              ],
            },
          ],
        },
        ...mrkdwn("Then reload."),
      ],
    ]);
    const shown = r.chunks[0].map(blockDisplay);
    expect(shown[1]).toBe("• run tool grant <id>\n• run tool access site --add <their address>");
  });
  it("#39: ampersands in an inline code span in a paragraph", async () => {
    const r = await renderBlocks("Run `cd ~/repo && make`");
    expect(r.chunks).toEqual([rich(t("Run "), code("cd ~/repo && make"))]);
    expect(blockDisplay(r.chunks[0][0])).toBe("Run cd ~/repo && make");
  });
});

describe("Slack tokens in rich_text prose (#47, list items)", () => {
  it("splits each token into its element and keeps the surrounding style", async () => {
    const r = await renderBlocks(
      "- **ask <@U0TEST0001>** in <#C0TEST0001|ops> <!here> <!subteam^S0TEST0001|@team> <https://x.test/?a=1&amp;b=2|docs & more>",
    );
    expect(r.chunks).toEqual([
      bullet(
        { type: "text", text: "ask ", style: { bold: true } },
        { type: "user", user_id: "U0TEST0001", style: { bold: true } },
        t(" in "),
        { type: "channel", channel_id: "C0TEST0001" },
        t(" "),
        { type: "broadcast", range: "here" },
        t(" "),
        { type: "usergroup", usergroup_id: "S0TEST0001" },
        t(" "),
        { type: "link", url: URL, text: "docs & more" },
      ),
    ]);
  });
  it("splits a token in a paragraph that renders as rich_text because it holds code", async () => {
    const r = await renderBlocks("<@U0TEST0001> run `make`");
    expect(r.chunks).toEqual([rich(user, t(" run "), code("make"))]);
  });
  it("keeps a token typed inside code literal", async () => {
    const r = await renderBlocks("- `<@U0TEST0001>`");
    expect(r.chunks).toEqual([bullet(code(MENTION))]);
  });
  it("leaves a token with no element as text", () => {
    expect(tokenElement("<!date^1700000000^{date}|today>")).toBeUndefined();
  });
});

describe("invalid_blocks fallback text (mrkdwn)", () => {
  it("escapes rich_text prose, keeps code as written, and writes tokens in Slack form", async () => {
    const r = await renderBlocks(
      "# A & B\n\nsee <id> & go\n\n- run `tool grant <id>` for <@U0TEST0001>\n\n```\na && b\n```",
    );
    expect(blocksText(r.chunks[0])).toBe(
      [
        "*A &amp; B*",
        "see &lt;id&gt; &amp; go",
        "• run `tool grant <id>` for <@U0TEST0001>",
        "```\na && b\n```",
      ].join("\n\n"),
    );
  });
});

describe("--preview and the draft echo show what the reader will see", () => {
  it("bot mode lists each block as displayed", async () => {
    const out = await renderOutgoing("bot", "Run `a && b`\n\n- grant `<id>`\n\nx & y", false);
    const shown = describeOutgoing("bot", out, false);
    expect(shown.shows).toEqual(["Run a && b", "• grant <id>", "x & y"]);
  });
});

describe("human mode does not regress", () => {
  // Human mode sends one mrkdwn `text`; slackify-markdown escapes prose and leaves code as written.
  const cases: Array<[string, string]> = [
    ["a && b < c > d", "a &amp;&amp; b &lt; c &gt; d"],
    ["Run `cd ~/repo && make`", "Run `cd ~/repo && make`"],
    ["- run `tool grant <id>`", "•   run `tool grant <id>`"],
    ["```\nif (a && b < c) {}\n```", "```\nif (a && b < c) {}\n```"],
    ["typed &amp; and `&amp;`", "typed &amp; and `&amp;`"],
    ["[a & b](https://x.test/?a=1&b=2)", "<https://x.test/?a=1&b=2|a &amp; b>"],
    ["# A & B", "*A &amp; B*"],
    ["> quote & x", "> quote &amp; x"],
    ["hi <@U0TEST0001> and <!here>", "hi <@U0TEST0001> and <!here>"],
  ];
  for (const [md, expected] of cases) {
    it(JSON.stringify(md), () => {
      expect(renderMrkdwn(md).replace(/​/g, "")).toBe(expected);
    });
  }
  it("renders through renderOutgoing without blocks", async () => {
    const out = await renderOutgoing("human", "x & `y && z`", false);
    expect(out).toEqual({ text: "x &amp; `y && z`" });
  });
});
