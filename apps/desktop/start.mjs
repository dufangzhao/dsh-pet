import electron from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const env = {};
for (const key of [
  'SystemRoot',
  'WINDIR',
  'TEMP',
  'TMP',
  'PATH',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
]) {
  if (process.env[key]) env[key] = process.env[key];
}

function diagnoseWindowsBreakpoint() {
  const binary = String(electron);
  const probe = spawnSync('icacls', [binary], { encoding: 'utf8', env, windowsHide: true });
  if (probe.status !== 0 || !/Low Mandatory Level|S-1-16-4096|低强制级别/i.test(probe.stdout ?? ''))
    return;
  let distDir = path.dirname(binary);
  try {
    distDir = path.dirname(realpathSync(binary));
  } catch {
    // Fall back to the symlink path if realpath is unavailable.
  }
  const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  console.error(
    [
      '[pet] Electron 启动中止 (0x80000003 / 2147483651)：检测到 electron.exe 带有 Windows Low Mandatory Level（低完整性）标签，内核会拒绝 USER32.dll / NtGdiInit 初始化。',
      '[pet] 请在独立 PowerShell 中执行以下修复命令（先递归恢复现有文件，再恢复目录继承）：',
      `  icacls "${distDir}" /setintegritylevel M /T /C /Q`,
      `  icacls "${distDir}" /setintegritylevel "(OI)(CI)M"`,
      `[pet] 若整个工作区或其上级目录均继承了 Low Mandatory Level，请将路径替换为 "${workspaceRoot}"（或上级工作区根目录）执行同样两条命令。`,
    ].join('\n'),
  );
}

const child = spawn(
  electron,
  [fileURLToPath(new URL('.', import.meta.url)), ...process.argv.slice(2)],
  {
    env,
    stdio: 'inherit',
  },
);
child.once('error', () => {
  console.error('Could not start desktop prototype');
  process.exitCode = 1;
});
child.once('exit', (code) => {
  if (process.platform === 'win32' && code !== null && code >>> 0 === 0x80000003) {
    diagnoseWindowsBreakpoint();
  }
  process.exitCode = code ?? 1;
});
process.once('SIGINT', () => child.kill());
process.once('SIGTERM', () => child.kill());
