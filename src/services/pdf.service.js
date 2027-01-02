const fs = require("fs");
const path = require("path");
const chromium = require("@sparticuz/chromium");
const puppeteer = require("puppeteer-core");

const getBrowserOptions = async () => {
  if (process.platform !== "win32" && process.env.PUPPETEER_EXECUTABLE_PATH) {
    return { args: ["--no-sandbox", "--disable-setuid-sandbox"], executablePath: process.env.PUPPETEER_EXECUTABLE_PATH };
  }
  if (process.platform !== "win32") {
    return {
      args: chromium.args,
      executablePath: await chromium.executablePath(),
    };
  }

  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
  ].filter(Boolean);
  const executablePath = candidates.find((candidate) => fs.existsSync(candidate));

  if (!executablePath) {
    throw new Error("Chrome or Edge is required for local PDF generation. Set PUPPETEER_EXECUTABLE_PATH.");
  }

  return { args: [], executablePath };
};

// Exact A4, no margins, fixed pages. `check` runs inside the page before printing and returns a list of problems;
// if there are any, nothing is printed (used so that text that does not fit a page is never silently cut).
// `measure` runs after `check` and its return value is handed back as `measurements` (e.g. signature zones).
const generateExactA4Pdf = async (html, {
  prepare, check, measure, mediaType,
  overflowCode = "AGREEMENT_OVERFLOW",
  overflowMessage = "Agreement text does not fit the page: ",
} = {}) => {
  const browser = await puppeteer.launch({ ...(await getBrowserOptions()), headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load" });
    if (mediaType) await page.emulateMediaType(mediaType);
    await page.evaluate(() => document.fonts.ready);
    if (prepare) await page.evaluate(prepare);
    if (check) {
      const problems = await page.evaluate(check);
      if (problems && problems.length) {
        const e = new Error(overflowMessage + problems.join("; "));
        e.code = overflowCode;
        throw e;
      }
    }
    const measurements = measure ? await page.evaluate(measure) : null;
    const pdf = Buffer.from(await page.pdf({
      width: "210mm", height: "297mm", printBackground: true, preferCSSPageSize: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    }));
    return { pdf, measurements };
  } finally {
    await browser.close();
  }
};

const countPdfPages = (pdf) => (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length;

const pdfService = {
  generateExactA4Pdf,
  generateInvoicePdf: async (html) => {
    const { pdf } = await generateExactA4Pdf(html, {
      mediaType: "print",
      overflowCode: "INVOICE_OVERFLOW",
      overflowMessage: "Invoice content does not fit one A4 page: ",
      check: () => {
        const page = document.querySelector(".invoice-page");
        if (!page) return ["invoice page is missing"];

        const pageRect = page.getBoundingClientRect();
        const tolerance = 1;
        const problems = [];
        if (page.scrollHeight > page.clientHeight + tolerance) problems.push("content extends below the A4 page");
        if (page.scrollWidth > page.clientWidth + tolerance) problems.push("content extends beyond the A4 page width");

        for (const section of page.querySelectorAll("[data-fit-section]")) {
          const rect = section.getBoundingClientRect();
          const label = section.getAttribute("data-fit-section");
          if (rect.bottom > pageRect.bottom + tolerance) problems.push(`${label} extends below the page`);
          if (rect.right > pageRect.right + tolerance) problems.push(`${label} extends beyond the page width`);
        }
        return problems;
      },
    });

    const pageCount = countPdfPages(pdf);
    if (pageCount !== 1) {
      const error = new Error(`Invoice PDF must contain exactly one A4 page; generated ${pageCount}.`);
      error.code = "INVOICE_PAGE_COUNT";
      throw error;
    }
    return pdf;
  },
  generatePdfFromHtml: async (html) => {
    try {
      console.log("========== PDF DEBUG START ==========");
      console.log("Node Version:", process.version);

      const browserOptions = await getBrowserOptions();
      console.log("Executable Path:", browserOptions.executablePath);
      console.log("Chromium Args:", browserOptions.args);

      const browser = await puppeteer.launch({
        ...browserOptions,
        headless: true,
      });

      console.log("Browser launched successfully");

      try {
        const page = await browser.newPage();
        console.log("New page created");

        await page.setContent(html, {
          waitUntil: "networkidle0",
        });

        console.log("HTML loaded");

        const pdfBuffer = await page.pdf({
          format: "A4",
          printBackground: true,
          margin: {
            top: "10px",
            bottom: "10px",
            left: "10px",
            right: "10px",
          },
        });

        console.log("PDF generated successfully");
        console.log("========== PDF DEBUG END ==========");

        return pdfBuffer;
      } finally {
        await browser.close();
        console.log("Browser closed");
      }
    } catch (error) {
      console.error("========== PDF ERROR ==========");
      console.error(error);
      console.error(error.stack);
      console.error("========== PDF ERROR END ==========");

      throw error;
    }
  },
};

module.exports = pdfService;