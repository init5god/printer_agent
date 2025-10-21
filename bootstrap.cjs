#!/usr/bin/env node
// CommonJS bootstrap so pkg can bundle our ESM agent.js

const path = require('path');
const { pathToFileURL } = require('url');

// 👇 Hint to pkg to include agent.js in the snapshot (compile-time hint).
try { require('./agent.js'); } catch (_) { /* ignored at runtime */ }

(async () => {
    // Resolve a file:// URL relative to this bootstrap location
    const url = pathToFileURL(path.join(__dirname, 'agent.js')).href;
    await import(url);
})();
