import type { client } from '../core/client';

export function deviceSyncStatus(state: typeof client.state) {
  if (!state.online) return { label: '离线', icon: 'offline', state: 'offline' } as const;
  if (state.serviceStatus === 'unavailable') return { label: '服务暂不可用', icon: 'alert', state: 'unavailable' } as const;
  if (state.serviceStatus === 'checking') return { label: '正在连接', icon: 'sync', state: 'working' } as const;
  if (state.syncing) return { label: '同步中', icon: 'sync', state: 'working' } as const;
  if (state.conflicts.length) return { label: '同步冲突', icon: 'alert', state: 'conflict' } as const;
  if (state.pending) return { label: '待同步', icon: 'clock', state: 'pending' } as const;
  if (state.syncError) return { label: '同步待重试', icon: 'clock', state: 'pending' } as const;
  if (!state.synced) return { label: '待同步', icon: 'clock', state: 'pending' } as const;
  return { label: '已同步', icon: 'check', state: 'ready' } as const;
}
