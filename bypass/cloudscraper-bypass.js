const cloudscraper = require('cloudscraper');

/**
 * Bypass Cloudflare แบบไม่ต้อง browser
 */
async function cloudScrape(url) {
  const options = {
    uri: url,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    cloudflareMaxTimeout: 60000,
    followAllRedirects: true,
    challengesToSolve: 3,
  };

  return new Promise((resolve, reject) => {
    cloudscraper.get(options, (err, res, body) => {
      if (err) return reject(err);
      if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
      resolve(body);
    });
  });
}

module.exports = { cloudScrape };
