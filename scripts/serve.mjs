/** 零依赖静态预览服务器：node scripts/serve.mjs [port] */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const HOST = '127.0.0.1';
// IMF-fixdate（RFC 7231）——只接受浏览器实际发送的格式。
const HTTP_DATE = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * 把请求路径解析为根目录内的文件；越界或点目录（.git 等）返回 null。
 * 仅用字符串前缀挡不住 `../cs2-schedule-evil` 这类同名前缀兄弟目录。
 */
export function resolveRequestPath(root, pathname) {
  let target = pathname;
  if (target.endsWith('/')) target += 'index.html';
  const filePath = path.join(root, target);
  const rel = path.relative(root, filePath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (rel.split(path.sep).some((segment) => segment.startsWith('.'))) return null;
  return filePath;
}

export function createServer(root = ROOT) {
  return http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, {
        Allow: 'GET, HEAD',
        'Content-Type': 'text/plain; charset=utf-8',
      }).end('Method Not Allowed');
      return;
    }
    try {
      const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
      const filePath = resolveRequestPath(root, decodeURIComponent(url.pathname));
      if (!filePath) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const handle = await fs.open(filePath, 'r');
      let body;
      let stat;
      try {
        // 同一 fd 先 stat 再读，避免两次路径访问之间文件被 rename 换掉（旧字节配新 mtime）。
        stat = await handle.stat();
        body = await handle.readFile();
      } finally {
        await handle.close();
      }
      const lastModified = stat.mtime.toUTCString();
      const since = req.headers['if-modified-since'];
      // 支持条件请求：内容未变时回 304，避免每次刷新重传几百 KB JSON。
      // 只接受标准 HTTP-date；Date.parse 能收下的 0、9999-12-31 等非合法值一律忽略。
      if (since && HTTP_DATE.test(since) && Date.parse(since) >= Math.floor(stat.mtimeMs / 1000) * 1000) {
        res.writeHead(304, { 'Last-Modified': lastModified });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'Last-Modified': lastModified,
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not Found');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createServer().listen(PORT, HOST, () => {
    console.log(`预览地址：http://${HOST}:${PORT}/`);
  });
}