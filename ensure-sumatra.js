const fs = require('fs');
const path = require('path');
const os = require('os');

const SNAP_SUMATRA = path.join(__dirname, '..', 'vendor', 'SumatraPDF.exe');
// NOTE: at runtime under pkg, __dirname points to C:\snapshot\... but fs.readFileSync works

function ensureDir(p) {
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

function ensureSumatraOnDisk() {
    const home = os.homedir();
    const baseDir = path.join(home, '.onisys-print-agent', 'bin');
    const outPath = path.join(baseDir, 'SumatraPDF.exe');

    try {
        ensureDir(baseDir);

        // If not already extracted (or zero length), extract from snapshot
        if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
            const buf = fs.readFileSync(SNAP_SUMATRA); // read from snapshot
            fs.writeFileSync(outPath, buf, { mode: 0o755 });
            // optional: verify size > 0
        }

        return outPath;
    } catch (err) {
        console.error('[agent] Failed to ensure Sumatra on disk:', err);
        return null;
    }
}

module.exports = { ensureSumatraOnDisk };

