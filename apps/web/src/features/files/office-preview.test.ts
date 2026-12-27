import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { boundedOffice } from "./preview-data";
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

it("renders a PowerPoint slide with its content and page number", async () => {
  const bytes = zipSync({
    "[Content_Types].xml": strToU8(`<Types>
      <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
    </Types>`),
    "ppt/presentation.xml": strToU8(`<p:presentation xmlns:p="urn:p">
      <p:sldSz cx="9144000" cy="6858000"/>
    </p:presentation>`),
    "ppt/slides/slide1.xml": strToU8(`<p:sld xmlns:p="urn:p" xmlns:a="urn:a">
      <p:cSld><p:spTree><p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="标题"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="1000000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>期刊排期</a:t></a:r></a:p></p:txBody>
      </p:sp></p:spTree></p:cSld>
    </p:sld>`),
  });
  const html = await renderOffice(boundedOffice(bytes, "pptx"), "pptx");
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("figure")?.textContent).toContain("期刊排期");
  expect(doc.querySelector("figcaption")?.textContent).toBe("第 1 页 / 共 1 页");
});
