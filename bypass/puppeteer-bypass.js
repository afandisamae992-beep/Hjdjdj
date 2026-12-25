const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());

/**
 * เปิด browser แบบ stealth + bypass anti-bot หลายชั้น
 */
async function launchStealthBrowser(url, options = {}) {
  const browser = await puppeteer.launch({
    headless: options.headless === false ? false : 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-dev-shm-usage',
      '--disable-web-security',
      '--disable-features=IsolateOrigins,site-per-process',
      '--window-size=1920,1080',
      '--lang=en-US,en',
      '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    ],
  });

  try {
    const page = await browser.newPage();

    // ตั้ง viewport + headers
    await page.setViewport({ width: 1920, height: 1080 });
    await page.setExtraHTTPHeaders({
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    });

    // Override navigator.webdriver + ปลีกๆ
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
      
      // Chrome object
      window.chrome = { runtime: {}, loadTimes: () => {}, csi: () => {} };
      
      // Permissions
      const origQuery = window.navigator.permissions.query;
      window.navigator.permissions.query = (params) =>
        params.name === 'notifications'
          ? Promise.resolve({ state: Notification.permission })
          : origQuery(params);

      // WebGL vendor
      const getParameter = WebGLRenderingContext.prototype.getParameter;
      WebGLRenderingContext.prototype.getParameter = function(p) {
        if (p === 37445) return 'Intel Inc.';
        if (p === 37446) return 'Intel Iris OpenGL Engine';
        return getParameter.apply(this, [p]);
      };
    });

    // เก็บ cookies
    const cookies = [];
    page.on('response', async (res) => {
      const setCookie = res.headers()['set-cookie'];
      if (setCookie) cookies.push(...setCookie);
    });

    // ไปที่ URL (waitUntil: networkidle2 คือรอ network นิ่ง)
    console.log('  → Navigate:', url);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

    // ===== Bypass ชั้นที่ 1: Cloudflare / JS Challenge =====
    await handleCloudflareChallenge(page);

    // ===== Bypass ชั้นที่ 2: รอ JS challenge / redirect =====
    for (let i = 0; i < 3; i++) {
      const isChallenge = await page.evaluate(() => {
        const text = document.body?.innerText?.toLowerCase() || '';
        return text.includes('checking your browser') ||
               text.includes('just a moment') ||
               text.includes('ddos-guard') ||
               text.includes('please wait');
      });
      
      if (!isChallenge) break;
      
      console.log(`  ⏳ รอ challenge (${i + 1}/3)...`);
      await page.waitForTimeout(8000);
    }

    // ===== รอ network idle =====
    try {
      await page.waitForNetworkIdle({ idleTime: 2000, timeout: 15000 });
    } catch {}

    // ===== Scroll ลงเพื่อ trigger lazy load =====
    await autoScroll(page);

    // ===== รอ JS render =====
    await page.waitForTimeout(2000);

    // ===== ดึง HTML =====
    const html = await page.content();

    await browser.close();

    return { html, cookies };
  } catch (err) {
    await browser.close();
    throw err;
  }
}

async function handleCloudflareChallenge(page) {
  try {
    // หา Turnstile iframe
    const frames = page.frames();
    for (const frame of frames) {
      const url = frame.url();
      if (url.includes('challenges.cloudflare.com') || url.includes('turnstile')) {
        console.log('  → พบ Cloudflare Turnstile, รอ...');
        await page.waitForTimeout(5000);
        
        // ลองคลิก checkbox ถ้ามี
        try {
          const checkbox = await frame.$('input[type="checkbox"]');
          if (checkbox) await checkbox.click();
        } catch {}
      }
    }
  } catch {}
}

async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise(resolve => {
      let total = 0;
      const distance = 300;
      const timer = setInterval(() => {
        window.scrollBy(0, distance);
        total += distance;
        if (total >= document.body.scrollHeight) {
          clearInterval(timer);
          resolve();
        }
      }, 100);
    });
  });
}

module.exports = { launchStealthBrowser };
