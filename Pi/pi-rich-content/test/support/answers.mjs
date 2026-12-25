/** Answers as models write them, the same ones for the same seed: prose in two languages, formulas, tables, lists and code. */
const PROSE = [
  "策略梯度方法直接优化期望回报，方差往往很大，所以需要基线。",
  "The advantage tells how much better an action is than the average one.",
  "数据来自旧策略，用比值修正后的目标只在新旧策略相近时可靠。",
  "In practice the ratio is clipped, and the update stops early when the divergence grows.",
  "下面先看一个小例子，再给出一般的结论。",
];
const CODE = (n) =>
  `\`\`\`python\ndef step_${n}(params, grads, lr=3e-4):\n    """One update."""\n    for p, g in zip(params, grads):\n        p -= lr * g\n    return params\n\`\`\``;
const DISPLAY = (n) => `$$\n\\sum_{k=1}^{${n}} k^2 = \\frac{${n}(${n}+1)}{6} + \\int_0^{${n}} e^{-x^2}\\,dx\n$$`;

export function answers(seed = 7) {
  let state = seed;
  let section = 0;
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const below = (limit) => Math.floor(random() * limit);
  const pick = (list) => list[below(list.length)];
  const inline = () =>
    pick([
      `$\\theta_{${below(90)}}$`,
      `$O(n^${2 + below(8)})$`,
      String.raw`$\pi_\theta(a_t \mid s_t)$`,
      `$\\lambda = 0.${below(99)}$`,
      String.raw`$x \in \mathbb{R}^{d}$`,
      String.raw`$\hat{A}_t$`,
    ]);
  const paragraph = () =>
    Array.from({ length: 4 }, () => pick(PROSE) + (random() < 0.7 ? ` 其中 ${inline()} 是参数，` : "")).join("");
  const table = () =>
    ["| 超参数 | 符号 | 范围 |", "| --- | --- | --- |"]
      .concat(Array.from({ length: 6 }, (_, row) => `| 第 ${row} 项 | ${inline()} | 0.${row} 到 0.${row + 1} |`))
      .join("\n");

  /** The next answer of at least this many characters. */
  return function next(characters) {
    const blocks = [];
    for (let length = 0; length < characters; length = blocks.reduce((sum, block) => sum + block.length + 2, 0)) {
      section++;
      if (section % 6 === 1) blocks.push(`## 第 ${section} 节`);
      blocks.push(paragraph());
      if (section % 3 === 0) blocks.push(DISPLAY(section));
      if (section % 4 === 0) blocks.push(`- 第一点：${inline()}\n- 第二点：**重要**，${pick(PROSE)}`);
      if (section % 5 === 0) blocks.push(CODE(section));
      if (section % 7 === 0) blocks.push(table());
    }
    return blocks.join("\n\n");
  };
}
