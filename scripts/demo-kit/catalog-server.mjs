// demo-kit / catalog-server.mjs —— 假的 models.dev 目录。
//
// 为什么需要它：`MODEL_CATALOG_URL` 指到它，后端才会去「上游目录」取数；
// 不指就只能打真的 models.dev，验收时结果不受控。
//
// 用法：node catalog-server.mjs [json 路径] [端口]
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] || join(here, 'catalog.json');
const port = Number(process.argv[3] || 8100);

createServer((req, res) => {
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(body);
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(String(error));
  }
}).listen(port, '127.0.0.1', () => console.log('catalog on ' + port + ' <- ' + file));
