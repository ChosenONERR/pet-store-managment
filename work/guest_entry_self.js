'use strict';

// Local simulation. The fixture creates separate capabilities for each role.
// No real identity, storage, door transport or credentials are accepted.
function createSelfService(now = Date.now) {
  const makePolicy = typeof module === 'undefined'
    ? createGuestPolicy : require('./guest_entry_policy.js').createGuestPolicy;
  const events = [];
  const policy = makePolicy({ separateApproval: true, onEvent(event) {
    events.unshift(event);
    if (events.length > 60) events.pop();
  } });
  const visits = new Map();
  const members = ['g1', 'g2'];
  let serial = 0;
  const signalLife = 12000, windowMs = 300000;

  function end(id) {
    policy.guest.cancel(id);
    visits.delete(id);
  }
  function stop(id, stage, extra = {}) {
    end(id);
    return {stage, ...extra};
  }
  function guard(id, time) {
    if (policy.mode() !== 'enabled') return stop(id, 'paused');
    if (policy.status(id) === 'blocked') return stop(id, 'blocked');
    const limit = policy.wait(id, time);
    if (!limit) return null;
    if (limit.reason !== 'limited') return stop(id, 'expired');
    policy.guest.recordLimit(id, time);
    return stop(id, 'limited', {until: limit.until, cause: limit.cause});
  }
  function status(id, visit, time) {
    if (!visit || visits.get(id) !== visit) return {stage:'expired'};
    if (time < visit.started || time >= visit.until) return stop(id, 'expired');
    const {stage, number, until} = visit;
    if (stage === 'ready' && policy.status(id) !== 'granted') return stop(id, 'expired');
    const stale = stage === 'ready' && time - visit.signal >= signalLife;
    return {stage, number, until, id, stale};
  }
  function start(id, time, deadline) {
    end(id);
    const visit = {number: ++serial, started: time, stage:'scan',
      until: Math.min(time + 15000, deadline ?? Infinity), deadline};
    visits.set(id, visit);
    // A public route selects a known fixture. It grants no permission.
    return {...status(id, visit, time), target:'DEMO_FRONT01', rechecking:deadline !== undefined};
  }

  function visitor(id) {
    return Object.freeze({
      enter(route) {
        if (route !== 'front') return {stage:'invalid'};
        const time = now(), blocked = guard(id, time);
        if (blocked) return blocked;
        const visit = visits.get(id);
        if (visit?.stage === 'waiting' && time >= visit.started && time < visit.until)
          return status(id, visit, time);
        return start(id, time);
      },
      act(action, number, observed) {
        const time = now(), blocked = guard(id, time);
        if (blocked) return blocked;
        const v = visits.get(id);
        if (!v || number !== v.number) return {stage:'expired'};
        const current = status(id, v, time);
        if (current.stage === 'expired') return current;
        if (action === 'status') return current;
        if (action === 'cancel') return stop(id, 'cancelled');
        if (action === 'observe' && v.stage === 'scan') {
          if (observed !== true || time - v.started < 3000 || !policy.verify(id, number, time))
            return stop(id, 'retry');
          v.signal = time;
          v.stage = policy.status(id) === 'granted' ? 'ready' : 'contact';
          v.until = v.deadline ?? time + (v.stage === 'ready' ? windowMs : 30000);
        } else if (action === 'apply' && v.stage === 'contact') {
          if (!policy.guest.request(id, number, time)) return stop(id, 'expired');
          v.stage = 'waiting';
          v.until = time + windowMs;
        } else if ((action === 'confirm' || action === 'recheck') && v.stage === 'ready') {
          if (time < v.signal) return stop(id, 'expired');
          // A new observation never consumes an earlier click.
          if (action === 'recheck' || current.stale) return start(id, time, v.until);
          const result = policy.guest.consume(id, number, time);
          return stop(id, result.simulated ? 'done' : 'expired');
        } else return {stage:'invalid'};
        return status(id, v, time);
      }
    });
  }
  const owner = Object.freeze({
    view(id) {
      if (!members.includes(id)) throw Error('unknown visitor');
      const v = visits.get(id);
      const waiting = v?.stage === 'waiting' && status(id, v, now()).stage === 'waiting';
      return {enabled: policy.mode() === 'enabled', state: policy.status(id),
        request: waiting ? v.number : null, events: events.slice()};
    },
    decide(id, number, allow) {
      const v = visits.get(id), time = now();
      if (v?.stage !== 'waiting' || v.number !== number ||
          status(id, v, time).stage !== 'waiting' ||
          !policy.owner.decide(id, number, allow, time)) return false;
      v.stage = allow ? 'ready' : 'refused';
      v.until = time + windowMs;
      return true;
    },
    manage(id, action) {
      if (!members.includes(id) || !policy.owner.manage(id, action, now())) return false;
      end(id);
      return true;
    },
    enable(enabled) {
      if (typeof enabled !== 'boolean' || !policy.owner.setEnabled(enabled, now())) return false;
      visits.clear();
      return true;
    }
  });
  return {owner, guests: members.map(visitor)};
}

if (typeof module !== 'undefined') module.exports = {createSelfService};
