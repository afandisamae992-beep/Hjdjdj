const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const archiver = require('archiver');
const { scrapeWebsite, downloadFiles } = require('./scraper');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// สร้างโฟลเดอร์ dump
const DUMP_DIR = path.join(__dirname, 'dumps');
if (!fs.existsSync(DUMP_DIR)) fs.mkdirSync(DUMP_DIR);

// API endpoint หลัก
app.post('/api/dump', async (req, res) => {
  const { url, options } = req.body;
  
  if (!url) return res.status(400).json({ error: 'กรุณาใส่ URL' });
  
  try {
    new URL(url); // validate URL
  } catch {
    return res.status(400).json({ error: 'URL ไม่ถูกต้อง' });
  }

  const jobId = Date.now().toString(36);
  const jobDir = path.join(DUMP_DIR, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  try {
    console.log(`[${jobId}] เริ่มดึงข้อมูลจาก ${url}`);
    
    const result = await scrapeWebsite(url, jobDir, options || {});
    
    // สร้าง ZIP
    const zipPath = path.join(DUMP_DIR, `${jobId}.zip`);
    await createZip(jobDir, zipPath);

    res.json({
      success: true,
      jobId,
      ...result,
      downloadUrl: `/api/download/${jobId}`
    });
  } catch (err) {
    console.error(`[${jobId}] Error:`, err);
    res.status(500).json({ error: err.message, jobId });
  }
});

// ดาวน์โหลด ZIP
app.get('/api/download/:jobId', (req, res) => {
  const zipPath = path.join(DUMP_DIR, `${req.params.jobId}.zip`);
  if (!fs.existsSync(zipPath)) return res.status(404).send('ไม่พบไฟล์');
  res.download(zipPath);
});

// ดูรายการไฟล์
app.get('/api/files/:jobId', (req, res) => {
  const jobDir = path.join(DUMP_DIR, req.params.jobId);
  if (!fs.existsSync(jobDir)) return res.status(404).json({ error: 'ไม่พบ job' });
  
  const files = [];
  const walk = (dir, base = '') => {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      const rel = path.join(base, f);
      if (fs.statSync(full).isDirectory()) walk(full, rel);
      else files.push({ path: rel, size: fs.statSync(full).size });
    }
  };
  walk(jobDir);
  res.json({ files });
});

// ดูเนื้อหาไฟล์
app.get('/api/file/:jobId/*', (req, res) => {
  const jobDir = path.join(DUMP_DIR, req.params.jobId);
  const filePath = path.join(jobDir, req.params[0]);
  
  if (!filePath.startsWith(jobDir)) return res.status(403).send(' forbidden');
  if (!fs.existsSync(filePath)) return res.status(404).send('ไม่พบไฟล์');
  
  res.sendFile(filePath);
});

function createZip(sourceDir, outPath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(outPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    out.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(out);
    archive.directory(sourceDir, false);
    archive.finalize();
  });
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Server: http://localhost:${PORT}`));
