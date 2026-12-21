const { generateExactA4Pdf } = require('../services/pdf.service');
const { buildHtml } = require('./render');
const { withWords } = require('../utils/agreementFields');
const goc = require('./goc.v1');

const TEMPLATES = { [goc.SERVICE_KEY]: goc };

// Runs in the browser page: every page body must fit without being cut.
const overflowCheck = () => {
  const out = [];
  document.querySelectorAll('.pg').forEach((pg, i) => {
    const b = pg.querySelector('.body');
    if (b.scrollHeight > b.clientHeight + 1) out.push(`page ${i + 1} is too long by ${Math.ceil(b.scrollHeight - b.clientHeight)} px`);
  });
  return out;
};

const render = async (serviceKey, fields, defaults = {}, opts = {}) => {
  const t = TEMPLATES[serviceKey];
  if (!t) throw new Error(`No agreement template for ${serviceKey}`);
  const html = buildHtml(t.pages(withWords(fields)), {
    offsetX: defaults.print_offset_x_mm, offsetY: defaults.print_offset_y_mm, frame: opts.frame !== undefined ? opts.frame : defaults.draw_frame !== false,
    signature: opts.signature || null, signatureName: opts.signatureName || '',
  });
  return { html, pdf: opts.htmlOnly ? null : await generateExactA4Pdf(html, overflowCheck), version: t.VERSION };
};

// One test page for the printer: a ruler in mm, the page-1 text start line and the footer boxes.
// Print it at "Actual size / 100%" on plain A4, measure, then set print_offset_x_mm / print_offset_y_mm.
const calibration = async (defaults = {}) => {
  const L = require('./layout');
  const ticks = [];
  for (let mm = 0; mm <= 297; mm += 10) ticks.push(`<div style="position:absolute;left:0;top:${mm}mm;width:${mm % 50 === 0 ? 14 : 7}mm;border-top:0.2mm solid #000;font-size:7pt">${mm % 50 === 0 ? mm : ''}</div>`);
  const body = `<div style="position:absolute;left:-${L.TEXT_L}mm;top:-${L.PAGE1_TOP}mm;width:210mm;height:297mm">${ticks.join('')}
    <div style="position:absolute;left:0;right:0;top:${L.PAGE1_TOP}mm;border-top:0.3mm dashed #000;font-size:8pt">page 1 text starts here (${L.PAGE1_TOP} mm from the top)</div>
    <div style="position:absolute;left:30mm;top:20mm;font-size:10pt;line-height:1.4">CALIBRATION SHEET<br>Border should be ${L.FRAME_T} mm from the top, ${L.FRAME_B} mm from the bottom, ${L.FRAME_L} mm from the left and ${L.FRAME_R} mm from the right.<br>Measure it with a ruler. If the printer shifts it, enter the difference (mm) as the print offset.</div></div>`;
  const html = buildHtml([body], { offsetX: defaults.print_offset_x_mm, offsetY: defaults.print_offset_y_mm });
  return generateExactA4Pdf(html);
};

module.exports = { render, calibration, TEMPLATES };
