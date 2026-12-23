import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright";

const dist = join(process.cwd(), "dist");
if (!existsSync(join(dist, "index.html"))) {
  console.error("dist/index.html missing. Run npm run build first.");
  process.exit(1);
}

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  let file = normalize(join(dist, url.pathname === "/" ? "index.html" : url.pathname));
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(dist, "index.html");
  }
  res.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
});

await new Promise((resolve) => server.listen(4179, "127.0.0.1", resolve));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 773, height: 601 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});

async function visit(hash, selector) {
  await page.goto(`http://127.0.0.1:4179/${hash}`, { waitUntil: "networkidle" });
  await page.waitForSelector(selector, { timeout: 8000 });
}

try {
  await visit("#/login", "#server-url");
  await page.fill("#server-url", "http://insecure.example");
  await page.click("#qc-start");
  await page.waitForSelector("#login-error");
  const loginError = await page.textContent("#login-error");
  if (!loginError || !/HTTPS/i.test(loginError)) {
    throw new Error(`Expected HTTPS validation error, got: ${loginError}`);
  }

  await visit("#/diagnostics", "#diagnostics");
  await page.click("#test-chime");

  await visit("#/demo/home", "#home-view");
  await page.click("text=Cabin Lights");
  await page.waitForSelector("#item-view");
  await page.click("text=Mile Marker");
  await page.waitForSelector("#play-button");
  await page.click("#play-button");
  await page.waitForSelector("#passenger-notice");
  await page.click("text=Start playback");
  await page.waitForSelector("#player-canvas");
  await page.waitForTimeout(400);

  if (errors.length) {
    throw new Error(`Console/runtime errors:\n${errors.join("\n")}`);
  }
  console.log("Smoke test passed");
} finally {
  await browser.close();
  server.close();
}
