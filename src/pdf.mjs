import PDFDocument from "pdfkit";

const cleanInline = (text) =>
  String(text ?? "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1 ($2)")
    .replace(/₹/g, "Rs. ")
    .replace(/\u00a0/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2013/g, "-")
    .replace(/\u2014/g, " - ");

function writeHeading(doc, text, size, color, gapBefore, gapAfter) {
  doc.moveDown(gapBefore);
  doc.font("Helvetica-Bold").fontSize(size).fillColor(color).text(cleanInline(text), { width: doc.page.width - doc.page.margins.left - doc.page.margins.right });
  doc.moveDown(gapAfter);
}

// Render the small markdown subset the pipeline writes into a portable PDF buffer.
export function renderReportPdf({ title, markdown, dateLabel }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 56, bottom: 64, left: 56, right: 56 },
      bufferPages: true,
      info: { Title: title, Author: "Groww weekly product pulse" },
    });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    doc.font("Helvetica-Bold").fontSize(20).fillColor("#0b3d2c").text(title, { width });
    doc.moveDown(0.25);
    doc.font("Helvetica").fontSize(8.5).fillColor("#5b6672").text(`Generated from public Groww app reviews (App Store and Google Play). Generated ${dateLabel}.`, { width });
    doc.moveDown(0.8);

    for (const rawLine of String(markdown ?? "").split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        doc.moveDown(0.35);
      } else if (/^###\s+/.test(line)) {
        writeHeading(doc, line.replace(/^###\s+/, ""), 11, "#0b3d2c", 0.35, 0.2);
      } else if (/^##\s+/.test(line)) {
        writeHeading(doc, line.replace(/^##\s+/, ""), 12.5, "#006b44", 0.55, 0.25);
      } else if (/^#\s+/.test(line)) {
        writeHeading(doc, line.replace(/^#\s+/, ""), 15, "#0b3d2c", 0.2, 0.3);
      } else if (/^>\s?/.test(line)) {
        const text = cleanInline(line.replace(/^>\s?/, ""));
        const x = doc.x;
        const y = doc.y;
        doc.save();
        doc.rect(x + 2, y + 1, 3, Math.max(12, doc.heightOfString(text, { width: width - 18 }))).fill("#00a86b");
        doc.restore();
        doc.font("Helvetica-Oblique").fontSize(10).fillColor("#17202a").text(text, x + 14, y, { width: width - 18 });
        doc.moveDown(0.35);
      } else if (/^\d+\.\s+/.test(line)) {
        const match = line.match(/^(\d+)\.\s+(.*)$/);
        doc.font("Helvetica").fontSize(10).fillColor("#17202a").text(`${match[1]}. ${cleanInline(match[2])}`, { width, indent: 10, lineGap: 2 });
        doc.moveDown(0.15);
      } else if (/^[-*]\s+/.test(line)) {
        doc.font("Helvetica").fontSize(10).fillColor("#17202a").text(`• ${cleanInline(line.replace(/^[-*]\s+/, ""))}`, { width, indent: 10, lineGap: 2 });
        doc.moveDown(0.15);
      } else {
        doc.font("Helvetica").fontSize(10).fillColor("#17202a").text(cleanInline(line), { width, lineGap: 2 });
        doc.moveDown(0.25);
      }
    }

    const range = doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index += 1) {
      doc.switchToPage(index);
      const y = doc.page.height - doc.page.margins.bottom + 22;
      doc.font("Helvetica").fontSize(8).fillColor("#5b6672").text(`Groww weekly product pulse · page ${index + 1} of ${range.count}`, doc.page.margins.left, y, {
        width,
        align: "right",
        lineBreak: false,
      });
    }
    doc.end();
  });
}
