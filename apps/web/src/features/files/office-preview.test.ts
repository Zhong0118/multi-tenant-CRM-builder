import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { renderOffice } from "./office-preview";

it("keeps Word link labels without navigation or embedded HTML", async () => {
  const bytes = zipSync({
    "_rels/.rels": strToU8("<Relationships/>"),
    "word/_rels/document.xml.rels": strToU8(`<Relationships>
      <Relationship Id="link" TargetMode="External" Target="https://example.test/"/>
      <Relationship Id="chunk" Target="embedded.html"/>
    </Relationships>`),
    "word/document.xml": strToU8(`<w:document xmlns:w="urn:w" xmlns:r="urn:r">
      <w:body><w:p><w:hyperlink r:id="link"><w:r><w:t>投稿说明</w:t></w:r></w:hyperlink></w:p>
      <w:altChunk r:id="chunk"/></w:body></w:document>`),
    "word/embedded.html": strToU8("<h1>嵌入内容</h1>"),
  });

  const html = await renderOffice(bytes, "docx");
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("section.docx")?.textContent).toContain("投稿说明");
  expect(doc.querySelector("a[href],iframe")).toBeNull();
  expect(html).not.toContain("example.test");
  expect(html).not.toContain("嵌入内容");
  expect(html).toContain("default-src 'none'");
});
