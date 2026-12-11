const fs = require("fs");
const path = require("path");
const chromium = require("@sparticuz/chromium");
const puppeteer = require("puppeteer-core");

const getBrowserOptions = async () => {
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

const pdfService = {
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