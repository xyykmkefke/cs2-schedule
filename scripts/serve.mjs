/** 零依赖静态预览服务器：node scripts/serve.mjs [port] */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const HOST = '127.0.0.1';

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
    try {
      const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
      const filePath = resolveRequestPath(root, decodeURIComponent(url.pathname));
      if (!filePath) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const body = await fs.readFile(filePath);
      const stat = await fs.stat(filePath);
      const lastModified = stat.mtime.toUTCString();
      const since = req.headers['if-modified-since'];
      // 支持条件请求：内容未变时回 304，避免每次刷新重传几百 KB JSON。
      if (since && Date.parse(since) >= Math.floor(stat.mtimeMs / 1000) * 1000) {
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