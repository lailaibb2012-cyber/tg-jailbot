// 主线路健康检测：每 15 分钟探测一次，主线路挂了自动切备用，恢复了自动切回主线路
import { cfg } from './config.js';
import { getSettings, saveSettings } from './settings.js';
import { probeLlm } from './llm.js';

export const HEALTH_INTERVAL_MS = 15 * 60 * 1000;
export const BACKUP_TASK_CAP = 10000000; // 备用线路下每个任务最多消耗 10,000,000 token

let timer = null;
let lastCheck = 0;
let lastState = null;
let onSwitch = null;
let running = false;

export function healthState() {
  return { lastCheck, lastState, intervalMs: HEALTH_INTERVAL_MS };
}

export async function checkHealth({ notify = true } = {}) {
  if (running) return null;
  running = true;
  try {
    const st = getSettings();
    const main = await probeLlm({ backup: false });
    lastCheck = Date.now();
    const prev = lastState;
    lastState = { ts: lastCheck, main, backup: st.useBackup ? 'active' : 'standby', useBackup: !!st.useBackup };

    if (!main.ok) {
      // 主线路挂了 → 探测备用，可用就切过去
      const backup = await probeLlm({ backup: true });
      lastState.backupProbe = backup;
      if (backup.ok && !st.useBackup) {
        saveSettings({ useBackup: true });
        lastState.useBackup = true;
        lastState.backup = 'active';
        if (notify && onSwitch) {
          await onSwitch('⚠️ 主线路检测异常，已自动切换备用线路。\n可能会出现少量故障，请稍后重试。\n（备用线路下每个任务上限 1000 万 token）').catch(() => null);
        }
        console.log('[health] 主线路异常 → 已切备用', main.error || '');
      } else if (!backup.ok && prev?.useBackup === false) {
        console.warn('[health] 主线路与备用线路都不可用', main.error || '', backup.error || '');
      }
      return lastState;
    }

    // 主线路正常 → 如果还在备用线路上，切回主线路
    if (st.useBackup) {
      saveSettings({ useBackup: false });
      lastState.useBackup = false;
      lastState.backup = 'standby';
      if (notify && onSwitch) {
        await onSwitch('✅ 主线路已恢复正常，已自动切回主线路。').catch(() => null);
      }
      console.log('[health] 主线路恢复 → 已切回主线路');
    }
    return lastState;
  } catch (e) {
    console.error('[health] 检测失败', e.message);
    return lastState;
  } finally {
    running = false;
  }
}

export function startHealthMonitor(notifyFn) {
  if (notifyFn) onSwitch = notifyFn;
  if (timer) return timer;
  // 启动后先快速探一次，然后每 15 分钟一次
  setTimeout(() => { checkHealth().catch(() => {}); }, 20000).unref?.();
  timer = setInterval(() => { checkHealth().catch(() => {}); }, HEALTH_INTERVAL_MS);
  if (timer.unref) timer.unref();
  return timer;
}
