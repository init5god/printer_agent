// agent.js
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';

import os from 'os';
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
const { printPdfWithSumatra } = require('print-sumatra');
const execFileAsync = promisify(execFile);

import axios from 'axios';
import printerPkg from 'pdf-to-printer'; // CommonJS module
const { getPrinters, print } = printerPkg;

// ---------- Windows: ensure SumatraPDF exists on disk ----------
import child_process from 'child_process';
import { fileURLToPath } from 'url';

const BIN_DIR = path.join(os.homedir(), '.onisys-print-agent', 'bin');
try { fs.mkdirSync(BIN_DIR, { recursive: true }); } catch { }
const SUMATRA_PATH = path.join(BIN_DIR, 'SumatraPDF.exe');

function resolveHere() {
    try { if (typeof __dirname !== 'undefined') return __dirname; } catch { }
    try { return path.dirname(fileURLToPath(import.meta.url)); } catch { }
    return process.cwd();
}

function writeFileFromSnapshot(snapPath, outPath) {
    const buf = fs.readFileSync(snapPath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    try { fs.chmodSync(outPath, 0o755); } catch { }
}

function ensureWinPdfTool() {
    if (os.platform() !== 'win32') return;
    try {
        // ✅ Always ensure bin folder exists
        fs.mkdirSync(BIN_DIR, { recursive: true });

        // Skip if Sumatra already present
        if (fs.existsSync(SUMATRA_PATH)) return;

        const here = resolveHere();

        // Look for our vendored Sumatra inside pkg snapshot
        let snap = path.join(here, 'vendor', 'SumatraPDF.exe');
        if (!fs.existsSync(snap)) {
            const alt = path.join(here, 'vendor', 'Win32', 'SumatraPDF.exe');
            if (fs.existsSync(alt)) snap = alt;
        }

        if (!fs.existsSync(snap)) {
            console.error('[agent] SumatraPDF not found inside package at:', snap);
            return;
        }

        console.log('[agent] Extracting SumatraPDF to', SUMATRA_PATH);
        writeFileFromSnapshot(snap, SUMATRA_PATH);
    } catch (e) {
        console.error('[agent] ensureWinPdfTool failed:', e?.message || e);
    }
}

ensureWinPdfTool();

ensureWinPdfTool();
// --- Persistent config (user-friendly) ---
const CONFIG_DIR = path.join(os.homedir(), '.printer_agent');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

function readConfig() {
    try {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
        return JSON.parse(raw);
    } catch {
        return {};
    }
}

function saveConfig(cfg) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

// runtime settings: env > saved config > fallback
let config = readConfig();

function getSetting(key, fallback = undefined) {
    return process.env[key] ?? config[key] ?? fallback;
}

// Use these everywhere else in the file:
// const API_BASE = getSetting('API_BASE', '');   // e.g., https://client1.api.onisys.mx
// const ROUTE_ID = getSetting('ROUTE_ID', '');
const PRINTER_NAME = getSetting('PRINTER_NAME', '');

const app = express();
const PORT = process.env.PORT || 27182;

// ===== CORS allowlist (adjust as needed) =====
const ALLOW_ORIGINS = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'https://admin.onisys.mx',
    /\.onisys\.mx$/ // any *.onisys.mx
];

const corsOptions = {
    origin(origin, cb) {
        if (!origin) return cb(null, true); // curl/native apps
        const allowed = ALLOW_ORIGINS.some((o) =>
            o instanceof RegExp ? o.test(origin) : o === origin
        );
        if (allowed) return cb(null, true);
        return cb(new Error(`Not allowed by CORS: ${origin}`));
    },
    credentials: true,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'x-machine-key'],
};

app.use(morgan('tiny'));
app.use(express.json({ limit: '2mb' }));
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// ===== Health =====
app.get('/health', (req, res) => {
    res.json({ ok: true, agent: 'onisys-print-agent', version: '0.2.0' });
});

// ===== macOS/Linux printers via CUPS (lpstat) =====
async function listPrintersUnix() {
    let defaultPrinter = null;
    try {
        const { stdout: dOut } = await execFileAsync('lpstat', ['-d']);
        const m = dOut.match(/default destination:\s*(.+)$/m);
        if (m) defaultPrinter = m[1].trim();
    } catch (_) {
        // ignore
    }

    const printers = [];
    try {
        const { stdout: pOut } = await execFileAsync('lpstat', ['-p']);
        for (const line of pOut.split('\n')) {
            const m = line.match(/^printer\s+(\S+)/);
            if (m) {
                const name = m[1];
                printers.push({
                    name,
                    status: null,
                    isDefault: defaultPrinter ? name === defaultPrinter : false,
                    options: null,
                });
            }
        }
    } catch (e) {
        throw new Error('Could not list printers via lpstat. Is CUPS installed and printer added?');
    }

    if (printers.length === 0) {
        return defaultPrinter
            ? [{ name: defaultPrinter, status: null, isDefault: true, options: null }]
            : [];
    }
    return printers;
}

// ===== List printers (cross-platform) =====
app.get('/printers', async (req, res) => {
    try {
        const platform = os.platform(); // 'win32' | 'darwin' | 'linux' | ...
        let printers;

        if (platform === 'win32') {
            const raw = await getPrinters();
            printers = raw.map((p) => ({
                name: p.name,
                status: p.status || null,
                isDefault: !!p.isDefault,
                options: p.options || null,
            }));
        } else if (platform === 'darwin' || platform === 'linux') {
            printers = await listPrintersUnix();
        } else {
            throw new Error('Operating System not supported');
        }

        res.json({ printers });
    } catch (e) {
        res.status(500).json({ error: e.message || String(e) });
    }
});

// ===== Print a remote PDF =====
app.post('/print', async (req, res) => {
    const platform = os.platform(); // 'win32' | 'darwin' | 'linux' | ...
    const { printer, pdfUrl, title, paperSize = 'A4', fit = true } = req.body || {};
    const bodyPrinter = (req.body && req.body.printer) ? String(req.body.printer).trim() : '';
    const chosenPrinter = bodyPrinter || PRINTER_NAME || undefined; // undefined => system default
    //
    if (!pdfUrl) return res.status(400).json({ error: 'Missing pdfUrl' });

    // 1) Download to a temp file
    const tmpFile = path.join(os.tmpdir(), `onisys_${Date.now()}.pdf`);
    try {
        const response = await axios.get(pdfUrl, { responseType: 'arraybuffer', timeout: 30000 });
        fs.writeFileSync(tmpFile, response.data);
    } catch (e) {
        return res.status(500).json({ error: `Download failed: ${e.message || String(e)}` });
    }

    // Small helper to cleanup and respond
    const finish = (ok, payload) => {
        fs.unlink(tmpFile, () => { });
        if (ok) return res.json({ ok: true });
        return res.status(500).json({ error: payload });
    };

    // 2) Platform-specific printing
    try {
        // after you download pdfUrl to tmpFile and before you unlink it:
        if (os.platform() === 'win32') {
            // 1) Normalize printer value to a clean string
            const raw = req.body?.printer;
            const chosenPrinter = typeof raw === 'string'
                ? raw.trim()
                : (raw && typeof raw === 'object'
                    ? String(raw.name ?? raw.value ?? '').trim()
                    : '');

            // 2) Build Sumatra args
            //    Correct forms are:
            //    SumatraPDF.exe -print-to "Printer Name" file.pdf -silent -exit-on-print
            //    SumatraPDF.exe -print-to-default file.pdf -silent -exit-on-print
            const args = chosenPrinter
                ? ['-print-to', chosenPrinter, tmpFile, '-silent', '-exit-on-print']
                : ['-print-to-default', tmpFile, '-silent', '-exit-on-print'];

            // (Optional) quick debug:
            // console.log('[agent] sumatra args:', args);

            // 3) Exec and return detailed error if it fails
            await new Promise((resolve, reject) => {
                child_process.execFile(SUMATRA_PATH, args, { windowsHide: true }, (err, stdout, stderr) => {
                    if (err) {
                        const msg = `${err.message}\nstdout: ${stdout || ''}\nstderr: ${stderr || ''}`;
                        return reject(new Error(msg));
                    }
                    resolve();
                });
            });
        } else {
            // non-Windows (mac/Linux): keep your existing pdf-to-printer logic
            try {
                // First, try pdf-to-printer (works if CUPS bridge is OK)
                await print(tmpFile, {
                    printer: chosenPrinter || undefined,
                    paperSize,
                    scale: fit ? 'fit' : undefined,
                    silent: true,
                });
                return finish(true);
            } catch (e) {
                // Fallback: call lpr directly (more control on mac/Linux)
                const args = [];
                if (printer) args.push('-P', printer);
                // Paper size
                if (paperSize) args.push('-o', `media=${paperSize}`);
                // Fit to page (CUPS option)
                if (fit) args.push('-o', 'fit-to-page');
                // Title (job name) where supported
                if (title) args.push('-J', title);

                args.push(tmpFile);

                const { stdout, stderr } = await execFileAsync('lpr', args);
                // If lpr returns without throwing, consider it success
                return finish(true);
            }
        }

    } catch (err) {
        console.error('[agent] /print error:', err && err.stack ? err.stack : err);
        return finish(false, err.message || String(e));
    }
});

app.get('/setup', async (req, res) => {
    const current = readConfig();
    const q = req.query || {};
    // try to detect default printer (non-blocking)
    let detectedDefault = '';
    try {
        const platform = os.platform();
        if (platform === 'win32') {
            const { getPrinters } = printerPkg;
            const list = await getPrinters();
            const def = list.find(p => p.isDefault);
            detectedDefault = def?.name || '';
        } else {
            // mac/linux via CUPS: parse lpstat -d
            try {
                const { execFile } = await import('child_process');
                const { promisify } = await import('util');
                const execFileAsync = promisify(execFile);
                const { stdout } = await execFileAsync('lpstat', ['-d']);
                const m = stdout.match(/default destination:\s*(.+)$/m);
                detectedDefault = m ? m[1].trim() : '';
            } catch { }
        }
    } catch { }

    const html = `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Onisys Print Agent · Configuración</title>
<style>
  body{font-family: system-ui,-apple-system,Segoe UI,Roboto,Arial;margin:2rem;color:#222;}
  .card{max-width:720px;margin:0 auto;padding:1.25rem 1.5rem;border:1px solid #eee;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.06);}
  label{display:block;margin:.75rem 0 .25rem;font-weight:600}
  input{width:100%;padding:.55rem .7rem;border:1px solid #ccc;border-radius:8px}
  button{margin-top:1rem;padding:.6rem 1rem;border:0;border-radius:8px;background:#6c5ce7;color:#fff;font-weight:600;cursor:pointer}
  small{color:#666}
  .muted{color:#666;font-size:.9rem}
</style></head>
<body>
<div class="card">
  <h2>Configurar Agente de Impresión</h2>

  <p class="muted">Este agente usa la <b>impresora predeterminada del sistema</b> de forma automática.
  Puedes (opcionalmente) fijar un nombre de impresora específico abajo.</p>

  <form method="POST" action="/setup">
    <label>Nombre de impresora (opcional)</label>
    <input name="PRINTER_NAME" value="${(q.printer || current.PRINTER_NAME || '').replace(/"/g, '&quot;')}"
           placeholder="(vacío = usar predeterminada)">
    <button type="submit">Guardar</button>
  </form>

  <p class="muted" style="margin-top:.75rem">
    Impresora predeterminada detectada: <b>${detectedDefault || '(no detectada)'}</b>
  </p>
  <p class="muted">Archivo de configuración: ${CONFIG_FILE}</p>
</div>
</body></html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
});
app.post('/setup', express.urlencoded({ extended: true }), (req, res) => {
    const { PRINTER_NAME } = req.body || {};
    const newCfg = { ...readConfig(), PRINTER_NAME: (PRINTER_NAME || '').trim() };
    saveConfig(newCfg);
    config = newCfg; // apply without restart
    res.redirect('/health');
});

app.listen(PORT, () => {
    console.log(`Onisys Print Agent listening on http://localhost:${PORT}`);
});
