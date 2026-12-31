import test from 'node:test';
import assert from 'node:assert/strict';
import flow from './guest_entry_flow.js';

function run(events) {
  const demo = flow.createGuestDemo();
  for (const action of events.split(' ')) demo.act(action, 100);
  return demo;
}

test('本人申请后必须等店主，批准不自动开门，重复点击只记一次', () => {
  const d = run('guest enter request enter');
  assert.equal(d.view(200).screen, 'waiting');
  assert.equal(d.act('approve', 300).screen, 'ready');
  assert.equal(d.view(301).issued, 0);
  assert.equal(d.act('enter', 400).screen, 'done');
  assert.equal(d.act('enter', 500).issued, 1);
  assert.equal(d.view(501).notice.time, 400);
  d.act('scan', 600);
  assert.equal(d.act('guest', 700).screen, 'ready');
  assert.equal(d.act('enter', 800).issued, 2);
});

test('拒绝、取消或离开后不能靠迟到的批准恢复', () => {
  for (const event of ['refuse','scan','away','denied','pause','offline']) {
    const d = run('guest request '+event+' approve enter');
    assert.equal(d.view(200).approved, false);
    assert.equal(d.view(200).notice, null);
  }
  const d = run('guest request scan guest request');
  assert.equal(d.act('approve', 101, 1).screen, 'waiting');
  assert.equal(d.act('approve', 102, 2).screen, 'ready');
  const retry = run('guest request away near guest request');
  assert.equal(retry.act('approve', 103, 1).screen, 'waiting');
});

test('即使页面计时器停了，边界时间或时钟回拨也会拦截', () => {
  for (const time of [99,30100,90000]) {
    const d = run('guest request approve');
    assert.equal(d.act('enter', time).screen, 'expired');
    assert.equal(d.view(time).issued, 0);
  }
  assert.equal(run('guest request').act('approve',30100).approved,false);
  assert.equal(run('guest request approve').act('enter',30099).issued,1);
});

test('暂停或离线恢复后不得自动补开；重新进店也需校验', () => {
  for (const path of ['away near','denied near','offline online','pause resume','revoke',
    'scan away guest','scan offline guest','scan denied guest','scan pause guest']) {
    const d = run('guest request approve '+path+' enter');
    assert.equal(d.view(200).issued,0,path);
  }
});

test('骑手分支独立，顾客停用、已授权或网关离线都不影响指路', () => {
  for (const start of ['pause','offline','guest request approve scan','near']) {
    const d = run(start+' rider guest request approve enter');
    assert.equal(d.view(200).screen,'rider');
    assert.equal(d.view(200).notice,null);
  }
});
