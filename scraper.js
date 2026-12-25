const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const axios = require('axios');
const { launchStealthBrowser } = require('./bypass/puppeteer-bypass');
const { cloudScrape } = require('./bypass/cloudscraper-bypass');

const ASSET_EXTENSIONS = ['.html', '.css', '.js', '.png', '.jpg', '.jpeg', '.gif',
  '.svg', '.webp', '.ico', '.json', '.xml', '.woff', '.woff2', '.ttf', '.eot', '.mp4', '.pdf'];

/**
 * ตรวจสอบว่าโดน anti-bot ไหม
 */
async function detectAntiBot(response) {
  if (!response) return true;
  const status = response.status;
  const body = (response.data || '').toString().toLowerCase();
  
  // Cloudflare
  if (body.includes('cf-browser-verification') || 
      body.includes('checking your browser') ||
      body.includes('cf-challenge') ||
      body.includes('cloudflare')) return true;
  
  // DDoS-Guard / Sucuri / Akamai
  if (body.includes('ddos-guard') || 
      body.includes('sucuri') || 
      body.includes('akamai bot manager')) return true;
  
  // reCAPTCHA / hCaptcha challenge
  if (body.includes('recaptcha') && body.includes('challenge')) return true;
  if (body.includes('hcaptcha')) return true;
  
  // Bot status codes
  if (status === 403 || status === 429 || status === 503) return true;
  
  return false;
}

/**
 * ฟังก์ชันหลัก: ดึงเว็บ + ไฟล์ทั้งหมด
 */
async function scrapeWebsite(url, jobDir, options) {
  const baseUrl = new URL(url);
  const log = [];
  const addLog = (msg) => { log.push(msg); console.log(`  → ${msg}`); };

  // ===== STEP 1: ลองใช้ axios ปกติก่อน =====
  addLog('嘗試用一般 HTTP request...');
  let html = null;
  let useBrowser = false;
  
  try {
    const res = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
                      '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept-Encoding': 'gzip, deflate, br',
      },
      timeout: 15000,
      validateStatus: () => true,
      maxRedirects: 5,
    });
    
    if (await detectAntiBot(res)) {
      addLog('⚠️ ตรวจพบ anti-bot! เปลี่ยนไปใช้ browser bypass...');
      useBrowser = true;
    } else {
      html = res.data;
      addLog(`✅ ดึง HTML สำเร็จ (${html.length} bytes)`);
    }
  } catch (err) {
    addLog(`HTTP ล้มเหลว: ${err.message}`);
    useBrowser = true;
  }

  // ===== STEP 2: ลอง cloudscraper (สำหรับ Cloudflare) =====
  if (!html && !useBrowser) {
    try {
      addLog('嘗試 cloudscraper...');
      html = await cloudScrape(url);
      addLog(`✅ cloudscraper สำเร็จ`);
    } catch (e) {
      addLog(`cloudscraper ล้มเหลว: ${e.message}`);
      useBrowser = true;
    }
  }

  // ===== STEP 3: ใช้ Puppeteer + Stealth (bypass ส่วนใหญ่) =====
  if (!html || useBrowser) {
    addLog('🤖 เปิดใช้ Puppeteer Stealth Browser...');
    const browserResult = await launchStealthBrowser(url, options);
    html = browserResult.html;
    addLog(`✅ Browser ดึงสำเร็จ (${html.length} bytes)`);
    
    if (browserResult.cookies) {
      addLog(`🍪 ได้ ${browserResult.cookies.length} cookies`);
    }
  }

  if (!html) throw new Error('ไม่สามารถดึง HTML ได้');

  // ===== STEP 4: บันทึก HTML หลัก =====
  const mainFile = path.join(jobDir, 'index.html');
  fs.writeFileSync(mainFile, html, 'utf8');
  addLog(`💾 บันทึก index.html`);

  // ===== STEP 5: หาไฟล์ที่ reference ทั้งหมด =====
  const $ = cheerio.load(html);
  const assets = new Set();
  const base = `${baseUrl.protocol}//${baseUrl.host}`;

  // หา assets จาก tags ต่างๆ
  $('link[href]').each((_, el) => assets.add(resolveUrl($(el).attr('href'), base)));
  $('script[src]').each((_, el) => assets.add(resolveUrl($(el).attr('src'), base)));
  $('img[src]').each((_, el) => assets.add(resolveUrl($(el).attr('src'), base)));
  $('img[srcset]').each((_, el) => {
    $(el).attr('srcset').split(',').forEach(s => {
      assets.add(resolveUrl(s.trim().split(' ')[0], base));
    });
  });
  $('source[src]').each((_, el) => assets.add(resolveUrl($(el).attr('src'), base)));
  $('video[src]').each((_, el) => assets.add(resolveUrl($(el).attr('src'), base)));
  $('audio[src]').each((_, el) => assets.add(resolveUrl($(el).attr('src'), base)));
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (href && /\.(pdf|zip|docx?|xlsx?|pptx?)$/i.test(href)) {
      assets.add(resolveUrl(href, base));
    }
  });

  // CSS inline imports
  const inlineCss = $('style').text();
  extractCssUrls(inlineCss).forEach(u => assets.add(resolveUrl(u, base)));

  const assetList = [...assets].filter(Boolean).filter(u => u.startsWith('http'));
  addLog(`🔎 พบ ${assetList.length} ไฟล์ที่ต้องดึง`);

  // ===== STEP 6: ดาวน์โหลดไฟล์ทั้งหมด =====
  const downloaded = [];
  const failed = [];
  
  for (const assetUrl of assetList) {
    try {
      const dest = await downloadFile(assetUrl, jobDir, base);
      if (dest) {
        downloaded.push({ url: assetUrl, path: dest });
        addLog(`  ⬇️ ${dest}`);
      }
    } catch (e) {
      failed.push({ url: assetUrl, error: e.message });
    }
  }

  // ===== STEP 7: ดึง CSS แล้วหา url() เพิ่มเติม =====
  for (const item of downloaded) {
    if (item.path.endsWith('.css')) {
      const cssPath = path.join(jobDir, item.path);
      const css = fs.readFileSync(cssPath, 'utf8');
      const moreUrls = extractCssUrls(css);
      for (const u of moreUrls) {
        const abs = resolveUrl(u, item.url);
        if (!abs) continue;
        try {
          const dest = await downloadFile(abs, jobDir, base);
          if (dest) {
            downloaded.push({ url: abs, path: dest });
            addLog(`  ⬇️ (from CSS) ${dest}`);
          }
        } catch {}
      }
    }
  }

  // ===== STEP 8: บันทึก manifest =====
  const manifest = {
    url,
    timestamp: new Date().toISOString(),
    totalFiles: downloaded.length,
    files: downloaded,
    failed,
    log,
  };
  fs.writeFileSync(path.join(jobDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  return {
    totalFiles: downloaded.length,
    failed: failed.length,
    mainHtmlSize: html.length,
    log,
  };
}

/**
 * ดาวน์โหลดไฟล์เดี่ยว
 */
async function downloadFile(url, jobDir, base) {
  const urlObj = new URL(url);
  const relPath = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\//, '');
  
  // ป้องกัน path traversal
  const safePath = relPath.replace(/\.\./g, '').replace(/[<>:"|?*]/g, '_');
  const destPath = path.join(jobDir, safePath);
  
  if (fs.existsSync(destPath)) return safePath; // already downloaded
  
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  
  const res = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 20000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      'Referer': base + '/',
    },
    validateStatus: () => true,
  });
  
  if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
  
  fs.writeFileSync(destPath, Buffer.from(res.data));
  return safePath;
}

function resolveUrl(url, base) {
  if (!url) return null;
  url = url.trim();
  if (url.startsWith('data:') || url.startsWith('javascript:') || url.startsWith('#')) return null;
  try {
    return new URL(url, base).href;
  } catch {
    return null;
  }
}

function extractCssUrls(css) {
  const urls = [];
  const re = /url\(['"]?([^'")]+)['"]?\)/g;
  let m;
  while ((m = re.exec(css)) !== null) {
    if (!m[1].startsWith('data:')) urls.push(m[1]);
  }
  const imp = /@import\s+(?:url\()?['"]?([^'")\s]+)['"]?\)?/g;
  while ((m = imp.exec(css)) !== null) urls.push(m[1]);
  return urls;
}

module.exports = { scrapeWebsite, downloadFiles: downloadFile };
