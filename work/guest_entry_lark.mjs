import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { cli, sendPrivate } from '../agent/notify_storefront_owner.mjs';
import messages from './guest_entry_notice.js';

const identity = new URL('../agent/state/lark_user_identity.json', import.meta.url);
async function readOwner() {
  return JSON.parse(await readFile(identity, 'utf8'));
}

// Only the future trusted owner worker may supply events, never the demo or an HTTP payload.
// No autostart. Replaying a failed notice is manual, reuses the same key and never operates a lock.
export function createOwnerNotifier({ enabled = false, invoke = cli, owner = readOwner } = {}) {
  const records = new Map();
  async function deliver(event, { retry = false } = {}) {
    const text = messages.guestNotice(event);
    if (enabled !== true) return { status: 'preview', text };
    if (event.source !== 'owner-worker' || event.kind === 'simulated')
      throw new Error('演练或未知来源的结果禁止发送');
    const key = 'guest-' + createHash('sha256').update(text + ':' + event.time).digest('hex').slice(0,40);
    const previous = records.get(key);
    if (previous === 'sent' || previous === 'sending') return { status: previous };
    if (previous === 'failed' && !retry) throw new Error('上次发送未确认，请核对私聊后手动重试');
    records.set(key, 'sending');
    try {
      await sendPrivate(text, key, await owner(), invoke);
      records.set(key, 'sent');
      return { status: 'sent' };
    } catch {
      records.set(key, 'failed');
      throw new Error('店主飞书私聊未确认送达，请核对身份、权限及私聊记录。未自动重试。');
    }
  }
  return { deliver };
}
