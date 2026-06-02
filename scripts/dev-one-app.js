#!/usr/bin/env node

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const processes = [];

function startProcess(label, command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd || rootDir,
    env: { ...process.env, ...(options.env || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });

  processes.push({ label, child });

  child.stdout.on('data', (chunk) => {
    process.stdout.write(prefixLines(label, chunk));
  });

  child.stderr.on('data', (chunk) => {
    process.stderr.write(prefixLines(label, chunk));
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    const reason = signal || `code ${code}`;
    console.error(`[${label}] exited with ${reason}`);
    shutdown(code || 1);
  });
}

function prefixLines(label, chunk) {
  return chunk
    .toString()
    .split(/\r?\n/)
    .map((line, index, lines) => {
      if (!line && index === lines.length - 1) return '';
      return `[${label}] ${line}`;
    })
    .join('\n');
}

let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of processes) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 500);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const microdramaServerDir = path.join(rootDir, 'micro-drama-generator', 'server');
if (!fs.existsSync(path.join(microdramaServerDir, 'api.py'))) {
  console.error('MicroDrama server not found at micro-drama-generator/server/api.py');
  process.exit(1);
}

startProcess('next', 'npm', ['run', 'dev'], { cwd: rootDir });
startProcess('microdrama', 'uvicorn', ['api:app', '--host', '127.0.0.1', '--port', '8000'], {
  cwd: microdramaServerDir,
});

if (process.env.I2V_SERVER_CMD) {
  startProcess('i2v', process.env.SHELL || '/bin/sh', ['-lc', process.env.I2V_SERVER_CMD], {
    cwd: rootDir,
  });
} else {
  console.log('[i2v] not started. Set I2V_SERVER_CMD to include it in dev:one-app.');
}
