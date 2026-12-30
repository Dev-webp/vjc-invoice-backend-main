const puppeteer = require('puppeteer-core');
(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  try {
    await page.goto('https://www.mastersportal.com/search?q=&degree=2&country=canada', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await new Promise(r => setTimeout(r, 5000));
    const title = await page.title();
    const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 500));
    console.log('TITLE:', title);
    console.log('BODY:', bodyText);
    const html = await page.content();
    require('fs').writeFileSync('C:/Users/pc/ProjectsInvoice/Projects/vjc-invoice/backend/data/mp-test.html', html);
  } catch (e) { console.log('ERR:', e.message); }
  await browser.close();
})();
