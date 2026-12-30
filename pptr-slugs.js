const puppeteer = require('puppeteer-core');
const fs = require('fs');
(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox','--disable-blink-features=AutomationControlled'] });
  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  for (const c of ['ireland','austria']) {
    try {
      await page.goto(`https://www.mastersportal.com/search/master/${c}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await new Promise(r=>setTimeout(r,4000));
      const title = await page.title();
      const m = title.match(/([\d.,k]+)\s*Master/i);
      console.log(c, '->', title.slice(0,80));
    } catch(e){ console.log(c,'ERR',e.message); }
    await new Promise(r=>setTimeout(r,5000));
  }
  await browser.close();
})();
