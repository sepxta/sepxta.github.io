// Crea un .xlsx simple (zip sin compresión) sin depender de librerías externas.
const texto = new TextEncoder();
const tabla = Array.from({length: 256}, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = b => { let c = ~0; for (const x of b) c = tabla[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function zip(archivos) {
  const partes = [], indice = []; let pos = 0, tam = 0;
  for (const [nombre, contenido] of archivos) {
    const n = texto.encode(nombre), d = texto.encode(contenido), c = crc(d);
    const cab = (firma, extra) => {
      const v = new DataView(new ArrayBuffer(extra ? 46 : 30)); let o = 0;
      const p2 = x => { v.setUint16(o, x, true); o += 2; }, p4 = x => { v.setUint32(o, x, true); o += 4; };
      p4(firma); if (extra) p2(20); p2(20); p2(0x800); p2(0); p2(0); p2(0x21); p4(c); p4(d.length); p4(d.length); p2(n.length); p2(0);
      if (extra) { p2(0); p2(0); p2(0); p4(0); p4(pos); }
      return new Uint8Array(v.buffer);
    };
    const local = cab(0x04034b50), central = cab(0x02014b50, true);
    partes.push(local, n, d); indice.push(central, n);
    pos += local.length + n.length + d.length; tam += central.length + n.length;
  }
  const f = new DataView(new ArrayBuffer(22));
  f.setUint32(0, 0x06054b50, true); f.setUint16(8, archivos.length, true); f.setUint16(10, archivos.length, true); f.setUint32(12, tam, true); f.setUint32(16, pos, true);
  return new Blob([...partes, ...indice, new Uint8Array(f.buffer)], {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
}
const esc = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const celda = v => typeof v === 'number' && isFinite(v) ? `<c><v>${v}</v></c>` : `<c t="inlineStr"><is><t xml:space="preserve">${esc(v ?? '')}</t></is></c>`;
/** hojas: {Nombre: [[celda, …], …]} */
export function libro(hojas) {
  const n = Object.keys(hojas), x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', r = 'http://schemas.openxmlformats.org';
  return zip([
    ['[Content_Types].xml', `${x}<Types xmlns="${r}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${n.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${x}<Relationships xmlns="${r}/package/2006/relationships"><Relationship Id="r1" Type="${r}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${x}<workbook xmlns="${r}/spreadsheetml/2006/main" xmlns:r="${r}/officeDocument/2006/relationships"><sheets>${n.map((h, i) => `<sheet name="${esc(h)}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${x}<Relationships xmlns="${r}/package/2006/relationships">${n.map((_, i) => `<Relationship Id="r${i + 1}" Type="${r}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...n.map((h, i) => [`xl/worksheets/sheet${i + 1}.xml`, `${x}<worksheet xmlns="${r}/spreadsheetml/2006/main"><cols><col min="1" max="12" width="20" customWidth="1"/></cols><sheetData>${hojas[h].map(f => `<row>${f.map(celda).join('')}</row>`).join('')}</sheetData></worksheet>`]),
  ]);
}
