/** Images in the article body (src and alt), from the editor's current HTML. */
export function bodyImages(html: string): { src: string; alt: string }[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  return Array.from(doc.body.querySelectorAll("img")).map((img) => ({
    src: img.getAttribute("src") ?? "",
    alt: (img.getAttribute("alt") ?? "").trim(),
  }));
}
