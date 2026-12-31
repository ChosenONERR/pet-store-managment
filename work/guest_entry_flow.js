// Offline rehearsal only. No real account, distance proof, device or sender.
'use strict';

function createGuestDemo({storage} = {}) {
  const { createGuestPolicy: create } = typeof module !== 'undefined'
    ? require('./guest_entry_policy.js') : { createGuestPolicy };
  let screen = 'choose';
  let id = 'g01';
  let near = 'near';
  let online = true;
  let until = 0;
  let issued = 0;
  let notice = null;
  let visit = 1;
  let startedAt = 0;
  const events = [];
  const policy = create({ storage, onEvent(event) {
    if (event.kind === 'simulated') notice = event;
    events.unshift(event);
    if (events.length > 50) events.pop();
  } });
  const active = () => ['contact','waiting','ready'].includes(screen);

  function change(next) {
    screen = next;
    if (!active()) {
      until = 0;
      policy.guest.cancel(id);
    }
  }
  function scan(next = id) {
    change('choose');
    id = next;
    visit++;
  }
  function guard(now) {
    if (!active()) return;
    if (policy.mode() !== 'enabled') change(policy.mode());
    else if (policy.status(id) === 'blocked') change('refused');
    else if (near !== 'near') change('away');
    else if (!Number.isSafeInteger(now) || now < startedAt || now >= until) change('expired');
    else if (!online) change('offline');
  }
  function view(now = Date.now()) {
    guard(now);
    const status = policy.status(id);
    const limit = screen === 'limited' ? policy.wait(id, now) : null;
    if (limit?.reason === 'clock') change('fault');
    return { screen, id, mode: policy.mode(), enabled: policy.mode() === 'enabled',
      approved: status === 'granted', blocked: status === 'blocked', near, online,
      issued, notice, events: events.slice(), visit, members: ['g01','g02','g03'].map(who => policy.status(who)),
      limitCause: limit?.cause,
      seconds: Math.max(0, Math.ceil(((limit?.until ?? until) - now) / 1000)) };
  }
  function showLimit(limit) {
    change(limit.reason === 'limited' ? 'limited' : 'fault');
  }
  function act(event, now = Date.now(), forVisit = visit) {
    guard(now);
    if (forVisit !== visit && event !== 'pause') return view(now);
    switch (event) {
      case 'g01': case 'g02': case 'g03':
        if (id !== event) { scan(event); near = 'near'; }
        break;
      case 'scan': scan(); break;
      case 'reset':
        if (policy.resetDemo()) {
          scan('g01');
          near = 'near';
          online = true;
          issued = 0;
          notice = null;
          events.length = 0;
        }
        break;
      case 'pause':
        policy.owner.setEnabled(false, now);
        if (screen !== 'rider' && screen !== 'choose') change('paused');
        break;
      case 'resume':
        if (policy.owner.setEnabled(true, now) && screen !== 'rider') scan();
        break;
      case 'near': case 'away': case 'denied':
        near = event;
        break;
      case 'online': case 'offline':
        online = event === 'online';
        break;
      case 'block': case 'unblock': case 'revoke':
        if (policy.owner.manage(id, event, now) && screen !== 'rider') {
          if (event === 'unblock') scan();
          else if (screen !== 'choose') change('refused');
        }
        break;
      case 'rider':
        if (screen === 'choose') change('rider');
        break;
      case 'guest': {
        if (!['choose','away','expired','offline','limited'].includes(screen)) break;
        if (screen !== 'choose') visit++;
        const limit = policy.wait(id, now);
        if (policy.mode() !== 'enabled') change(policy.mode());
        else if (policy.status(id) === 'blocked') change('refused');
        else if (near !== 'near') change('away');
        else if (!online) change('offline');
        else if (limit) showLimit(limit);
        else if (policy.verify(id, visit, now)) {
          startedAt = now;
          until = now + 30000;
          change(policy.status(id) === 'granted' ? 'ready' : 'contact');
        }
        break;
      }
      case 'request':
        if (screen === 'contact' && policy.guest.request(id, visit, now)) change('waiting');
        break;
      case 'approve': case 'refuse':
        if (screen === 'waiting' && policy.owner.decide(id, visit, event === 'approve', now))
          change(event === 'approve' ? 'ready' : 'refused');
        break;
      case 'enter': {
        if (screen !== 'ready') break;
        const result = policy.guest.consume(id, visit, now);
        if (result.simulated) {
          change('done');
          issued++;
        } else showLimit(result);
        break;
      }
    }
    return view(now);
  }
  return { act, view };
}

if (typeof module !== 'undefined') module.exports = { createGuestDemo };
