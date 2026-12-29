// 批次 D 云函数桩测试：用内存假 wx-server-sdk 跑真实 index.js handler
// 测「规则」不测「死值」：四态登记 / 额度分格 / 发送扣减 / 失败回补 / 权限与白名单
// 运行：node test.js（无需安装 wx-server-sdk 或真云环境）
const Module = require('module');
const path = require('path');

// ---------- 内存数据库 ----------
const store = { users: [], subscriptions: [], signups: [] };
let seq = 0;
const inc = (v) => ({ __op: 'inc', v });
const gt = (v) => ({ __op: 'gt', v });
const applyUpdate = (doc, data) => {
  Object.keys(data).forEach((k) => {
    const val = data[k];
    if (val && val.__op === 'inc') doc[k] = Number(doc[k] || 0) + val.v;
    else doc[k] = val;
  });
};
const match = (doc, cond) => Object.keys(cond).every((k) => {
  const c = cond[k];
  if (c && c.__op === 'gt') return Number(doc[k]) > c.v;
  return doc[k] === c;
});
const collection = (name) => ({
  where(cond) {
    const rows = store[name].filter((d) => match(d, cond));
    return {
      async get() { return { data: rows.map((d) => ({ ...d })) }; },
      limit(n) { return { async get() { return { data: rows.slice(0, n).map((d) => ({ ...d })) }; } }; },
      async update({ data }) {
        let updated = 0;
        rows.forEach((d) => { if (match(d, cond)) { applyUpdate(d, data); updated += 1; } });
        return { stats: { updated } };
      }
    };
  },
  doc(id) {
    return {
      async update({ data }) {
        const d = store[name].find((r) => r._id === id);
        if (!d) return { stats: { updated: 0 } };
        applyUpdate(d, data);
        return { stats: { updated: 1 } };
      }
    };
  },
  async add({ data }) { const d = { ...data, _id: `id${++seq}` }; store[name].push(d); return { _id: d._id }; }
});

let sendResult = { ok: true, errCode: 0 };
let currentOpenid = 'manager-openid';
const fakeSdk = {
  init() {},
  getWXContext() { return { OPENID: currentOpenid }; },
  database() { return { collection, command: { inc, gt } }; },
  openapi: { subscribeMessage: { async send() {
    if (sendResult.errCode) { const e = new Error('send failed'); e.errCode = sendResult.errCode; throw e; }
    return { errCode: 0 };
  } } }
};
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'wx-server-sdk') return fakeSdk;
  return origLoad.apply(this, arguments);
};

process.env.TEMPLATE_IDS = 'T1,T2,T3'; // 必须在 require 前设置：index.js 顶层读取模板白名单
const handler = require('./index').main;

// ---------- 断言 ----------
let pass = 0, failN = 0;
const assert = (cond, msg) => { if (cond) { pass++; } else { failN++; console.log('  FAIL:', msg); } };
const call = (action, data, openid) => { currentOpenid = openid || 'manager-openid'; return handler({ action, ...(data || {}) }); };

async function run() {
  // 准备：1 名管理者、1 名志愿者、活动 1 已录用 3 人
  store.users.push({ _id: 'u1', _openid: 'manager-openid', role: 'manager' });
  store.users.push({ _id: 'u2', _openid: 'vol-openid', role: 'volunteer' });
  store.signups.push(
    { _id: 's1', activityId: '1', applyState: '已录用', _openid: 'v1-openid', name: '甲', phone: '13800000001', notifyWanted: true },
    { _id: 's2', activityId: '1', applyState: '已录用', _openid: 'v2-openid', name: '乙', phone: '13800000002', notifyWanted: true },
    { _id: 's3', activityId: '1', applyState: '已录用', _openid: 'v3-openid', name: '丙', phone: '13800000003', notifyWanted: false }
  );

  // 1. accept → quota+1，且 openid 取登录态（前端传 fakeOpenid 无效）
  let r = await call('subscription.grant', { templateId: 'T1', state: 'accept', openid: 'FAKE' }, 'v1-openid');
  assert(r.status === 'success' && r.data.quota === 1, 'accept 登记额度=1');
  assert(store.subscriptions[0]._openid === 'v1-openid', 'openid 取登录态非前端传参');

  // 2a. 跨模板隔离（有牙齿）：此刻仅 v1 的 T1 有额度，T2 完全无记录
  // 若 quotaOf 跨模板借额度，preview(T2) 会把 v1 误判为可发 → 此断言变红
  let pv = await call('reminder.preview', { activityId: '1', templateId: 'T2' }, 'manager-openid');
  assert(pv.status === 'success' && pv.data.sendable === 0, '跨模板隔离：T2 无记录不得借 T1 额度');

  // 2. 分格：T2 无记录，额度仍 0
  r = await call('subscription.grant', { templateId: 'T2', state: 'accept' }, 'v1-openid');
  const qT2 = store.subscriptions.find((s) => s._openid === 'v1-openid' && s.templateId === 'T2').quota;
  assert(qT2 === 1, '跨模板分格独立登记');
  r = await call('subscription.grant', { templateId: 'T1', state: 'reject' }, 'v1-openid');
  assert(store.subscriptions.find((s) => s.templateId === 'T1' && s._openid === 'v1-openid').quota === 0, 'reject → quota=0');

  // 3. 四态：ban/filter → 0；非法 state 拒绝
  for (const st of ['ban', 'filter']) {
    await call('subscription.grant', { templateId: 'T3', state: st }, 'v3-openid');
    assert(store.subscriptions.find((s) => s._openid === 'v3-openid' && s.templateId === 'T3').quota === 0, `${st} → quota=0`);
  }
  r = await call('subscription.grant', { templateId: 'T1', state: 'bogus' }, 'v1-openid');
  assert(r.status === 'error', '非法授权态被拒');
  r = await call('subscription.grant', { templateId: 'NOT_WHITELISTED', state: 'accept' }, 'v1-openid');
  assert(r.status === 'error', '非白名单模板被拒');

  // 4. preview 权限：志愿者被拒；管理者可预览
  r = await call('reminder.preview', { activityId: '1', templateId: 'T2' }, 'vol-openid');
  assert(r.status === 'error', '志愿者调用 preview 被拒');
  // 给 v1/v2 发 T2 额度（v1 已有 T2=1，v2 补 1）
  await call('subscription.grant', { templateId: 'T2', state: 'accept' }, 'v2-openid');
  r = await call('reminder.preview', { activityId: '1', templateId: 'T2' }, 'manager-openid');
  assert(r.status === 'success' && r.data.sendable === 2 && r.data.manual === 1, 'preview 分组：可发2/人工1（含未选通知）');

  // 5. send 成功 → 额度原子扣减
  sendResult = { ok: true, errCode: 0 };
  r = await call('reminder.send', { activityId: '1', templateId: 'T2' }, 'manager-openid');
  assert(r.status === 'success' && r.data.sent === 2, 'send 成功 2 条');
  assert(store.subscriptions.find((s) => s._openid === 'v1-openid' && s.templateId === 'T2').quota === 0, '发送后额度扣至 0');

  // 6. 43101 失败 → 额度回补 + state=failed，不静默重试
  await call('subscription.grant', { templateId: 'T2', state: 'accept' }, 'v1-openid'); // 补 1
  sendResult = { ok: false, errCode: 43101 };
  r = await call('reminder.send', { activityId: '1', templateId: 'T2' }, 'manager-openid');
  assert(r.status === 'success' && r.data.failed === 1, '43101 计失败不静默吞');
  const sub = store.subscriptions.find((s) => s._openid === 'v1-openid' && s.templateId === 'T2');
  assert(sub.quota === 1 && sub.state === 'failed', '失败额度回补 + state=failed');

  // 7. 未知 action 明确报错（E4 已实现，占位清零）
  r = await call('not.exist.action', { activityId: '1' }, 'manager-openid');
  assert(r.status === 'error' && r.message.includes('未实现'), '未知 action 明确报错');

  console.log(`\n结果：${pass} PASS / ${failN} FAIL`);
  Module._load = origLoad;
  process.exit(failN ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
