'use strict';
const { createHash, randomBytes } = require('node:crypto');

function identify(wx, context, config) {
  let raw = context?.environment;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  if (!wx) return null;
  const { APPID, OPENID, ENV, FROM_APPID } = wx;
  if (!APPID || APPID !== config.appid || !ENV || ENV !== config.env ||
      typeof OPENID !== 'string' || !OPENID.trim() || raw?.WX_OPENID !== OPENID ||
      raw.WX_APPID !== APPID || (FROM_APPID && FROM_APPID !== APPID)) return null;
  return createHash('sha256').update([APPID, ENV, OPENID].join(':')).digest('hex');
}

const deny = code => ({ stage: 'denied', code });
const guestActions = ['mine','begin','observe','request','status','simulate','cancel'];
const ownerActions = ['dashboard','resume','pause','approve','refuse','block','unblock','revoke'];
function authorize(input, context, cloud, config) {
  if (!config?.owner || !Array.isArray(config.testers) || !config.testers.length ||
      (config.testerBatch !== undefined && (typeof config.testerBatch !== 'string' ||
        !/^[a-f0-9]{32}$/.test(config.testerBatch) || config.testers.length !== 1)) ||
      config.testers.length > 10 || config.testers.includes(config.owner) ||
      ![config.owner, ...config.testers].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))) return deny('CONFIG');
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.hasOwn(input,'action') ||
      (!guestActions.includes(input.action) && !ownerActions.includes(input.action)) ||
      Object.keys(input).some(k => /^(?:_action|owner|open_?id|role|grant|time|now|user_?id|appid|__proto__|constructor|prototype)$/i.test(k))) return deny('INPUT');
  if (input.envName !== undefined && input.envName !== config.env) return deny('ENV');
  // Only project business fields. Never merge platform metadata into an action.
  const event = Object.create(null);
  for (const field of ['action','version','id','request','ticket','observed']) {
    if (Object.hasOwn(input,field)) event[field] = input[field];
  }
  const who = identify(cloud.getWXContext(), context, config);
  if (!who) return deny('CONTEXT');
  if (who === config.owner) return ownerActions.includes(event.action) ? { event, owner: true } : deny('ROLE');
  // Use the same batch-bound identity as the two-person payment acceptance test.
  // A direct digest is only used in the offline harness (no batch field).
  const tester = config.testerBatch === undefined ? who
    : createHash('sha256').update(config.testerBatch + who).digest('hex');
  if (!config.testers.includes(tester)) return deny('ACCOUNT');
  if (!guestActions.includes(event.action)) return deny('ROLE');
  if ('id' in event || 'version' in event || 'request' in event) return deny('INPUT');
  return { event, slot: config.testers.indexOf(tester) };
}

// One synchronous evaluation per database revision. No side effects outside this copy.
function createTrial({ cloud, config, createGuestPolicy, guestNotice, now = Date.now, snapshot, pilotTiming }) {
  const key = () => randomBytes(16).toString('hex');
  const users = new Map(snapshot ? snapshot.users : []);
  const notices = snapshot ? snapshot.notices : [];
  // Do not infer exact full-day figures from a legacy ten-event preview.
  const dayOf = t => Math.floor((t + 28800000) / 86400000);
  let history = snapshot?.history;
  let daily = snapshot?.daily;
  let version = snapshot ? snapshot.version : key();
  let sequence = snapshot ? snapshot.sequence : 0;
  let raw = snapshot ? JSON.stringify(snapshot.policy) : null;
  const storage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  const policy = createGuestPolicy({ storage, visits: users.values(), separateApproval: true, onEvent(event) {
    if (event.source !== 'rehearsal') throw Error();
    if (!history) history = notices.slice();
    if (!daily || daily.day !== dayOf(event.time)) daily = summary(event.time);
    if (event.kind === 'simulated') daily.count++;
    history.unshift(event);
    if (history.length > 60) history.pop();
    notices.unshift(event);
    if (notices.length > 10) notices.pop();
  } });
  if (policy.mode() === 'fault') throw Error();
  if (!snapshot) {
    if (!policy.owner.setEnabled(false, now())) throw Error();
    notices.length = 0;
    history.length = 0;
  }
  // Correlation only: possession alone never authorizes an action.
  const ticket = v => createHash('sha256').update(v.seed).digest('hex').slice(0, 32);

  function clear(user) {
    policy.guest.cancel(user.id);
    user.visit = null;
  }
  function expires(v) {
    if (pilotTiming && v.stage === 'ready') return pilotTiming.readyUntil(v);
    return v.stage === 'waiting' || v.stage === 'refused' ? v.requested + 300000 : v.since + 30000;
  }
  function summary(time) {
    const day = dayOf(time);
    if (daily?.day === day) return daily;
    const list = history || notices;
    const partial = !daily && list.length === 10 && dayOf(list[9].time) === day && list[9].revision > 2;
    return { day, partial, count: list.filter(e => e.kind === 'simulated' && dayOf(e.time) === day).length };
  }
  function dashboard(time) {
    return { stage: 'owner', paused: policy.mode() !== 'enabled', version,
      daily: summary(time), history: (history || notices).map(({kind, id, time, revision}) =>
        ({kind, id, time, revision})),
      notices: notices.map(e => ({ revision: e.revision, text: '【演练预览，未发送】' + guestNotice(e) })),
      members: Array.from(users.values(), ({ id, visit }) => ({
        id, state: policy.status(id), waiting: visit?.stage === 'waiting',
        seconds: visit?.stage === 'waiting' ? Math.ceil((expires(visit) - time) / 1000) : 0,
        request: visit?.stage === 'waiting' ? ticket(visit) : ''
      })) };
  }
  function admin(event, time) {
    const { action, id } = event;
    if (action === 'dashboard') return dashboard(time);
    if (version !== event.version) return { stage: 'stale' };
    let changed = false;
    if (action === 'pause' || action === 'resume') {
      changed = policy.owner.setEnabled(action === 'resume', time);
      if (changed) users.forEach(clear);
    } else {
      const user = [...users.values()].find(row => row.id === id);
      if (!user) return { stage: 'stale' };
      const v = user.visit;
      if (['approve', 'refuse'].includes(action)) {
        if (v?.stage !== 'waiting' || event.request !== ticket(v)) return { stage: 'stale' };
        changed = policy.owner.decide(id, v.number, action === 'approve', time);
        if (changed) {
          v.stage = action === 'approve' ? 'ready' : 'refused';
          if (pilotTiming && v.stage === 'ready') v.approvedAt = time;
          if (time >= expires(v)) clear(user);
        }
      } else if (['block', 'unblock', 'revoke'].includes(action)) {
        changed = policy.owner.manage(id, action, time);
        if (changed) clear(user);
      }
    }
    if (!changed) return { stage: 'stale' };
    version = key();
    return dashboard(time);
  }
  function visitor(user, event, time) {
    const { id, visit } = user;
    const { action } = event;
    if (policy.mode() !== 'enabled') return { stage: 'paused' };
    if (policy.status(id) === 'blocked') return { stage: 'blocked' };
    if (action === 'cancel' && visit && event.ticket === ticket(visit)) {
      clear(user);
      return { stage: 'cancelled' };
    }
    // Recover only this verified user's own application, never an unfinished scan.
    if (visit?.stage === 'waiting' && (action === 'mine' || action === 'begin')) {
      return { stage:'waiting', id, ticket:ticket(visit), remaining:expires(visit)-time };
    }
    const limit = policy.wait(id, time);
    if (limit) {
      policy.guest.recordLimit(id, time);
      clear(user);
      return limit.reason === 'limited'
        ? { stage: 'limited', cause: limit.cause, remaining: limit.until - time }
        : { stage: 'denied' };
    }
    if (action === 'mine') {
      if (visit?.stage === 'ready' && (event.ticket === ticket(visit) ||
          (pilotTiming?.resumeGuest && !event.ticket && policy.status(id) === 'granted'))) {
        if (pilotTiming?.resumeGuest) visit.requireSignal = true;
        return { stage:'ready', id, ticket:ticket(visit), remaining:expires(visit)-time };
      }
      if (visit?.stage === 'refused') return { stage:'refused', id };
      if (policy.status(id) === 'granted') return { stage:'recheck', id };
      return { stage:event.ticket ? 'expired' : 'guest' };
    }
    if (action === 'begin') {
      clear(user);
      user.visit = { number: ++sequence, seed: key(), stage: 'scan', since: time };
    } else {
      if (!visit && action === 'status' && policy.status(id) === 'granted') return { stage:'recheck', id };
      if (!visit || event.ticket !== ticket(visit)) return { stage: 'expired' };
      if (action === 'observe' && visit.stage === 'scan') {
        // A client observation is never proof of presence. No real door command exists.
        if (time - visit.since < (pilotTiming ? pilotTiming.scanMs : 8000) || event.observed !== true ||
            !policy.verify(id, visit.number, time)) {
          clear(user);
          return { stage: 'expired' };
        }
        visit.since = time;
        visit.stage = policy.status(id) === 'granted' ? 'ready' : 'contact';
      } else if (action === 'request' && visit.stage === 'contact') {
        if (!policy.guest.request(id, visit.number, time)) return { stage: 'expired' };
        visit.stage = 'waiting';
        visit.requested = time;
      } else if (action === 'simulate' && visit.stage === 'ready') {
        const result = policy.guest.consume(id, visit.number, time);
        clear(user);
        return { stage: result.simulated ? 'done' : 'expired' };
      } else if (action !== 'status') return { stage: 'denied' };
    }
    const v = user.visit;
    return { stage: v.stage, ticket: ticket(v), id, remaining: expires(v) - time };
  }

  function route(caller) {
    if (!caller.event) return caller;
    const { event, slot } = caller;
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0) return deny('SYSTEM');
    for (const user of users.values()) {
      const v = user.visit;
      if (v && (time < (v.requested ?? v.since) || time >= expires(v))) clear(user);
    }
    if (caller.owner) return admin(event, time);
    if (policy.mode() !== 'enabled') return { stage: 'paused' };
    if (!users.has(slot)) users.set(slot, { id: 'g' + (users.size + 1), visit: null });
    return visitor(users.get(slot), event, time);
  }
  const run = (event, context) => {
    try { return { rehearsal: true, ...route(authorize(event, context, cloud, config)) }; }
    catch { return { rehearsal: true, ...deny('SYSTEM') }; }
  };
  run.evaluate = route;
  run.snapshot = () => ({ users: [...users], notices, version, sequence, policy: JSON.parse(raw), history, daily });
  return run;
}
module.exports = { createTrial, authorize };
