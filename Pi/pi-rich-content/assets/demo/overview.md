# Rich Content

Structured Markdown, safe colored cards, local image thumbnails, and supported diagrams directly in the terminal. The optional local preview adds full typography and vector graphics.

## Structured content

### Lists and formatting

- **Bold**, *italic*, ~~strikethrough~~, and `inline code`.
- Nested content:
  1. Numbered item
  2. Unicode: 中文 · α · café · 🙂
     - A third level keeps its indentation.
- [x] Completed task
- [ ] Pending task

#### Fourth-level heading
A subsection within the list and formatting example.

##### Fifth-level heading
A smaller detail.

###### Sixth-level heading
The finest level of hierarchy.

### Tables and quotations

> Blockquotes retain their visual boundary and support **emphasis**.

| Feature | Terminal | Full preview |
| :--- | :---: | ---: |
| Tables | Wrapped cells | Responsive |
| Code | Framed, highlighted | Highlighted |
| Equations | Text or images | Selectable KaTeX |

## Code and mathematics

### Literal code

```typescript
function greet(name: string) {
    const message = `Hello, ${name}`;
    console.log(message);
}

// Code is literal: $x^2$, \frac{1}{2}, and ## headings.
```

### Inline mathematics

Inline $x^2 + \alpha$ and \(E = mc^2\) stay within the sentence. Prices stay literal: $5 and $10.

### Display mathematics

$$
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
$$

\[
\begin{aligned}
\int_0^1 x^2\,dx &= \frac{1}{3} \\
\sum_{k=1}^{n} k &= \frac{n(n+1)}{2}
\end{aligned}
\]

```math
A = \begin{pmatrix}1 & 2 \\ 3 & 4\end{pmatrix}
```

## Links, images, and diagrams

Open the [Pi website](https://pi.dev) or a [document section](#rich-content). Links do not trigger background requests.

![Local rendering: source, terminal, and preview](../demo.png)

### Flowchart

```mermaid
flowchart TD
  A[Markdown] --> B[Terminal]
  A --> C[Preview]
  C --> D[KaTeX / SVG / images]
```

### Sequence diagram

```mermaid
sequenceDiagram
  participant U as You
  participant P as Pi
  participant B as Browser
  U->>P: Open preview
  P->>B: Local HTML
  B-->>U: Ready
```

---

The full preview also supports footnotes.[^local]

[^local]: This demo makes no model request and does not enter model context. Use `/rich preview demo` for the browser version.

Ghostty/Kitty can typeset LaTeX inside paragraphs and colored cards. Apple Terminal uses structural text math and ANSI thumbnails, not pixel-image protocols. Use /rich setup to check this terminal. Unsupported content retains readable text or source.
