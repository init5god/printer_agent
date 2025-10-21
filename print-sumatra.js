const { spawn } = require('child_process');
const path = require('path');
const { ensureSumatraOnDisk } = require('./ensure-sumatra');

// printer can be a string or an object (from some Windows APIs); normalize to string:
function normalizePrinterName(printer) {
    if (!printer) return '';
    if (typeof printer === 'string') return printer;
    if (typeof printer === 'object' && printer.name) return String(printer.name);
    return String(printer); // last resort
}

async function printPdfWithSumatra({ printer, pdfPath }) {
    const exe = ensureSumatraOnDisk();

    if (!exe || !fsExists(exe)) {
        console.error('[agent] SumatraPDF not available on disk at:', exe);
        throw new Error('SumatraPDF not available');
    }

    const printerName = normalizePrinterName(printer);
    if (!printerName) throw new Error('Printer name is missing or invalid');

    // Sumatra CLI expects: SumatraPDF.exe -print-to "<PRINTER>" -silent -exit-on-print "<PDF>"
    const args = [
        '-print-to', printerName,
        '-silent',
        '-exit-on-print',
        pdfPath
    ];

    console.log('[agent] Spawning Sumatra:', exe, args);

    return new Promise((resolve, reject) => {
        const child = spawn(exe, args, { windowsHide: true, stdio: 'inherit' });

        child.on('error', (err) => {
            console.error('[agent] Sumatra spawn error:', err);
            reject(err);
        });

        child.on('exit', (code) => {
            if (code === 0) {
                console.log('[agent] Print completed.');
                resolve();
            } else {
                reject(new Error(`Sumatra exited with code ${code}`));
            }
        });
    });
}

function fsExists(p) {
    try { return require('fs').existsSync(p); } catch { return false; }
}

module.exports = { printPdfWithSumatra };

