// Petit serveur statique pour graphe.tripleperformance.fr :
//   - sert public/ (page, bundle, données), avec les versions .gz précalculées si le client les accepte
//   - (re)construit public/data/graph.json au démarrage s'il manque, puis chaque nuit à GRAPH_REBUILD_HOUR (heure locale)

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.GRAPH_OUTPUT_DIR || path.join(PUBLIC_DIR, 'data');
const PORT = Number(process.env.PORT || 3000);
const REBUILD_HOUR = Number(process.env.GRAPH_REBUILD_HOUR ?? 4);

const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
};

const log = (...a) => console.log(new Date().toISOString(), ...a);

const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') { res.writeHead(200).end('ok'); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }

    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end(); return; }
    if (rel.endsWith('/')) rel += 'index.html';
    const root = rel.startsWith('/data/') ? DATA_DIR : PUBLIC_DIR;
    const file = path.normalize(path.join(root, rel.startsWith('/data/') ? rel.slice(6) : rel));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }

    let stat;
    try { stat = fs.statSync(file); } catch { stat = null; }
    if (!stat?.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Introuvable'); return; }

    const headers = {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        // Seules les polices (dist/assets/) ont un nom haché : cache long pour elles. Le reste (page, bundle, données)
        // garde le même nom d'une version à l'autre : le navigateur revalide à chaque fois (304 via l'ETag si inchangé).
        'Cache-Control': rel.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        ETag: `"${stat.size.toString(36)}-${stat.mtimeMs.toString(36)}"`,
        Vary: 'Accept-Encoding',
    };
    if (req.headers['if-none-match'] === headers.ETag) { res.writeHead(304, headers).end(); return; }

    let body = file;
    if (/\bgzip\b/.test(req.headers['accept-encoding'] || '') && fs.existsSync(`${file}.gz`)) {
        body = `${file}.gz`;
        headers['Content-Encoding'] = 'gzip';
    }
    headers['Content-Length'] = fs.statSync(body).size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(body).pipe(res);
});
server.listen(PORT, () => log(`Serveur graphe à l'écoute sur le port ${PORT}`));

// --- Reconstruction du graphe ---------------------------------------------------------------------
let building = false;
function rebuild(reason) {
    if (building) return;
    building = true;
    log(`Reconstruction du graphe (${reason})…`);
    const child = fork(path.join(__dirname, 'build', 'build-graph.mjs'), { env: { ...process.env, GRAPH_OUTPUT_DIR: DATA_DIR } });
    child.on('exit', code => {
        building = false;
        log(code === 0 ? 'Graphe reconstruit.' : `Échec de la reconstruction du graphe (code ${code}).`);
    });
}
function scheduleNightly() {
    const next = new Date();
    next.setHours(REBUILD_HOUR, 0, 0, 0);
    if (next <= new Date()) next.setDate(next.getDate() + 1);
    setTimeout(() => { rebuild('reconstruction nocturne'); scheduleNightly(); }, next - Date.now());
}
if (!fs.existsSync(path.join(DATA_DIR, 'graph.json'))) rebuild('aucun graphe disponible');
scheduleNightly();
