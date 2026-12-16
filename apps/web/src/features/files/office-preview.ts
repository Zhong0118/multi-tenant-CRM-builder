// The document never becomes a child of the application. Keep it inert while
// generating it and only display the result as srcDoc in an empty sandbox.
async function word(bytes: Uint8Array, root: HTMLElement) {
  const { renderAsync, defaultOptions } = await import("docx-preview");
  await renderAsync(bytes, root, undefined, {
    renderAltChunks: false,
    useBase64URL: true,
    ignoreFonts: true,
    h: (item) => root.ownerDocument.adoptNode(defaultOptions.h(item)),
  });
  return `
    .docx-wrapper { padding: 0; background: none; gap: 12px }
    .docx-wrapper > section.docx { max-width: 100%; margin: 0; box-shadow: none;
      outline: 1px solid #e4e4e7; overflow-x: auto }
    .docx-wrapper > section.docx:not([style*="padding"]) {
      padding: 48px 56px; width: 820px; box-sizing: border-box;
    }
    .docx img { max-width: 100%; object-fit: contain }
    @media (max-width: 800px) {
      .docx-wrapper > section.docx { padding: 24px 16px !important; min-height: 0 !important }
    }`;
}

async function slides(bytes: Uint8Array, root: HTMLElement) {
  const { BASE_CSS, renderToHtml } = await import("@meshesha/pptxjs");
  const deck = await renderToHtml(bytes, {
    mediaProcess: false,
    externalMedia: false,
    onProgress: (_, total) => {
      if (total > 100) throw new Error("演示文稿超过预览页数上限");
    },
  });
  const { width, height, slides } = deck;
  if (
    !slides.length ||
    slides.some((slide) => slide.error) ||
    ![width, height].every((n) => Number.isFinite(n) && n > 0)
  ) {
    throw new Error("无法渲染演示文稿");
  }
  // Slides use absolute pixel coordinates. Scale the whole page, including
  // fonts and charts, without a resize script in the sandbox.
  root.innerHTML = slides
    .map(
      ({ html, number }) => `
    <figure class="pptxjs">
      <svg viewBox="0 0 ${width} ${height}">
        <foreignObject width="${width}" height="${height}">${html}</foreignObject>
      </svg>
      <figcaption>第 ${number} 页 / 共 ${slides.length} 页</figcaption>
    </figure>`,
    )
    .join("");
  return `${BASE_CSS}\n${deck.css}
    figure.pptxjs { margin: 0 auto; max-width: ${width}px }
    figure.pptxjs > svg { width: 100%; display: block; outline: 1px solid #e4e4e7 }
    figcaption { color: #52525b; font: 12px/32px system-ui; text-align: center }`;
}

export async function renderOffice(
  bytes: Uint8Array,
  format: "docx" | "pptx",
): Promise<string> {
  const inert = document.createElement("template").content.ownerDocument;
  const root = inert.createElement("div");
  const css = await (format === "docx" ? word : slides)(bytes, root);
  const style = inert.createElement("style");
  style.textContent = css;
  root.append(style);
  // A sandboxed frame can still navigate itself. Keep link text but strip
  // actions, including SVG links and refresh instructions.
  root
    .querySelectorAll(
      "script,iframe,object,embed,meta,base,link,form,animate,set",
    )
    .forEach((node) => node.remove());
  root.querySelectorAll("a,area").forEach((node) => {
    node.removeAttribute("href");
    node.removeAttribute("xlink:href");
  });
  // CSS text is serialized verbatim by innerHTML. Never let document styles
  // introduce HTML when the frame parses its copy.
  root.querySelectorAll("style").forEach((node) => {
    node.textContent = node.textContent.replaceAll("<", "\\3c ");
  });
  const content = root.innerHTML;
  if (content.length > 24 * 1024 * 1024) throw new Error("预览内容过大");
  return `<!doctype html><html lang="zh-CN"><head>
    <meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <meta name="referrer" content="no-referrer">
    <style>body { margin: 12px; background: #f7f7f8; font-family: system-ui, sans-serif }</style>
    </head><body>${content}</body></html>`;
}
