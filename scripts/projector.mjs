// Optional, local-only companion for a laptop plugged into a projector.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname } from 'node:path';
import qr from 'qrcode-terminal';

const port = Number(process.env.PORT || 4390);
const localTest = process.env.HOST === '127.0.0.1';
const addresses = localTest ? ['127.0.0.1'] : Object.values(networkInterfaces()).flat()
  .filter(info => info.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(info.address))
  .map(info => info.address);
const hosts = new Set(['127.0.0.1', ...addresses].map(ip => ip + ':' + port));
const key = randomBytes(18).toString('base64url');
const route = '/layout/' + key;
const viewers = new Set();
const types = {
  '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.png':'image/png',
  '.woff2':'font/woff2', '.webp':'image/webp', '.webmanifest':'application/manifest+json', '.json':'application/json'
};
const files = new Map();
for (const file of await readdir('dist', { recursive:true })) {
  if (types[extname(file)]) files.set('/' + file.replaceAll('\\','/'), await readFile('dist/' + file));
}
let latest = '';
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const fail = code => res.writeHead(code).end();
  const host = req.headers.host;
  if (!hosts.has(host)) return fail(403);
  const path = req.url.split('?')[0];
  if (path === route && req.method === 'GET' && req.socket.remoteAddress === '127.0.0.1') {
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    res.write(': connected\n\n' + latest);
    viewers.add(res);
    res.on('close', () => viewers.delete(res));
    return;
  }
  if (path === route && req.method === 'POST') {
    if (req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json') return fail(403);
    if (!(Number(req.headers['content-length']) <= 512000)) return fail(413);
    try {
      let data = '';
      req.setEncoding('utf8');
      for await (const chunk of req) data += chunk;
      const layout = JSON.parse(data);
      if (!Array.isArray(layout?.balls) || !Array.isArray(layout.annotations)) return fail(400);
      latest = 'data: ' + JSON.stringify(layout) + '\n\n';
      for (const client of viewers) client.write(latest);
      return res.writeHead(204).end();
    } catch { return fail(400); }
  }
  const name = path === '/' ? '/index.html' : path;
  if (req.method !== 'GET' || !files.has(name)) return fail(404);
  res.writeHead(200, {'Content-Type':types[extname(name)]}).end(files.get(name));
});
server.listen(port,localTest ? '127.0.0.1' : '0.0.0.0', () => {
  console.log('Open this address on the projector screen\nhttp://127.0.0.1:' + port + '/?display=' + key);
  console.log('Scan on the same private Wi-Fi network to control the table. Press Ctrl+C to stop.');
  if (!addresses.length) console.log('No private Wi-Fi or Ethernet address found.');
  for (const ip of addresses) {
    const url = 'http://' + ip + ':' + port + '/?remote=' + key;
    console.log(url);
    qr.generate(url, {small:true});
  }
});
