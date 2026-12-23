/** Documentation figures for Pi Models. Draw with: node scripts/pi/figures/draw.mjs pi-models */
import { FULL, split } from "../../../scripts/pi/figures/grid.mjs";

/** Two windows of the same size, with room for an arrow between them. */
const [LEFT, RIGHT] = split(FULL, 2, 64);

const STORED = { value: "✓ stored", good: true };
const FREE = { value: "• not configured" };
const LOGIN = [
  { name: "Anthropic", state: STORED },
  { name: "Anthropic · account 2", state: STORED },
  { name: "Anthropic · account 3", state: FREE, chosen: true },
  { name: "DeepSeek", state: STORED },
  { name: "DeepSeek · API key 2", state: FREE },
];
const MODELS = [
  { name: "claude-opus", state: { value: "[anthropic]" } },
  { name: "claude-opus · account 2", state: { value: "[anthropic-sub-2]" } },
  { name: "claude-opus · account 3", state: { value: "[anthropic-sub-3]" }, chosen: true },
  { name: "deepseek-chat", state: { value: "[deepseek]" } },
];

function accounts({ arrow, card, pal, text, windowFrame }) {
  const list = (at, title, rows) => [
    windowFrame({ x: at.x, y: 104, width: at.width, height: 212, title, panel: true }),
    rows.map(({ chosen, name, state }, index) => {
      const cy = 164 + index * 32;
      return [
        chosen && card({ x: at.x + 8, y: cy - 15, width: at.width - 16, height: 30, radius: 8, tone: "soft" }),
        chosen && text({ x: at.x + 20, cy, value: "→", color: pal.accent }),
        text({ x: at.x + 42, cy, value: name, bold: chosen, color: chosen ? pal.accent : pal.body }),
        text({
          x: at.right - 20,
          cy,
          value: state.value,
          size: 13,
          color: state.good ? pal.good : pal.muted,
          anchor: "end",
        }),
      ];
    }),
  ];
  return [
    list(LEFT, "/login", LOGIN),
    list(RIGHT, "/model", MODELS),
    arrow({
      from: [LEFT.right + 10, 228],
      to: [RIGHT.x - 10, 228],
      label: { en: "sign in", zh: "登录" },
      color: pal.solid,
    }),
  ];
}

const KEYS = ["google", "google-api-2", "google-api-3"];
/** A request every five seconds; the one after fifteen seconds meets the limit of the first key. */
const EVERY = 5;
const UNTIL = 90;
const LIMIT = { at: 15, rest: 60 };

/** Which key answers each request: the keys take turns, and one that rests is skipped, as in src/decisions/key-pool.ts. */
function requests() {
  let restingUntil = 0;
  return Array.from({ length: UNTIL / EVERY + 1 }, (_, turn) => {
    const at = turn * EVERY;
    if (at === LIMIT.at) restingUntil = at + LIMIT.rest;
    const key = turn % KEYS.length;
    return { at, key: key === 0 && at < restingUntil ? 1 : key };
  });
}

function decisionsPool({ arrow, card, dot, pal, rule, text }) {
  const x = (time) => 184 + time * (600 / UNTIL);
  const lane = (key) => 132 + key * 60;
  const [limited, back] = [x(LIMIT.at), x(LIMIT.at + LIMIT.rest)];
  const cross = [-3.5, 3.5].map((way) =>
    rule({ from: [limited - 3.5, lane(0) - way], to: [limited + 3.5, lane(0) + way], color: pal.card, width: 1.8 }),
  );
  return [
    KEYS.map((name, key) => [
      card({ x: FULL.x, y: lane(key) - 26, width: FULL.width, height: 52, tone: "card" }),
      text({ x: 48, cy: lane(key), value: name, size: 13, mono: true, color: pal.ink }),
      rule({ from: [x(0), lane(key)], to: [key ? x(UNTIL) : limited, lane(key)] }),
    ]),
    rule({ from: [back, lane(0)], to: [x(UNTIL), lane(0)] }),
    card({ x: limited + 16, y: lane(0) - 15, width: back - limited - 32, height: 30, radius: 8, tone: "bad" }),
    text({
      x: (limited + back) / 2,
      cy: lane(0),
      value: { en: "429 · rests for 60 s", zh: "429 · 休息 60 秒" },
      size: 13,
      color: pal.bad,
      anchor: "middle",
    }),
    arrow({ from: [limited, lane(0) + 12], to: [limited, lane(1) - 11], color: pal.bad }),
    requests().map(({ at, key }) => dot({ cx: x(at), cy: lane(key), r: 6 })),
    dot({ cx: limited, cy: lane(0), r: 8.5, color: pal.bad }),
    cross,
    [0, 15, 30, 45, 60, 75, 90].map((time) =>
      text({ x: x(time), cy: 302, value: `${time} s`, size: 13, color: pal.muted, anchor: "middle" }),
    ),
  ];
}

const OUTPUT = [
  { value: "$ env | grep GOOGLE", quiet: true },
  { secret: true },
  { value: "MODEL=gemini-pro" },
  { value: "STATUS=200 OK" },
];

function credentialGuard({ arrow, card, pal, text, windowFrame }) {
  const panel = (at, title, secret, tone, color, note) => [
    windowFrame({ x: at.x, y: 104, width: at.width, height: 160, title, panel: true }),
    OUTPUT.map((line, index) => {
      const cy = 164 + index * 26;
      const value = line.secret ? ["KEY=", { value: secret, bold: true, color }] : line.value;
      return [
        line.secret && card({ x: at.x + 8, y: cy - 13, width: at.width - 16, height: 26, radius: 6, tone }),
        text({ x: at.x + 20, cy, value, size: 13, mono: true, color: line.quiet ? pal.muted : pal.ink }),
      ];
    }),
    text({ x: at.x + 20, cy: 290, value: note, size: 13, color: pal.muted }),
  ];
  return [
    panel(LEFT, { en: "What the tool prints", zh: "工具输出的原文" }, "AIzaSyD8kQ9x...7mN2", "bad", pal.bad, {
      en: "neither saved nor sent",
      zh: "不保存，也不发送",
    }),
    panel(
      RIGHT,
      { en: "What Pi goes on with", zh: "Pi 接着使用的内容" },
      "[redacted: google credential]",
      "good",
      pal.good,
      {
        en: "goes into the session file and to the model",
        zh: "写入会话文件，并发给模型",
      },
    ),
    arrow({
      from: [LEFT.right + 10, 190],
      to: [RIGHT.x - 10, 190],
      label: { en: "guard", zh: "守卫" },
      color: pal.solid,
    }),
  ];
}

export const figures = [
  {
    id: "accounts",
    height: 348,
    title: {
      en: "Sign in to the next slot, pick any account in /model",
      zh: "登录下一个槽位，在 /model 中按账号选用",
    },
    subtitle: {
      en: "A provider you are signed in to offers its next slot in /login; its models then join /model.",
      zh: "登录过的服务商会在 /login 里给出下一个空位。再登录后，它的模型就出现在 /model 里。",
    },
    render: accounts,
  },
  {
    id: "decisions-pool",
    height: 330,
    title: {
      en: "Requests keep moving when one Gemini key hits 429",
      zh: "某个 Gemini 密钥触发 429 时，请求照常进行",
    },
    subtitle: {
      en: "The keys take turns. After a 429 the same request goes to the next key at once.",
      zh: "几个密钥轮流使用。遇到 429，同一个请求立刻换到下一个密钥。",
    },
    render: decisionsPool,
  },
  {
    id: "credential-guard",
    height: 320,
    title: {
      en: "Stored keys are replaced before tool output leaves your machine",
      zh: "工具输出离开本机前，已保存的密钥会被自动替换",
    },
    subtitle: {
      en: "The guard looks for the keys and sign-ins that Pi keeps in auth.json",
      zh: "守卫对照的是 Pi 保存在 auth.json 里的密钥和登录凭据",
    },
    render: credentialGuard,
  },
];
