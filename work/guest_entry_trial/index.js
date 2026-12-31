'use strict';
const cloud = require('wx-server-sdk');
const { createPersistentTrial } = require('./persist');
const { createGuestPolicy } = require('./guest_entry_policy');
const { guestNotice } = require('./guest_entry_notice');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const config = {
  env: process.env.GUEST_TRIAL_ENV,
  appid: process.env.GUEST_TRIAL_APP,
  owner: process.env.GUEST_TRIAL_OWNER_DIGEST,
  testerBatch: process.env.GUEST_TRIAL_TESTER_BATCH || '',
  testers: (process.env.GUEST_TRIAL_TESTER_DIGESTS || '').split(',')
};
exports.main = createPersistentTrial({ cloud, config, createGuestPolicy, guestNotice });
