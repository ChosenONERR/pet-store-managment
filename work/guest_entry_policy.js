'use strict';

// Single-owner, synchronous rule evaluator. The host supplies trusted subject keys,
// owner actions and time. No network, BLE, device command or client-issued grant.
function createGuestPolicy({ storage, onEvent = () => {}, separateApproval = false, visits = [] } = {}) {
  const key = 'petstar:guest-rehearsal:v1';
  const windowMs = 5 * 60 * 1000;
  const maxEntries = 6;
  const blank = () => ({ enabled: true, members: {}, recent: [], revision: 0 });
  const validId = id => typeof id === 'string' && /^g[0-9]{1,8}$/.test(id);
  const validTime = time => Number.isSafeInteger(time) && time >= 0 && time < 8640000000000000;
  const active = new Map();
  const lastVisit = new Map();
  let state = blank();
  let broken = false;

  try {
    const raw = storage?.getItem(key);
    if (raw != null) {
      const data = JSON.parse(raw);
      if (typeof data?.enabled !== 'boolean' || !Number.isSafeInteger(data.revision) ||
          data.revision < 0 || data.members?.constructor !== Object ||
          !Object.entries(data.members).every(([id, v]) => validId(id) && ['granted','blocked'].includes(v)) ||
          !Array.isArray(data.recent) || !data.recent.every((v,i,a) =>
            validId(v.id) && validTime(v.time) && (!i || v.time >= a[i-1].time))) {
        throw new Error('invalid state');
      }
      state = data;
      // Only the isolated server restores visits, using original timestamps.
      for (const { id, visit: v } of visits) {
        if (!v) continue;
        if (!separateApproval || !state.enabled || !validId(id) || status(id) === 'blocked' ||
            !Number.isSafeInteger(v.number) || v.number < 1 || !validTime(v.since) ||
            !['scan','contact','waiting','ready','refused'].includes(v.stage) ||
            (v.stage !== 'scan' && (status(id) === 'granted') !== (v.stage === 'ready')) ||
            (['waiting','refused'].includes(v.stage) && v.requested === undefined) ||
            (v.requested !== undefined && (!validTime(v.requested) ||
              v.requested < v.since || v.requested >= v.since + 30000))) throw Error();
        if (v.stage === 'scan' || v.stage === 'refused') continue;
        lastVisit.set(id, v.number);
        active.set(id, { visit: v.number, since: v.since, stage: v.stage, requested: v.requested });
      }
    }
  } catch { broken = true; }

  function save() {
    state.revision++;
    try { storage?.setItem(key, JSON.stringify(state)); }
    catch { broken = true; active.clear(); }
    return !broken;
  }

  function status(id) {
    if (!validId(id)) throw new Error('无效顾客编号');
    return state.members[id] || 'new';
  }
  function mode() { return broken ? 'fault' : state.enabled ? 'enabled' : 'paused'; }

  function change(kind, id, now) {
    if (!save()) return false;
    onEvent(Object.freeze({ source: 'rehearsal', kind, id, time: now, revision: state.revision }));
    return true;
  }

  // Never store admission tickets. A newer visit invalidates the older one.
  function cancel(id) { active.delete(id); }
  function verify(id, visit, now) {
    if (mode() !== 'enabled' || !validTime(now) || !Number.isSafeInteger(visit) ||
        visit <= (lastVisit.get(id) || 0) || status(id) === 'blocked') return false;
    lastVisit.set(id,visit);
    active.set(id, { visit, since: now, stage: status(id) === 'granted' ? 'ready' : 'contact' });
    return true;
  }
  function ticket(id, visit, now) {
    const item = active.get(id);
    if (!item || visit !== item.visit) return null;
    const pending = separateApproval && item.stage === 'waiting';
    const start = pending ? item.requested : item.since;
    if (!validTime(now) || now < start || now >= start + (pending ? 300000 : 30000) ||
        mode() !== 'enabled' || status(id) === 'blocked') {
      cancel(id);
      return null;
    }
    return item;
  }
  function request(id, visit, now) {
    const t = ticket(id, visit, now);
    if (t?.stage !== 'contact') return false;
    t.stage = 'waiting';
    t.requested = now;
    return change('request', id, now);
  }
  function decide(id, visit, allow, now) {
    const t = ticket(id, visit, now);
    if (t?.stage !== 'waiting' || typeof allow !== 'boolean') return false;
    if (allow) {
      state.members[id] = 'granted';
      // Approval never refreshes the signal. Only a new verification can do that.
      if (now >= t.since + 30000) cancel(id);
      else t.stage = 'ready';
    } else cancel(id);
    return change(allow ? 'approve' : 'refuse', id, now);
  }

  function manage(id, action, now) {
    const previous = status(id);
    if (!validTime(now) || broken) return false;
    if (action === 'block' && previous !== 'blocked') state.members[id] = 'blocked';
    else if ((action === 'unblock' && previous === 'blocked') ||
             (action === 'revoke' && previous === 'granted')) delete state.members[id];
    else return false;
    cancel(id);
    return change(action, id, now);
  }
  function setEnabled(value, now) {
    if (typeof value !== 'boolean' || !validTime(now) || broken || state.enabled === value) return false;
    active.clear();
    state.enabled = value;
    return change(value ? 'resume' : 'pause', null, now);
  }
  function wait(id, now) {
    const recent = state.recent;
    const own = recent.filter(item => item.id === id);
    const latest = recent[recent.length - 1];
    if (!validTime(now) || (latest && latest.time > now)) return { reason: 'clock' };
    // When the oldest of the last six entries expires, one place becomes available.
    const personal = own.length >= maxEntries ? own[own.length - maxEntries].time + windowMs : 0;
    const shared = latest && latest.id !== id ? latest.time + 5000 : 0;
    const until = Math.max(personal, shared);
    if (until <= now) return null;
    return { reason: 'limited', until, cause: personal > now ? 'personal' : 'shared' };
  }
  function recordLimit(id, now) {
    const limit = wait(id, now);
    if (!separateApproval || limit?.cause !== 'personal' ||
        state.lastLimit?.id === id && state.lastLimit.until === limit.until) return;
    state.lastLimit = { id, until: limit.until };
    if (!change('limited', id, now)) throw Error();
  }
  function consume(id, visit, now) {
    const t = ticket(id, visit, now);
    if (t?.stage !== 'ready' || status(id) !== 'granted') return { reason: 'denied' };
    cancel(id);
    const limit = wait(id, now);
    if (limit) return limit;
    state.recent = state.recent.filter(v => v.time > now - windowMs);
    state.recent.push({ id, time: now });
    return change('simulated', id, now) ? { simulated: true } : { reason: 'fault' };
  }
  function resetDemo() {
    if (mode() !== 'enabled') return false;
    active.clear();
    state = blank();
    return save();
  }
  return { mode, status, wait, resetDemo, guest: { request, consume, cancel, recordLimit },
    owner: { decide, manage, setEnabled }, verify };
}

if (typeof module !== 'undefined') module.exports = { createGuestPolicy };
