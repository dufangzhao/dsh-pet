// QA 新版首用气泡验收（Windows 便携版）。
// 用法: node .cache/qa-first-use-acceptance-20261126.mjs <Pet.exe 绝对路径>
// 每段用例各自 mkdtemp 空白资料；只操作本脚本启动的实例；不改产品代码。
// 新版气泡的 testid 尚未在源码中出现，因此按语义定位（role/文本），
// 找不到的步骤记为 unavailable 而不是 pass —— 不假装通过。
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';

const run = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const exeArg = process.argv[2];
if (!exeArg) {
  console.error('usage: node qa-first-use-acceptance-20261126.mjs <Pet.exe>');
  process.exit(2);
}
const executable = await realpath(exeArg);
const evidence = path.join(
  root,
  '.trellis/tasks/11-25-agent-first-use-bubble/evidence/qa-acceptance-20261126',
);
await mkdir(evidence, { recursive: true });
// 临时资料放在 .cache，不进证据目录（证据只留结论与截图）
const profileRoot = path.join(root, '.cache/qa-acceptance-profiles-20261126');
await mkdir(profileRoot, { recursive: true });

const agentDir = path.join(root, '.cache/qa-remote-agent-20261126');
const remoteUrl = 'http://127.0.0.1:4151';
const remoteToken = (await readFile(path.join(agentDir, 'token'), 'utf8')).trim();

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(systemroot|windir|temp|tmp|path|userprofile|appdata|localappdata|homedrive|homepath|lang|lc_all)$/i.test(
      name,
    ),
  ),
);

const report = {
  startedAt: new Date().toISOString(),
  executable,
  remoteUrl,
  tokenBytes: Buffer.byteLength(remoteToken),
  cases: [],
  notes: [],
};
const record = (scope, name, status, detail) => {
  const entry = { scope, name, status, detail };
  report.cases.push(entry);
  console.log(`${status.toUpperCase().padEnd(11)} ${scope}/${name} :: ${JSON.stringify(detail ?? null)}`);
};

async function remoteSnapshot() {
  const response = await fetch(`${remoteUrl}/api/snapshot`, {
    headers: { Authorization: `Bearer ${remoteToken}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`snapshot HTTP ${response.status}`);
  return (await response.json()).value;
}

async function storedChoice(profile) {
  const dir = path.join(profile, 'host-settings');
  for (const file of await readdir(dir).catch(() => [])) {
    if (!file.endsWith('.config.json')) continue;
    const parsed = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
    if (parsed.pluginId === 'host.deployment-choice') return parsed;
  }
  return null;
}

async function ownedAgentDirExists(profile) {
  try {
    await readdir(path.join(profile, 'companion-agent'));
    return true;
  } catch {
    return false;
  }
}

async function launch(profile) {
  const app = await _electron.launch({
    executablePath: executable,
    args: [`--user-data-dir=${profile}`],
    chromiumSandbox: true,
    env,
    timeout: 60000,
  });
  const pet = await (async () => {
    for (let i = 0; i < 80; i += 1) {
      const found = app.windows().find((w) => w.url().endsWith('/pet/index.html'));
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('pet window did not appear');
  })();
  pet.setDefaultTimeout(15000);
  return { app, pet };
}

const settingsVisible = (app) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some(
      (w) => w.isVisible() && w.webContents.getURL().endsWith('/console/index.html'),
    ),
  );

const agentState = (page) =>
  page.evaluate(async () => {
    const raw = await window.petCompanion.getState();
    if (!raw.ok) return { ok: false, code: raw.error?.code };
    const v = raw.value;
    return {
      ok: true,
      source: v.source,
      mode: v.mode,
      phase: v.phase,
      localPhase: v.localAgent?.phase ?? null,
      localError: v.localAgent?.error?.code ?? null,
      baseUrl: v.baseUrl,
      connectionId: v.connectionId ?? null,
      agentId: v.snapshot?.agent?.id ?? null,
      epoch: v.snapshot?.epoch ?? null,
      errorCode: v.error?.code ?? null,
    };
  });

const bubbleText = (pet) =>
  pet.evaluate(() => {
    const el = document.querySelector('[data-testid="pet-bubble"]');
    return el?.textContent?.trim() ?? null;
  });

const bubbleButtons = (pet) =>
  pet.evaluate(() =>
    Array.from(document.querySelectorAll('.pet-bubble__choice')).map((b) => ({
      label: b.textContent?.trim() ?? '',
      disabled: b.getAttribute('aria-disabled') === 'true',
      busy: b.getAttribute('aria-busy') === 'true',
    })),
  );

/** 轮询直到 predicate 成立或超时；返回 {hit, waitedMs, last} */
async function waitFor(fn, predicate, timeoutMs = 30000, stepMs = 250) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await fn().catch(() => undefined);
    if (predicate(last)) return { hit: true, waitedMs: Date.now() - start, last };
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return { hit: false, waitedMs: Date.now() - start, last };
}

const has = (text, ...needles) =>
  typeof text === 'string' && needles.some((needle) => text.includes(needle));

// ── 用例 1：本地路径 ───────────────────────────────────────────────
async function caseLocal() {
  const profile = await realpath(await mkdtemp(path.join(profileRoot, "local-"))); 
  let app;
  let pet;
  try {
    ({ app, pet } = await launch(profile));
    const firstText = await waitFor(() => bubbleText(pet), (t) => has(t, '自动部署本地 Agent')).then(
      (r) => r.last,
    );
    record('local', 'blank-profile-asks-first', has(firstText, '自动部署本地 Agent', '连接远端 Agent') ? 'pass' : 'fail', {
      bubbleText: firstText,
    });
    record(
      'local',
      'nothing-starts-before-choice',
      (await storedChoice(profile))?.data?.mode === 'unset' &&
        (await agentState(pet)).localPhase === 'stopped' &&
        !(await ownedAgentDirExists(profile))
        ? 'pass'
        : 'fail',
      { choice: (await storedChoice(profile))?.data ?? null, state: await agentState(pet) },
    );

    const clickedAt = Date.now();
    await pet.getByRole('button', { name: '自动部署本地 Agent', exact: true }).click();

    // 进度必须出现在气泡里
    const progress = await waitFor(
      () => bubbleText(pet),
      (t) => has(t, '正在启动', '正在连接', '启动中', '连接中', '准备'),
      15000,
    );
    record('local', 'bubble-shows-progress', progress.hit ? 'pass' : 'fail', {
      waitedMs: progress.waitedMs,
      text: progress.last,
    });
    await pet.screenshot({ path: path.join(evidence, 'local-progress.png') });

    // 已连接
    const connected = await waitFor(
      async () => ({ text: await bubbleText(pet), state: await agentState(pet) }),
      (v) => has(v?.text, '已连接'),
      45000,
    );
    record('local', 'bubble-reaches-connected', connected.hit ? 'pass' : 'fail', {
      waitedMs: connected.waitedMs,
      text: connected.last?.text ?? null,
      state: connected.last?.state ?? null,
      msFromClick: Date.now() - clickedAt,
    });
    await pet.screenshot({ path: path.join(evidence, 'local-connected.png') });

    const live = await waitFor(
      () => agentState(pet),
      (s) => s?.phase === 'live' && s?.localPhase === 'running',
      20000,
    );
    record('local', 'connection-actually-live', live.hit ? 'pass' : 'fail', {
      waitedMs: live.waitedMs,
      state: live.last,
    });

    // 「继续」必须只在成功之后出现
    const buttons = await bubbleButtons(pet);
    const continueButton = buttons.find((b) => b.label === '继续');
    record('local', 'bubble-offers-continue', continueButton ? 'pass' : 'fail', { buttons });
    record(
      'local',
      'settings-hidden-throughout',
      (await settingsVisible(app)) === false ? 'pass' : 'fail',
      { visible: await settingsVisible(app) },
    );

    if (!continueButton) {
      record('local', 'continue-opens-qq-form-in-bubble', 'unavailable', {
        reason: 'no 继续 button in bubble',
      });
    } else {
      await pet.getByRole('button', { name: '继续', exact: true }).click();
      const qq = await waitFor(
        () => bubbleText(pet),
        (t) => has(t, 'QQ', '接入'),
        15000,
      );
      record('local', 'continue-opens-qq-form-in-bubble', qq.hit ? 'pass' : 'fail', {
        waitedMs: qq.waitedMs,
        text: qq.last,
      });
      await pet.screenshot({ path: path.join(evidence, 'local-qq-form.png') });
      record(
        'local',
        'settings-still-hidden-after-continue',
        (await settingsVisible(app)) === false ? 'pass' : 'fail',
        { visible: await settingsVisible(app) },
      );
    }

    // 重复点击至多提交一次：再点一次本地选项（若仍在）
    const again = await pet
      .getByRole('button', { name: '自动部署本地 Agent', exact: true })
      .count();
    record('local', 'repeat-click-at-most-once', again === 0 ? 'pass' : 'unavailable', {
      stillPresent: again,
    });

    // 设置页核对同一份状态
    const settingsOpened = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith('/console/index.html'),
      );
      if (!win) return false;
      win.show();
      return true;
    });
    if (!settingsOpened) {
      record('local', 'settings-reflects-same-state', 'unavailable', {
        reason: 'no console window',
      });
    } else {
      const settings = app.windows().find((w) => w.url().endsWith('/console/index.html'));
      settings.setDefaultTimeout(15000);
      await settings.getByTestId('start-status').waitFor({ state: 'visible' });
      const statusText = await settings.getByTestId('start-status').textContent();
      const fromSettings = await agentState(settings);
      record(
        'local',
        'settings-reflects-same-state',
        has(statusText, '已连接') && fromSettings.phase === 'live' ? 'pass' : 'fail',
        { statusText, fromSettings },
      );
      await settings.screenshot({ path: path.join(evidence, 'local-settings-cross-check.png') });
    }

    report.localProfile = profile;
    report.localState = await agentState(pet);

    // 退出：本地 Agent 必须停机
    const exited = new Promise((resolve) => app.process().once('exit', (code) => resolve(code)));
    await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => {});
    const exitCode = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 30000))]);
    app = undefined;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const { stdout: leftover } = await run('powershell', [
      '-NoProfile',
      '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='Pet.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { $_.ProcessId }`,
    ]).catch(() => ({ stdout: '' }));
    record(
      'local',
      'quit-stops-owned-agent',
      exitCode === 0 && leftover.trim() === '' ? 'pass' : 'fail',
      { exitCode, leftover: leftover.trim() },
    );
  } catch (error) {
    record('local', 'case-error', 'fail', { message: String(error?.message ?? error) });
    if (pet && !pet.isClosed()) {
      await pet.screenshot({ path: path.join(evidence, 'local-failure.png') }).catch(() => {});
    }
  } finally {
    if (app) await app.close().catch(() => {});
  }
}

// ── 用例 2：远端路径（先错误认证，再正确重试）────────────────────────
async function caseRemote() {
  const profile = await realpath(await mkdtemp(path.join(profileRoot, "remote-")));
  let app;
  let pet;
  try {
    ({ app, pet } = await launch(profile));
    await waitFor(() => bubbleText(pet), (t) => has(t, '连接远端 Agent'), 20000);
    await pet.getByRole('button', { name: '连接远端 Agent', exact: true }).click();

    // 气泡内应出现地址/令牌输入（按输入框判定，不按文案里的「连接」二字）
    const form = await waitFor(
      () =>
        pet.evaluate(() => ({
          text: document.querySelector('[data-testid="pet-bubble"]')?.textContent?.trim() ?? null,
          inputs: document.querySelectorAll(
            '[data-testid="pet-bubble"] input, [data-testid="pet-bubble"] textarea',
          ).length,
        })),
      (v) => (v?.inputs ?? 0) >= 2,
      15000,
    );
    record('remote', 'bubble-offers-address-and-token', form.hit ? 'pass' : 'fail', {
      waitedMs: form.waitedMs,
      inputs: form.last?.inputs ?? 0,
      text: form.last?.text ?? null,
    });
    await pet.screenshot({ path: path.join(evidence, 'remote-form.png') });
    record(
      'remote',
      'settings-hidden-during-form',
      (await settingsVisible(app)) === false ? 'pass' : 'fail',
      { visible: await settingsVisible(app) },
    );

    const inputs = await pet.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid="pet-bubble"] input, [data-testid="pet-bubble"] textarea')).map(
        (el) => ({
          type: el.getAttribute('type'),
          placeholder: el.getAttribute('placeholder'),
          testid: el.getAttribute('data-testid'),
          name: el.getAttribute('name'),
        }),
      ),
    );
    report.remoteInputs = inputs;
    if (inputs.length < 2) {
      record('remote', 'bubble-inputs-present', 'fail', { inputs });
      record('remote', 'wrong-token-shows-error', 'unavailable', { reason: 'no inputs' });
      record('remote', 'correct-token-reaches-connected', 'unavailable', { reason: 'no inputs' });
      return;
    }
    record('remote', 'bubble-inputs-present', 'pass', { inputs });

    const fill = async (value, index) => {
      const handle = pet.locator('[data-testid="pet-bubble"] input, [data-testid="pet-bubble"] textarea').nth(index);
      await handle.fill(value);
    };
    // 假定第一个是地址、第二个是令牌；顺序不确定时按 placeholder 猜
    const addrIndex = inputs.findIndex((i) => /地址|address|url|端点/i.test(`${i.placeholder ?? ''}${i.name ?? ''}${i.testid ?? ''}`));
    const tokenIndex = inputs.findIndex((i, n) => n !== addrIndex && /令牌|token|密钥|key/i.test(`${i.placeholder ?? ''}${i.name ?? ''}${i.testid ?? ''}`));
    const addrAt = addrIndex >= 0 ? addrIndex : 0;
    const tokenAt = tokenIndex >= 0 ? tokenIndex : 1;
    report.inputMapping = { addrAt, tokenAt };

    const submit = pet.locator('[data-testid="pet-bubble"] button').filter({ hasText: /连接|确认|提交/ });
    const submitCount = await submit.count();
    record('remote', 'bubble-submit-present', submitCount > 0 ? 'pass' : 'fail', { submitCount });

    await fill(remoteUrl, addrAt);
    await fill('wrong-token-wrong-token-wrong-token', tokenAt);
    await submit.first().click();

    const authError = await waitFor(
      () => bubbleText(pet),
      (t) => has(t, '拒绝', '令牌', '失败', '错误', '核对'),
      30000,
    );
    record('remote', 'wrong-token-shows-error', authError.hit ? 'pass' : 'fail', {
      waitedMs: authError.waitedMs,
      text: authError.last,
    });
    const stateAfterWrong = await agentState(pet);
    record(
      'remote',
      'wrong-token-does-not-advance',
      stateAfterWrong.phase !== 'live' && stateAfterWrong.mode !== 'remote'
        ? 'pass'
        : 'fail',
      { state: stateAfterWrong },
    );
    await pet.screenshot({ path: path.join(evidence, 'remote-auth-error.png') });

    // 本步内可修正重试：输入框仍在
    const inputsAfterError = await pet.evaluate(
      () =>
        document.querySelectorAll(
          '[data-testid="pet-bubble"] input, [data-testid="pet-bubble"] textarea',
        ).length,
    );
    record('remote', 'error-keeps-form-editable', inputsAfterError >= 2 ? 'pass' : 'fail', {
      inputsAfterError,
    });

    await fill(remoteToken, tokenAt);
    const submit2 = pet.locator('[data-testid="pet-bubble"] button').filter({ hasText: /连接|确认|提交|重试/ });
    await submit2.first().click();

    const connected = await waitFor(
      async () => ({ text: await bubbleText(pet), state: await agentState(pet) }),
      (v) => has(v?.text, '已连接') && v?.state?.phase === 'live',
      45000,
    );
    record('remote', 'correct-token-reaches-connected', connected.hit ? 'pass' : 'fail', {
      waitedMs: connected.waitedMs,
      text: connected.last?.text ?? null,
      state: connected.last?.state ?? null,
    });
    await pet.screenshot({ path: path.join(evidence, 'remote-connected.png') });

    // 必须连到本次测试 Agent 的身份
    const expected = await remoteSnapshot();
    const state = connected.last?.state;
    record(
      'remote',
      'connected-to-test-agent-identity',
      state?.agentId === expected.agent.id ? 'pass' : 'fail',
      { expected: expected.agent.id, actual: state?.agentId ?? null },
    );

    const buttons = await bubbleButtons(pet);
    record('remote', 'bubble-offers-continue-after-success', buttons.some((b) => b.label === '继续') ? 'pass' : 'fail', {
      buttons,
    });
    record(
      'remote',
      'settings-hidden-throughout',
      (await settingsVisible(app)) === false ? 'pass' : 'fail',
      { visible: await settingsVisible(app) },
    );

    // 令牌提交后清除
    const tokenStillThere = await pet.evaluate(() => {
      const el = document.querySelector('[data-testid="pet-bubble"] input[type="password"]');
      return el?.value ?? null;
    });
    record('remote', 'token-cleared-after-submit', !tokenStillThere ? 'pass' : 'fail', {
      tokenStillThere,
    });

    report.remoteProfile = profile;
    report.remoteState = await agentState(pet);

    // 退出后远端仍服务
    const exited = new Promise((resolve) => app.process().once('exit', (code) => resolve(code)));
    await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => {});
    const exitCode = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 30000))]);
    app = undefined;
    const after = await remoteSnapshot().catch((error) => ({ error: String(error?.message ?? error) }));
    record(
      'remote',
      'remote-agent-still-serves-after-quit',
      after?.agent?.id === expected.agent.id ? 'pass' : 'fail',
      { exitCode, agentId: after?.agent?.id ?? null, error: after?.error ?? null },
    );
  } catch (error) {
    record('remote', 'case-error', 'fail', { message: String(error?.message ?? error) });
    if (pet && !pet.isClosed()) {
      await pet.screenshot({ path: path.join(evidence, 'remote-failure.png') }).catch(() => {});
    }
  } finally {
    if (app) await app.close().catch(() => {});
  }
}

// ── 用例 3：重开已完成资料 ────────────────────────────────────────
async function caseReopen(profile, expectedMode) {
  if (!profile) {
    record('reopen', 'keeps-saved-choice', 'unavailable', { reason: 'no completed profile' });
    return;
  }
  let app;
  try {
    const saved = await storedChoice(profile);
    ({ app } = await launch(profile));
    const pet = app.windows().find((w) => w.url().endsWith('/pet/index.html'));
    pet.setDefaultTimeout(15000);
    // 给启动流程一点时间稳定，再读气泡与状态
    await new Promise((resolve) => setTimeout(resolve, 6000));
    const text = await bubbleText(pet);
    const state = await agentState(pet);
    const askedAgain = has(text, '自动部署本地 Agent');
    // state.mode 是连接模式（local-host/remote），部署选择要看保存的记录
    record(
      'reopen',
      'keeps-saved-choice',
      !askedAgain && saved?.data?.mode === expectedMode ? 'pass' : 'fail',
      { bubbleText: text, savedChoice: saved?.data ?? null, expectedMode, state },
    );
    await pet.screenshot({ path: path.join(evidence, 'reopen-completed.png') });
  } catch (error) {
    record('reopen', 'case-error', 'fail', { message: String(error?.message ?? error) });
  } finally {
    if (app) await app.close().catch(() => {});
  }
}

try {
  const snapshotBefore = await remoteSnapshot().catch(() => null);
  report.remoteAgentBefore = snapshotBefore
    ? { agentId: snapshotBefore.agent.id, epoch: snapshotBefore.epoch }
    : null;
  if (!snapshotBefore) {
    record('setup', 'isolated-test-agent-reachable', 'fail', { remoteUrl });
  } else {
    record('setup', 'isolated-test-agent-reachable', 'pass', report.remoteAgentBefore);
  }

  await caseLocal();
  await caseRemote();
  await caseReopen(report.remoteProfile ?? report.localProfile, report.remoteProfile ? 'remote' : 'local');
} finally {
  report.finishedAt = new Date().toISOString();
  const counts = report.cases.reduce((acc, entry) => {
    acc[entry.status] = (acc[entry.status] ?? 0) + 1;
    return acc;
  }, {});
  report.counts = counts;
  await writeFile(path.join(evidence, 'acceptance.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log('counts', JSON.stringify(counts));
  if (counts.fail) process.exitCode = 1;
}
