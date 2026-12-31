'use strict';
const { createHash } = require('node:crypto');
const { createTrial, authorize } = require('./service');

const collectionName = 'guest_trial_state_v1';
const id = 'rehearsal_v1';
const nonce = v => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

// One bounded document for the existing private two-WeChat rehearsal only.
// Bind the checksum to the deployment; a different tester cannot inherit slot 0.
function checksum(config, rev, payload) {
  if (!nonce(config.testerBatch) || config.testers.length !== 1) throw Error();
  return createHash('sha256').update(JSON.stringify([id, config.env, config.appid,
    config.owner, config.testerBatch, config.testers, rev, payload])).digest('hex');
}
function encode(config, rev, snapshot) {
  const payload = JSON.stringify(snapshot);
  return { rev, payload, checksum: checksum(config, rev, payload) };
}

// Used offline by the administrator, never called from a cloud invocation.
function initialRow(options) {
  const state = createTrial(options).snapshot();
  if (state.policy.enabled || state.users.length || state.notices.length) throw Error();
  return { _id: id, ...encode(options.config, 0, state) };
}

function restore(options, row) {
  const { rev, payload } = row;
  if (row._id !== id || !Number.isSafeInteger(rev) || rev < 0 || rev >= Number.MAX_SAFE_INTEGER ||
      typeof payload !== 'string' || payload.length > 32768 ||
      checksum(options.config, rev, payload) !== row.checksum) throw Error();
  const snapshot = JSON.parse(payload);
  const { users, sequence, version, notices, policy } = snapshot;
  if (snapshot.history !== undefined) {
    const { history, daily } = snapshot;
    if (!Array.isArray(history) || history.length > 60 ||
        JSON.stringify(history.slice(0,10)) !== JSON.stringify(notices) ||
        history.some((e,i) => e.revision !== policy.revision-i || e.source !== 'rehearsal' ||
          !Number.isSafeInteger(e.time) || (e.id !== null && e.id !== 'g1')) ||
        !Number.isSafeInteger(daily?.day) || !Number.isSafeInteger(daily.count) || daily.count < 0 ||
        typeof daily.partial !== 'boolean') throw Error();
  } else if (snapshot.daily !== undefined) throw Error();
  if (!nonce(version) || !Number.isSafeInteger(sequence) || sequence < 0 ||
      !Array.isArray(users) || users.length > 1 || !Array.isArray(notices) || notices.length > 10 ||
      !policy || policy.revision < 1 || policy.revision > rev + 1 ||
      Object.keys(policy.members).some(k => !users.length || k !== 'g1') ||
      policy.recent.length > 6 || policy.recent.some(v => !users.length || v.id !== 'g1') ||
      notices.some((e,i) => e.source !== 'rehearsal' || e.revision !== policy.revision - i)) throw Error();
  for (const [slot, user] of users) {
    const v = user.visit;
    if (slot !== 0 || user.id !== 'g1' ||
        (v !== null && (!nonce(v.seed) || v.number !== sequence))) throw Error();
  }
  return createTrial({ ...options, snapshot });
}

function createPersistentTrial(options) {
  const { cloud, config } = options;
  return async (input, context) => {
    try {
      // Capture both trusted identity sources before yielding to any DB operation.
      const caller = authorize(input, context, cloud, config);
      if (!caller.event) return { rehearsal: true, ...caller };
      const table = cloud.database().collection(collectionName);
      for (let attempt = 0; attempt < 4; attempt++) {
        const { data: [row] } = await table.where({ _id: id }).get();
        const run = restore(options, row);
        const result = run.evaluate(caller);
        const reply = { rehearsal: true, ...result };
        if (result.stage === 'denied' || result.stage === 'stale') return reply;
        const next = encode(config, row.rev + 1, run.snapshot());
        if (next.payload === row.payload) return reply;
        const { stats } = await table.where({ _id: id, rev: row.rev }).update({ data: next });
        if (stats.updated === 1) return reply;
        if (stats.updated !== 0) throw Error();
        // A concurrent edit won. Recheck permissions, expiry and limits on the new state.
      }
    } catch { /* Never expose SDK details or recover by creating an empty state. */ }
    return { rehearsal: true, stage: 'denied', code: 'SYSTEM' };
  };
}
module.exports = { createPersistentTrial, initialRow, restore, collectionName };
