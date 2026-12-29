(async () => {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    maxTextSize: 50000,
    maxEdges: 500,
    theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default",
    flowchart: { htmlLabels: false, useMaxWidth: true },
  });
  const diagrams = [...document.querySelectorAll("[data-mermaid]")];
  for (const [index, node] of diagrams.entries()) {
    const source = node.textContent;
    try {
      if (/%%\{|^---\s*$/m.test(source)) throw new Error("Configuration directives are not enabled.");
      const result = await mermaid.render("pi-diagram-" + index, source);
      node.innerHTML = result.svg;
      // For a reply to the diagram: the picture has only the words of its source.
      node.dataset.source = source;
      node.dataset.rendered = "true";
    } catch {
      const message = document.createElement("p");
      message.className = "diagram-error";
      message.textContent = "Diagram could not be rendered safely. Original source is shown below.";
      node.prepend(message);
      node.dataset.rendered = "error";
    }
  }
  document.documentElement.dataset.diagramsReady = "true";
})();
