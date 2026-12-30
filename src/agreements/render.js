// Builds fixed-layout A4 HTML: every page is exactly 210 x 297 mm, with a repeated letterhead and signature footer.
const fs = require('fs');
const path = require('path');
const L = require('./layout');
const { getBranch } = require('./branches');

const fontCss = () => {
  const dir = path.join(__dirname, '..', 'assets', 'fonts');
  const face = (file, weight, style) =>
    `@font-face{font-family:'AgrSerif';font-weight:${weight};font-style:${style};src:url(data:font/ttf;base64,${fs.readFileSync(path.join(dir, file)).toString('base64')}) format('truetype');}`;
  return [
    face('LiberationSerif-Regular.ttf', 400, 'normal'),
    face('LiberationSerif-Bold.ttf', 700, 'normal'),
    face('LiberationSerif-Italic.ttf', 400, 'italic'),
  ].join('\n');
};

const logoData = () => `data:image/png;base64,${fs.readFileSync(
  path.join(__dirname, '..', '..', 'public', 'vjc-agreement-logo.png'),
).toString('base64')}`;

const css = (offX, offY, frame, logo) => `
@page{size:210mm 297mm;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:'AgrSerif',serif;font-size:10.5pt;line-height:1.38;color:#202b35;background:#fff}
.pg{position:relative;width:210mm;height:297mm;overflow:hidden;page-break-after:always;break-after:page}
.pg:last-child{page-break-after:auto;break-after:auto}
.shift{position:absolute;inset:0;transform:translate(${offX}mm,${offY}mm)}
.frame{position:absolute;left:${L.FRAME_L}mm;top:${L.FRAME_T}mm;right:${L.FRAME_R}mm;bottom:${L.FRAME_B}mm;${frame ? 'border:0.6mm solid #000;' : ''}}
.brandHeader{position:absolute;left:17mm;right:16mm;top:10mm;height:19mm;background-image:url('${logo}');background-repeat:no-repeat;background-size:70mm auto;background-position:left center}
.brandInfo{position:absolute;top:0;right:0;width:78mm;height:19mm;text-align:right;display:flex;flex-direction:column;justify-content:center;font-family:Arial,Helvetica,sans-serif;color:#647484}
.brandInfo strong{font-size:8pt;line-height:1.2;color:#23455f}
.brandInfo span,.brandInfo small{font-size:7pt;line-height:1.2}
.brandHeader:after{content:"";position:absolute;left:0;right:0;bottom:-2mm;border-bottom:0.65mm solid #197b8e}
.body{position:absolute;left:${L.TEXT_L}mm;right:${L.TEXT_R}mm;overflow:hidden;text-align:justify}
.pg.standard:first-child .body{left:${L.TEXT_L}mm;right:${L.TEXT_R}mm;font-size:9.6pt;line-height:1.32;top:${L.BODY_TOP}mm;bottom:${L.FOOT_BOTTOM + L.FOOTER_H + 3}mm}
.p1 .body{font-size:9.6pt;line-height:1.32;top:${L.BODY_TOP}mm;bottom:${L.FOOT_BOTTOM + L.FOOTER_H + 3}mm}
.standard .body{font-size:9.6pt;line-height:1.32;top:${L.BODY_TOP}mm;bottom:${L.FOOT_BOTTOM + L.FOOTER_H + 3}mm}
.pn .body{font-size:10pt;line-height:1.32;top:${L.CONTINUATION_BODY_TOP}mm;bottom:${L.FOOT_BOTTOM + L.FOOTER_H + 3}mm}
.sourceText{font-size:10pt;line-height:1.32;overflow-wrap:anywhere;text-align:left}
.pg:first-child .sourceText{font-size:9.5pt;line-height:1.28}
.sourceText p{margin:0 0 2.2mm}
.pg:first-child .sourceText p{margin-bottom:1.5mm}
.sourceText .sourceTitle{font-size:12pt;line-height:1.15;text-align:center;margin:0 0 5mm;padding:0;border:0;font-weight:700;color:#176a91;text-transform:uppercase;letter-spacing:.035em}
.sourceText .sourceHeading{font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;line-height:1.2;margin:3mm 0 1.4mm;padding:1.4mm 2mm;border-left:1mm solid #197b8e;border-bottom:.2mm solid #d8e2e8;background:#f3f7f8;font-weight:700;color:#173b55;letter-spacing:.035em}
.sourceText .sourceCompany{font-weight:700;margin:1.8mm 0 2mm}
.sourceText .sourceAnd{font-weight:700;margin:0 0 2mm}
.sourceText .sourcePartyField{display:inline-block;width:48%;vertical-align:top;margin:0 2% 4mm 0;text-align:left}
.sourceText.resumeMarketing .sourcePartyField{width:auto;margin-right:4mm}
.sourceText.gocSource .sourcePartyField{width:31%;margin-bottom:2.5mm}
.sourceText .sourcePartyField.wide{display:block;width:auto}
.sourceText .sourcePartyGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:3mm;row-gap:1.8mm;margin:0 0 3mm;font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;line-height:1.2;text-align:left}
.sourceText .sourcePartyItem{display:flex;align-items:flex-start;gap:1mm;min-width:0;overflow-wrap:anywhere}
.sourceText .sourcePartyItem b{flex:none;color:#202b35}
.sourceText .sourcePartyItem span{min-width:0;overflow-wrap:anywhere}
.sourceText .sourcePartyItem.empty{visibility:hidden}
.sourceText .sourceListItem{display:grid;grid-template-columns:5mm 1fr;column-gap:1mm;align-items:start;margin:0 0 2mm;text-align:justify}
.sourceText .sourceListMarker{text-align:right;white-space:nowrap}
.witnessBlock{margin:2mm 0 0;text-align:left}
.witnessTitle{font-family:Arial,Helvetica,sans-serif;font-size:9pt;line-height:1.15;margin:2mm 0 1mm;padding-bottom:.6mm;border-bottom:.2mm solid #d7e0ea;font-weight:700;color:#174b70}
.witnessGrid{display:grid;grid-template-columns:1fr 1fr;gap:6mm;font-size:10pt}
.witnessParty>strong{display:block;margin-bottom:5mm}
.witnessRow{display:flex;align-items:flex-end;gap:1mm;min-height:8mm;margin:0 0 5mm}
.witnessName{white-space:nowrap}
.witnessLine{flex:1;min-width:10mm;height:4mm;border-bottom:.35mm solid #000}
.sourceText .sourceField{display:grid;grid-template-columns:42mm 1fr;gap:0;text-align:left;margin:0;border:0.2mm solid #d8e2e8;background:#fff;font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;line-height:1.25}
.sourceText .sourceField b{font-weight:600}
.serviceDetailsTable{margin:0 0 2mm;border:.2mm solid #d8e2e8;font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;line-height:1.25}
.serviceDetailsTitle{margin:0;border:.2mm solid #176a91;border-bottom:0;padding:2mm 2.5mm;background:#176a91;color:#fff;font-family:Arial,Helvetica,sans-serif;font-size:9pt;line-height:1.2;font-weight:700}
.serviceDetailsRow{display:grid;grid-template-columns:50% 1fr;gap:0;border-bottom:.2mm solid #e1e8ec;text-align:left}
.serviceDetailsRow:last-child{border-bottom:0}
.serviceDetailsRow b{padding:1.7mm 2mm;color:#23455f;background:#eef3f6;border-right:.2mm solid #d8e2e8;font-weight:600}
.serviceDetailsRow span{padding:1.7mm 2mm;color:#202b35}
.invoiceSourceNote{margin:1.5mm 0 3mm;font-family:Arial,Helvetica,sans-serif;font-size:7.3pt;line-height:1.2;color:#687788;text-align:left}
.sourceField+.sourceField{border-top:0}
.sourceField b{padding:1.7mm 2mm;color:#23455f;background:#eef3f6;border-right:0.2mm solid #d8e2e8}
.sourceField span{padding:1.7mm 2mm;color:#202b35}
.foot{position:absolute;left:${L.TEXT_L}mm;right:${L.TEXT_R}mm;bottom:${L.FOOT_BOTTOM}mm;height:${L.FOOTER_H}mm;padding-top:1.5mm;border-top:.25mm solid #cbd6dd;display:flex;justify-content:space-between;align-items:flex-end;font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;color:#34495a}
.foot .sig{width:62mm;text-align:center}
.foot .box{height:11mm;margin-bottom:1.5mm}
.foot .box img{max-width:56mm;max-height:9.5mm}
.foot .cap{font-size:7.5pt;color:#333}
.pageNumber{position:absolute;left:18mm;right:18mm;bottom:8mm;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:7pt;color:#71808d}
p{margin:0 0 1.8mm}
.title{text-align:center;font-size:12pt;font-weight:700;color:#176a91;margin:0 0 5mm;padding:0;border:0;letter-spacing:.025em}
.center{text-align:center}
.ind{padding-left:4mm}
.h{margin-top:3.5mm;padding:1.2mm 2mm;border-left:1mm solid #197b8e;border-bottom:.2mm solid #d8e2e8;background:#f3f7f8;font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;color:#173b55;font-weight:700;letter-spacing:.025em}
.h u{text-decoration:none}
.party{margin-left:0}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:0.6mm 6mm;margin-bottom:0.6mm}
.row{margin:0.6mm 0}
.amounts{margin-top:2mm}
.amounts .a{margin:1mm 0}
.amounts .two{display:flex;justify-content:space-between;gap:4mm}
.invoiceSummary{display:grid;grid-template-columns:1fr;border:.2mm solid #d8e2e8;margin:0 0 2mm;font-family:Arial,Helvetica,sans-serif;font-size:8.5pt;line-height:1.25}
.invoiceSummary div{display:grid;grid-template-columns:32mm 1fr;border-bottom:.2mm solid #e1e8ec}
.invoiceSummary b{padding:1.4mm 1.6mm;background:#eef3f6;color:#23455f;font-weight:600}
.invoiceSummary span{padding:1.4mm 1.6mm}
ul{margin:0 0 1.6mm;padding-left:6mm}
li{margin:0 0 0.9mm}
ul.dot{list-style:disc}
ul.dia{list-style:square}
`;

const footer = (signature, signatureName, consultantSignature, page, pageCount) => `<div class="foot">
  <div class="sig"><div class="box" data-sig="client">${signature ? `<img src="${signature}">` : ''}</div>${signatureName ? `<div class="cap">Digitally signed by ${signatureName}</div>` : ''}Signature of client/applicant</div>
  <div class="sig"><div class="box" data-sig="consultant">${consultantSignature ? `<img src="${consultantSignature}">` : ''}</div>Signature of Consultant</div>
</div><div class="pageNumber">VJC Overseas Digital Agreements | Page ${page} of ${pageCount}</div>`;

// pages: array of page-body HTML strings. options.frame: draw the frame (turn off if the paper already has one).
// options.signature / signatureName: client e-signature image (data URL) stamped into the client box.
// options.consultantSignature: consultant e-signature image stamped into the consultant box.
const buildHtml = (pages, { offsetX = 0, offsetY = 0, frame = false, signature = null, signatureName = '', consultantSignature = null, firstPageNormal = false, branchKey = 'HYD', continuous = false } = {}) => {
  const logo = logoData();
  const branchAddress = getBranch(branchKey).address_lines.map((line) => `<small>${line}</small>`).join('');
  const pageBodies = continuous && pages.length > 1
    ? [pages.join('\n'), ...pages.slice(1).map(() => '')]
    : pages;
  const sheets = pageBodies.map((inner, i) => `
<section class="pg ${i === 0 ? (firstPageNormal ? 'standard' : 'p1') : 'pn'}"><div class="shift">
  <div class="frame"></div>
    <div class="brandHeader">
    <div class="brandInfo"><strong>VJC Immigration and Visa Consultants Pvt. Ltd.</strong><span>(VJC Overseas)</span>${branchAddress}</div>
    </div>
  <div class="body">${inner}</div>
  ${footer(signature, signatureName, consultantSignature, i + 1, pages.length)}
</div></section>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss()}${css(Number(offsetX) || 0, Number(offsetY) || 0, frame, logo)}</style></head><body>${sheets}</body></html>`;
};

module.exports = { buildHtml };
