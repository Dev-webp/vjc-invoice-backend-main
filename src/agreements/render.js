// Builds the fixed-layout A4 HTML for an agreement: every page is exactly 210 x 297 mm,
// the frame and the signature footer sit at the same place on every page, nothing flows between pages.
const fs = require('fs');
const path = require('path');
const L = require('./layout');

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

const css = (offX, offY, frame) => `
@page{size:210mm 297mm;margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:'AgrSerif',serif;font-size:11pt;line-height:1.3;color:#000}
.pg{position:relative;width:210mm;height:297mm;overflow:hidden;page-break-after:always;break-after:page}
.pg:last-child{page-break-after:auto;break-after:auto}
.shift{position:absolute;inset:0;transform:translate(${offX}mm,${offY}mm)}
.frame{position:absolute;left:${L.FRAME_L}mm;top:${L.FRAME_T}mm;right:${L.FRAME_R}mm;bottom:${L.FRAME_B}mm;${frame ? 'border:0.6mm solid #000;' : ''}}
.body{position:absolute;left:${L.TEXT_L}mm;right:${L.TEXT_R}mm;overflow:hidden;text-align:justify}
.p1 .body{font-size:9pt;line-height:1.24;top:${L.PAGE1_TOP}mm;bottom:${L.FOOT_BOTTOM + L.FOOTER_H + 2}mm}
.pn .body{font-size:10.3pt;top:${L.BODY_TOP}mm;bottom:${L.FOOT_BOTTOM + L.FOOTER_H + 2}mm}
.foot{position:absolute;left:${L.TEXT_L}mm;right:${L.TEXT_R}mm;bottom:${L.FOOT_BOTTOM}mm;height:${L.FOOTER_H}mm;display:flex;justify-content:space-between;align-items:flex-end;font-size:9.5pt}
.foot .sig{width:62mm;text-align:center}
.foot .box{height:11mm;margin-bottom:1.5mm}
.foot .box img{max-width:56mm;max-height:9.5mm}
.foot .cap{font-size:7.5pt;color:#333}
p{margin:0 0 1.6mm}
.title{text-align:center;font-size:12pt;margin:0 0 2mm;text-decoration:underline}
.center{text-align:center}
.ind{padding-left:4mm}
.h{margin-top:2mm}
.party{margin-left:0}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:0.6mm 6mm;margin-bottom:0.6mm}
.row{margin:0.6mm 0}
.amounts{margin-top:2mm}
.amounts .a{margin:1mm 0}
.amounts .two{display:flex;justify-content:space-between;gap:4mm}
ul{margin:0 0 1.6mm;padding-left:6mm}
li{margin:0 0 0.9mm}
ul.dot{list-style:disc}
ul.dia{list-style:square}
.wit{display:grid;grid-template-columns:1fr 1fr;gap:6mm}
.wit .l{margin:6mm 0 0;border-bottom:0.2mm solid #000;height:7mm}
`;

const footer = (signature, signatureName) => `<div class="foot">
  <div class="sig"><div class="box">${signature ? `<img src="${signature}">` : ''}</div>${signatureName ? `<div class="cap">Digitally signed by ${signatureName}</div>` : ''}Signature of client/applicant</div>
  <div class="sig"><div class="box"></div>Signature of Consultant</div>
</div>`;

// pages: array of page-body HTML strings. options.frame: draw the frame (turn off if the paper already has one).
// options.signature / signatureName: client e-signature image (data URL) stamped into the client box.
const buildHtml = (pages, { offsetX = 0, offsetY = 0, frame = true, signature = null, signatureName = '' } = {}) => {
  const sheets = pages.map((inner, i) => `
<section class="pg ${i === 0 ? 'p1' : 'pn'}"><div class="shift">
  <div class="frame"></div>
  <div class="body">${inner}</div>
  ${footer(signature, signatureName)}
</div></section>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss()}${css(Number(offsetX) || 0, Number(offsetY) || 0, frame)}</style></head><body>${sheets}</body></html>`;
};

module.exports = { buildHtml };
