/*
 * Starts a website and the GrimML receiver as two separate processes, for hosts that run one command
 * (a Pterodactyl Node egg). They share nothing: own port, own files, own crash. If one stops it is restarted.
 *
 *   SITE_SCRIPT     The website's entry file. Default ../server.js (this folder sits inside the site's folder).
 *   SERVER_PORT     The website's port (Pterodactyl sets it to the primary allocation).
 *   RECEIVER_PORT   The receiver's port (a second allocation). Default 19993.
 */
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const apps = [
  { name: 'site', script: path.resolve(__dirname, process.env.SITE_SCRIPT || '../server.js') },
  { name: 'grimml', script: path.join(__dirname, 'receiver.js') },
];
let stopping = false;

function run(app) {
  const child = spawn(process.execPath, [app.script], { cwd: path.dirname(app.script), stdio: 'inherit', env: process.env });
  app.child = child;
  child.on('exit', (code) => {
    if (stopping) return;
    console.log(`[run-both] ${app.name} stopped (${code}), restarting in 3 s`);
    setTimeout(() => run(app), 3000);
  });
}

apps.forEach(run);
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopping = true;
    apps.forEach((a) => a.child && a.child.kill('SIGTERM'));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
