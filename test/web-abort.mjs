// A browser that cuts an upload off midway (closed tab, lost network) must not take the studio down (#160).
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = mkdtempSync(join(tmpdir(), 'reels-web-abort-'));
mkdirSync(join(root, 'projects', 'main'), {recursive: true});
const PORT = 18000 + Math.floor(Math.random() * 1000);
const KEY = 'test-key-0123456789';
const srv = spawn(process.execPath, ['web/server.mjs'], {cwd: ROOT, env: {...process.env, REELS_BOT_ROOT: root, PORT, WEB_KEY: KEY, DEVICE_NAME: '', RELAY_NODE: '', TG_RELAY: ''}, stdio: ['ignore', 'pipe', 'pipe']});
let out = '';
srv.stdout.on('data', (d) => (out += d));
srv.stderr.on('data', (d) => (out += d));
let exited = null;
srv.on('exit', (code) => (exited = code));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (path, headers = {}) => new Promise((ok, fail) => request({host: '127.0.0.1', port: PORT, path, headers}, (res) => { res.resume(); ok(res); }).on('error', fail).end());

try {
  for (let i = 0; i < 100 && !out.includes('reels web on') && exited === null; i++) await wait(100);
  assert.ok(out.includes('reels web on'), `studio did not start:\n${out}`);
  const cookie = String((await get(`/?k=${KEY}`)).headers['set-cookie']).split(';')[0];
  assert.equal((await get('/api/me', {cookie})).statusCode, 200);

  for (const path of ['/api/voice', '/api/upload?name=a.mp4']) {
    const req = request({host: '127.0.0.1', port: PORT, path, method: 'POST', headers: {cookie, 'content-length': 100000}});
    req.on('error', () => {});
    req.write(Buffer.alloc(1000));
    await wait(200);
    req.destroy();
    await wait(300);
    assert.equal(exited, null, `studio died after an aborted ${path}:\n${out}`);
  }
  assert.equal((await get('/api/me', {cookie})).statusCode, 200);
  assert.ok(!out.includes('Error: aborted'), `an aborted request was logged as an error:\n${out}`);
  console.log('web-abort: ok');
} finally {
  srv.kill();
  rmSync(root, {recursive: true, force: true});
}
