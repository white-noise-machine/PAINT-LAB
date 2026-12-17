// Tiny static file server for Playwright. Node builtins only.
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const port = 5173;

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ora': 'image/openraster'
};

const srv = http.createServer((req, res) => {
  let url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') url = '/index.html';
  const full = path.join(root, url);
  if (!full.startsWith(root)) { res.statusCode = 403; return res.end('forbidden'); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.statusCode = 404; return res.end('not found: ' + url); }
    res.setHeader('Content-Type', types[path.extname(full).toLowerCase()] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  });
});
srv.listen(port, '127.0.0.1', () => console.log('serving', root, 'at http://127.0.0.1:' + port));
