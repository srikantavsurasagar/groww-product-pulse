import { toPlainText } from "./outputs.mjs";

const CHUNK = 1800;

const splitText = (text) => {
  const parts = [];
  for (let start = 0; start < text.length; start += CHUNK) parts.push(text.slice(start, start + CHUNK));
  return parts;
};

const richText = (text, url) =>
  splitText(text).map((content) => ({ type: "text", text: url ? { content, link: { url } } : { content } }));

const paragraph = (text) => ({ object: "block", type: "paragraph", paragraph: { rich_text: richText(text) } });
const heading = (text) => ({ object: "block", type: "heading_3", heading_3: { rich_text: richText(text) } });
const bullet = (text, url) => ({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: richText(text, url) } });

export function buildNotionBlocks(entry) {
  return [
    heading(`Weekly Product Pulse, ${entry.date}`),
    paragraph(`Top themes: ${entry.top_themes.join("; ")}`),
    paragraph(`Identified fee issue: ${entry.identified_fee_issue}`),
    heading("Weekly pulse"),
    ...toPlainText(entry.weekly_pulse)
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => paragraph(line)),
    heading("Explanation bullets"),
    ...entry.explanation_bullets.map((item) => bullet(item)),
    heading("Source links"),
    ...entry.source_links.map((url) => bullet(url, url)),
  ];
}
