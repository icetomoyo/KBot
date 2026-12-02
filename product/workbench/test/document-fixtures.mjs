import JSZip from 'jszip';

const pkg='http://schemas.openxmlformats.org/package/2006';
const doc='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const mime='application/vnd.openxmlformats-officedocument.';
const xml = text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function relationships(entries) {
  return '<Relationships xmlns="'+pkg+'/relationships">'+entries.map(([id,type,target])=>
    '<Relationship Id="'+id+'" Type="'+doc+'/'+type+'" Target="'+target+'"/>').join('')+'</Relationships>';
}
function office(main,entries,types) {
  const zip=new JSZip();
  zip.file('_rels/.rels',relationships([['rId1','officeDocument',main]]));
  zip.file('[Content_Types].xml','<Types xmlns="'+pkg+'/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
    Object.entries(types).map(([file,type])=>'<Override PartName="/'+file+'" ContentType="'+mime+type+'"/>').join('')+'</Types>');
  for(const [name,text] of Object.entries(entries)) zip.file(name,text);
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

export function fixtureDocx(paragraph='普通段落') {
  return office('word/document.xml',{'word/document.xml':`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
  <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>验收标题</w:t></w:r></w:p>
  <w:p><w:r><w:t>${xml(paragraph)}</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>区域</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>库存</w:t></w:r></w:p></w:tc></w:tr>
  <w:tr><w:tc><w:p><w:r><w:t>东区</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>41</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`},
  {'word/document.xml':'wordprocessingml.document.main+xml'});
}

export function fixtureXlsx() {
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const row=(v,i)=>'<row r="'+i+'"><c r="A'+i+'" t="inlineStr"><is><t>'+v+'</t></is></c><c r="C'+i+'"><v>'+i+'</v></c></row>';
  return office('xl/workbook.xml',{
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="'+doc+'"><sheets><sheet name="清点" sheetId="1" r:id="rId1"/><sheet name="预算" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':relationships([['rId1','worksheet','worksheets/sheet1.xml'],['rId2','worksheet','worksheets/sheet2.xml'],['rId3','sharedStrings','sharedStrings.xml']]),
    'xl/sharedStrings.xml':'<sst xmlns="'+ns+'"><si><t>已核实</t></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet xmlns="'+ns+'"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':'<worksheet xmlns="'+ns+'"><sheetData>'+Array.from({length:205},(_,i)=>row('条目'+(i+1),i+1)).join('')+'</sheetData></worksheet>',
  },{'xl/workbook.xml':'spreadsheetml.sheet.main+xml','xl/sharedStrings.xml':'spreadsheetml.sharedStrings+xml','xl/worksheets/sheet1.xml':'spreadsheetml.worksheet+xml','xl/worksheets/sheet2.xml':'spreadsheetml.worksheet+xml'});
}

export function fixturePptx() {
  const ns='xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const shape=text=>'<p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>'+text+'</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>';
  return office('ppt/presentation.xml',{
    'ppt/presentation.xml':'<p:presentation '+ns+' xmlns:r="'+doc+'"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels':relationships([['rId1','slide','slides/slide1.xml'],['rId2','slide','slides/slide2.xml']]),
    'ppt/slides/slide1.xml':'<p:sld '+ns+'>'+shape('方案甲')+'</p:sld>',
    'ppt/slides/slide2.xml':'<p:sld '+ns+'>'+shape('方案乙')+'</p:sld>',
    'ppt/slides/_rels/slide2.xml.rels':relationships([['rId1','notesSlide','../notesSlides/notesSlide2.xml']]),
    'ppt/notesSlides/notesSlide2.xml':'<p:notes '+ns+'>'+shape('讲者备注')+'</p:notes>',
  },{'ppt/presentation.xml':'presentationml.presentation.main+xml','ppt/slides/slide1.xml':'presentationml.slide+xml','ppt/slides/slide2.xml':'presentationml.slide+xml','ppt/notesSlides/notesSlide2.xml':'presentationml.notesSlide+xml'});
}

// Build a PDF with an actual page tree, cross-reference table, local font and image-only page option.
export function fixturePdf(pages=['Budget 41']) {
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const refs=[];
  for(const text of pages) {
    const id=objects.length+1;
    refs.push(id+' 0 R');
    const content=text ? 'BT /F1 14 Tf 10 80 Td ('+text.replace(/[\\()]/g,'\\$&')+') Tj ET' : 'q 20 0 0 20 0 0 cm /Scan Do Q';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 100] /Resources << /Font << /F1 3 0 R >> '+
      (text?'':'/XObject << /Scan '+(id+2)+' 0 R >>')+' >> /Contents '+(id+1)+' 0 R >>');
    objects.push('<< /Length '+Buffer.byteLength(content,'ascii')+' >>\nstream\n'+content+'\nendstream');
    if(!text)objects.push('<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /ASCIIHexDecode /Length 7 >>\nstream\n888888>\nendstream');
  }
  objects[1]='<< /Type /Pages /Kids ['+refs.join(' ')+'] /Count '+refs.length+' >>';
  let pdf='%PDF-1.4\n';
  const offsets=[0];
  objects.forEach((s,i)=>{offsets.push(pdf.length);pdf+=(i+1)+' 0 obj\n'+s+'\nendobj\n';});
  const xref=pdf.length;
  pdf+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(pdf,'ascii');
}
