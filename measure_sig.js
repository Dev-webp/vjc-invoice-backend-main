// Measure rendered agreement layout: signature grid, footer sig boxes, witness block.
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');
const { TEMPLATES, paginateAgreementPages } = require('./src/agreements');
const { buildHtml } = require('./src/agreements/render');
const { withWords } = require('./src/utils/agreementFields');

const executablePath = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].filter(Boolean).find((p) => fs.existsSync(p));

const main = async () => {
  const serviceKey = process.argv[2] || 'RESUME_MARKETING';
  const fields = require(process.argv[3] || './measure_fields.json');
  const t = TEMPLATES[serviceKey];
  if (!t) throw new Error('no template ' + serviceKey);
  const html = buildHtml(t.pages(withWords(fields)), {
    firstPageNormal: true, branchKey: fields.branch_key, continuous: true,
  });
  const browser = await puppeteer.launch({ executablePath, headless: true, args: [] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 794, height: 1123 }); // ~96dpi A4
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(paginateAgreementPages);
    const report = await page.evaluate(() => {
      const mm = (px) => +(px * 25.4 / 96).toFixed(2);
      const pages = [...document.querySelectorAll('.pg')];
      return pages.map((pg, i) => {
        const pr = pg.getBoundingClientRect();
        const frac = (r) => ({
          x: +((r.left - pr.left) / pr.width).toFixed(4),
          y: +((r.top - pr.top) / pr.height).toFixed(4),
          w: +(r.width / pr.width).toFixed(4),
          h: +(r.height / pr.height).toFixed(4),
        });
        const q = (sel) => { const el = pg.querySelector(sel); return el ? { rect: frac(el.getBoundingClientRect()), mm: { t: mm(el.getBoundingClientRect().top - pr.top), l: mm(el.getBoundingClientRect().left - pr.left), w: mm(el.getBoundingClientRect().width), h: mm(el.getBoundingClientRect().height) }, text: (el.textContent || '').trim().slice(0, 60) } : null; };
        const sigCols = [...pg.querySelectorAll('.sourceSignatureColumn')].map((el) => ({ rect: frac(el.getBoundingClientRect()), text: (el.textContent || '').trim().slice(0, 80) }));
        const sigGrid = q('.sourceSignatureGrid');
        const witness = q('.witnessBlock');
        const footSigs = [...pg.querySelectorAll('.foot .sig')].map((el) => ({ rect: frac(el.getBoundingClientRect()), label: (el.textContent || '').trim().slice(0, 60) }));
        const sigZones = [...pg.querySelectorAll('[data-sig]')].map((el) => ({
          kind: el.getAttribute('data-sig'), rect: frac(el.getBoundingClientRect()),
          text: (el.textContent || '').trim().slice(0, 40),
        }));
        return { page: i + 1, pageMm: { w: mm(pr.width), h: mm(pr.height) }, body: q('.body'), sigGrid, sigCols, witness, footSigs, sigZones };
      });
    });
    console.log(JSON.stringify(report, null, 1));
  } finally {
    await browser.close();
  }
};
main().catch((e) => { console.error(e); process.exit(1); });
