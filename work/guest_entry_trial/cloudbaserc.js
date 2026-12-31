'use strict';
// For the isolated deployment folder only. No .env file or shared project settings.
const { GUEST_TRIAL_ENV, GUEST_TRIAL_APP, GUEST_TRIAL_OWNER_DIGEST,
  GUEST_TRIAL_TESTER_BATCH, GUEST_TRIAL_TESTER_DIGESTS } = process.env;
if (!/^xingban-pet-[a-z0-9]{17}$/.test(GUEST_TRIAL_ENV) || !/^wx[a-f0-9]{16}$/.test(GUEST_TRIAL_APP) ||
    !/^[a-f0-9]{64}$/.test(GUEST_TRIAL_OWNER_DIGEST) ||
    !/^[a-f0-9]{32}$/.test(GUEST_TRIAL_TESTER_BATCH) ||
    !/^[a-f0-9]{64}$/.test(GUEST_TRIAL_TESTER_DIGESTS) ||
    GUEST_TRIAL_OWNER_DIGEST === GUEST_TRIAL_TESTER_DIGESTS) throw Error('缺少已核验的演练绑定');
module.exports = {
  envId: GUEST_TRIAL_ENV, functionRoot: '.',
  functions: [{
    name: 'guest_trial', timeout: 8, runtime: 'Nodejs20.19', handler: 'index.main',
    envVariables: { GUEST_TRIAL_ENV, GUEST_TRIAL_APP, GUEST_TRIAL_OWNER_DIGEST,
      GUEST_TRIAL_TESTER_BATCH, GUEST_TRIAL_TESTER_DIGESTS }
  }]
};
