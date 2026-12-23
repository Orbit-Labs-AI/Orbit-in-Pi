## Full-width Markdown

**Bold**, *italic*, ~~strike~~, `inline code`, 中文, and [a link](https://pi.dev).

- Parent item
  7. Nested number
  8. Continued
- [x] Checked task

> A quoted note. Background coverage includes its trailing spaces.

| Name | Value |
| :--- | ---: |
| Text | **42** |
| 中文 | `literal` |

### Literal, highlighted code

```ts
function square(x: number) {
  return x * x;  // $x^2$ is literal here
}
```

$$
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
$$

```mermaid
flowchart LR
  A[Input] --> B[Render] --> C[Output]
```

![Bundled illustration](../demo.png)

### Formatting after the blocks

Formatting: **bold**, __strong__, *italic*, ***bold italic***, and ~~strike~~.

Nested: ****nested bold****, **bold *italic* tail**, and ~~strike **bold** tail~~.

Literal code: `****bold****` and `~~~~strike~~~~`. Escaped: \*\*literal\*\* and \~\~literal\~\~.

CJK labels: **语法说明：**删除线使用 `~~strike~~`。 **已验证：**示例。 **说明： **保留空格。

Literal CJK code: `**说明：**正文` keeps its stars.

Plain text resumes without bold, italic, or strikethrough.

A final paragraph: the colored background must reach both edges.
