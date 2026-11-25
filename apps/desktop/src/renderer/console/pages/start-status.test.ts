import { describe, expect, it } from 'vitest';

import { connectionView } from '../../shared/companion-state.js';
import { localStatusView } from './start.js';

type LocalState = NonNullable<Parameters<typeof localStatusView>[0]>;
type CompanionState = NonNullable<Parameters<typeof localStatusView>[1]>;

function local(phase: LocalState['phase']): LocalState {
  return { phase, error: null };
}

function companion(
  phase: CompanionState['phase'],
  source: CompanionState['source'] = 'ready',
): CompanionState {
  return {
    source,
    phase,
    mode: 'local-host',
    baseUrl: '',
    error: null,
  } as unknown as CompanionState;
}

describe('localStatusView', () => {
  it('says nothing before the local Agent reports', () => {
    expect(localStatusView(null, companion('idle'))).toBeNull();
  });

  it('walks one line from starting the service to connecting', () => {
    expect(localStatusView(local('starting'), companion('idle'))).toEqual({
      label: '正在启动本地 Agent…',
      tone: 'warn',
    });
    expect(localStatusView(local('running'), companion('connecting'))).toEqual({
      label: '启动成功，正在连接…',
      tone: 'warn',
    });
    const live = companion('live');
    expect(localStatusView(local('running'), live)?.label).toBe(connectionView(live).label);
  });

  it('says connecting only while a connection attempt runs', () => {
    expect(localStatusView(local('running'), companion('idle'))?.label).toBe('已启动，未连接');
    expect(localStatusView(local('running'), null)?.label).toBe('已启动，未连接');
    const offline = companion('offline');
    expect(localStatusView(local('running'), offline)?.label).toBe(connectionView(offline).label);
    const disabled = companion('idle', 'disabled');
    expect(localStatusView(local('running'), disabled)?.label).toBe(connectionView(disabled).label);
  });

  it('ignores a previous remote connection during local startup', () => {
    const remote = { ...companion('live'), mode: 'remote' as const };
    expect(localStatusView(local('running'), remote)).toEqual({
      label: '已启动，未连接',
      tone: 'muted',
    });
  });

  it('reports the other service phases on the same line', () => {
    expect(localStatusView(local('stopped'), null)).toEqual({ label: '未启动', tone: 'muted' });
    expect(localStatusView(local('stopping'), null)?.label).toBe('正在停止本地 Agent…');
    expect(localStatusView(local('failed'), companion('idle'))).toEqual({
      label: '启动失败',
      tone: 'danger',
    });
  });
});
