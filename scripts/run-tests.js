// 跑完 tests/ 底下全部測試,列出失敗的。用法 (web-app/):npm test,或 npm test -- lyrics 只跑檔名含 lyrics 的。
// 測試檔本身都是「直接用直譯器跑、失敗就非零退出」,這裡只是依序叫它們,不是測試框架。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web-app');
const venv = path.join(ROOT, 'venv', 'Scripts', 'python.exe');
const python = fs.existsSync(venv) ? venv : 'python';
const only = process.argv[2] || '';
const files = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => /^test_.*\.(js|py)$/.test(f) && f.includes(only));

function run(file) {
  const full = path.join(ROOT, 'tests', file);
  const cmd = file.endsWith('.py') ? python
    : /require\('electron'\)/.test(fs.readFileSync(full, 'utf8')) ? require(path.join(WEB, 'node_modules', 'electron')) : process.execPath;
  // 測試在 repo 根層,express/sqlite3 裝在 web-app 底下
  const env = { ...process.env, NODE_PATH: path.join(WEB, 'node_modules'), PYTHONIOENCODING: 'utf-8' };
  return new Promise((resolve) => {
    const p = spawn(cmd, [full], { cwd: ROOT, env, windowsHide: true, timeout: 120000 });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => resolve({ file, ok: false, out: e.message }));
    p.on('close', (code) => resolve({ file, ok: code === 0, out }));
  });
}

(async () => {
  const failed = [];
  const queue = [...files];
  // 同時四支:多半在等子程序與計時器,一支一支跑要好幾分鐘
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let f; (f = queue.shift());) {
      let r = await run(f);
      // Windows 上的 node 在 process.exit 時偶爾自己崩潰 (libuv),跟測試內容無關:只認這個訊息,重跑一次
      if (!r.ok && r.out.includes('UV_HANDLE_CLOSING')) r = await run(f);
      console.log(`${r.ok ? '通過' : '失敗'}  ${f}`);
      if (!r.ok) failed.push(r);
    }
  }));
  for (const r of failed) console.log(`\n── ${r.file}\n${r.out.trim().split('\n').slice(-25).join('\n')}`);
  console.log(`\n${files.length - failed.length}/${files.length} 通過`);
  process.exit(failed.length || !files.length ? 1 : 0);
})();
