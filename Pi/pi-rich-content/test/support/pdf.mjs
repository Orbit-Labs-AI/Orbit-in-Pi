import { closeSync, openSync, writeSync } from "node:fs";

// First page of writePdf, saved with pypdf's PdfWriter.encrypt("book").
export const lockedPdf = Buffer.from(
  "JVBERi0xLjcKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGJmYzAwNGI4OWM+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9NZWRpYUJveCBbIDAgMCA0MDAgNjAwIF0KL1Jlc291cmNlcyA8PAovRm9udCA8PAovRjEgNSAwIFIKPj4KPj4KL0NvbnRlbnRzIDYgMCBSCi9Bbm5vdHMgWyA3IDAgUiBdCi9QYXJlbnQgMiAwIFIKPj4KZW5kb2JqCjUgMCBvYmoKPDwKL1R5cGUgL0ZvbnQKL1N1YnR5cGUgL1R5cGUxCi9CYXNlRm9udCAvSGVsdmV0aWNhCj4+CmVuZG9iago2IDAgb2JqCjw8Ci9MZW5ndGggNDUKPj4Kc3RyZWFtCiWPawvB/IAdDGQ5eJiECipuQnu7J7iDF4rPijcFR+LETOzRoEg6lK6xsUU6qAplbmRzdHJlYW0KZW5kb2JqCjcgMCBvYmoKPDwKL1R5cGUgL0Fubm90Ci9TdWJ0eXBlIC9MaW5rCi9SZWN0IFsgNTUgNTEwIDIyMCA1NDUgXQovQSA8PAovUyAvVVJJCi9VUkkgPDc1ZWEwMDFjOGJkNGE3ZTYzYjkyMTI3YmVmNzNmZWNkODUyNDg1ZDNjZmUyZWE4OD4KPj4KPj4KZW5kb2JqCjggMCBvYmoKPDwKL1YgMgovUiAzCi9MZW5ndGggMTI4Ci9QIDQyOTQ5NjcyOTIKL0ZpbHRlciAvU3RhbmRhcmQKL08gPDgyOTMzNTk1YzNjYTY4NDY4MzBkOGNmMzM4NTdmZWVlOGM0MGUxYmExYmJjOGIxZTlkMTJkMzVjZDVhNzk2NWM+Ci9VIDwxMTM4ZjhiZTljMmRmYWNmNDAwNWQ3ZmJmYjVmYWE2ZTI4YmY0ZTVlNGU3NThhNDE2NDAwNGU1NmZmZmEwMTA4Pgo+PgplbmRvYmoKeHJlZgowIDkKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDE1IDAwMDAwIG4gCjAwMDAwMDAwNTkgMDAwMDAgbiAKMDAwMDAwMDExOCAwMDAwMCBuIAowMDAwMDAwMTY3IDAwMDAwIG4gCjAwMDAwMDAzMTMgMDAwMDAgbiAKMDAwMDAwMDM4MyAwMDAwMCBuIAowMDAwMDAwNDc4IDAwMDAwIG4gCjAwMDAwMDA2MjUgMDAwMDAgbiAKdHJhaWxlcgo8PAovU2l6ZSA5Ci9Sb290IDMgMCBSCi9JbmZvIDEgMCBSCi9JRCBbIDxkMGUyZTAyNTQ1N2RlYzM2MTAxOWE3Mzk2MWUyZDRmYz4gPGQwZTJlMDI1NDU3ZGVjMzYxMDE5YTczOTYxZTJkNGZjPiBdCi9FbmNyeXB0IDggMCBSCj4+CnN0YXJ0eHJlZgo4NDAKJSVFT0YK",
  "base64",
);

// A sparse stream can separate the page objects from the index by more than one Chrome message.
export function writePdf(path, gap = 0, pages = 2) {
  const file = openSync(path, "w");
  let offset = 0;
  const emit = (text) => {
    offset += writeSync(file, text, offset, "ascii");
  };
  const offsets = [];
  const object = (text) => {
    offsets.push(offset);
    emit(`${offsets.length} 0 obj\n${text}\nendobj\n`);
  };
  const page = (n) =>
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 3 0 R >> >> /Contents ${n} 0 R ${n === 5 ? `/Annots [${4 + 2 * pages} 0 R]` : ""} >>`,
    );
  const content = (title) => {
    const detail =
      pages > 2 ? Array.from({ length: 22 }, (_, n) => `0 -20 Td (Section ${n + 1} - ${title}) Tj`).join("\n") : "";
    const stream = `BT /F1 18 Tf 60 520 Td (${title}) Tj ${detail} ET\n`;
    object(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  };
  try {
    emit("%PDF-1.7\n");
    object("<< /Type /Catalog /Pages 2 0 R >>");
    const kids = Array.from({ length: pages }, (_, index) => `${4 + 2 * index} 0 R`);
    object(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>`);
    object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    for (let index = 0; index < pages; index++) {
      page(5 + 2 * index);
      content(index === 0 ? "First chapter" : index === pages - 1 ? "Last chapter" : `Chapter ${index + 1}`);
    }
    object("<< /Type /Annot /Subtype /Link /Rect [55 510 220 545] /A << /S /URI /URI (https://example.org/book) >> >>");
    offsets.push(offset);
    emit(`${offsets.length} 0 obj\n<< /Length ${gap} >>\nstream\n`);
    offset += gap;
    emit("\nendstream\nendobj\n");
    const xref = offset;
    emit(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
    for (const start of offsets) emit(String(start).padStart(10, "0") + " 00000 n \n");
    emit(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  } finally {
    closeSync(file);
  }
  return path;
}
