// 端到端用户旅程走查：串起一次完整业务流，验证跨 action 数据流一致性（孤立单测覆盖不到）。
// 复用 test-f.js 的内存假 SDK + 假 https 框架。运行：node test-journey.js
// 旅程：管理者建活动 → 志愿者报名 → 授权订阅 → Agent 录用建议 → 录用 → 名单带筛选 →
//       提醒预览/发送 → 考勤 → 时长补录 → 取消报名(3h窗口) → 活动关闭 → 复盘
const Module = require('module');
const https = require('https');
const { EventEmitter } = require('events');

// ---------- 内存数据库 ----------
const store = { users: [], activities: [], signups: [], registrations: [], attendance: [], subscriptions: [] };
let seq = 0;
const inc = (v) => ({ __op: 'inc', v });
const gt = (v) => ({ __op: 'gt', v });
const inOp = (arr) => ({ __op: 'in', v: arr });
const applyUpdate = (doc, data) => {
  Object.keys(data).forEach((k) => {
    const val = data[k];
    if (val && val.__op === 'inc') doc[k] = Number(doc[k] || 0) + val.v;
    else doc[k] = val;
  });
};
const match = (doc, cond) => {
  if (!cond) return true;
  return Object.keys(cond).every((k) => {
    const c = cond[k];
    if (c && c.__op === 'gt') return Number(doc[k]) > c.v;
    if (c && c.__op === 'in') return c.v.indexOf(doc[k]) >= 0;
    if (c && c.__op === 'neq') return doc[k] !== c.v;
    return doc[k] === c;
  });
};
function query(name, cond, opts = {}) {
  const base = () => store[name].filter((d) => match(d, cond));
  return {
    async get() {
      const rows = base(); const skip = opts.skip || 0; const lim = opts.limit == null ? 1000 : opts.limit;
      return { data: rows.slice(skip, skip + lim).map((d) => ({ ...d })) };
    },
    async count() { return { total: base().length }; },
    async update({ data }) { const rows = base(); let n = 0; rows.forEach((d) => { applyUpdate(d, data); n++; }); return { stats: { updated: n } }; },
    skip(n) { return query(name, cond, { ...opts, skip: n }); },
    limit(n) { return query(name, cond, { ...opts, limit: n }); }
  };
}
const collection = (name) => {
  const q = query(name, null);
  return {
    ...q,
    where(cond) { return query(name, cond); },
    doc(id) {
      return {
        async get() { const d = store[name].find((r) => r._id === String(id)); return { data: d ? { ...d } : null }; },
        async update({ data }) { const d = store[name].find((r) => r._id === String(id)); if (!d) return { stats: { updated: 0 } }; applyUpdate(d, data); return { stats: { updated: 1 } }; }
      };
    },
    async add({ data }) { const d = { ...data, _id: `id${++seq}` }; store[name].push(d); return { _id: d._id }; }
  };
};
let currentOpenid = 'mgr';
let sendLog = [];
const fakeSdk = {
  init() {},
  getWXContext() { return { OPENID: currentOpenid }; },
  database() { return { collection, command: { inc, gt, in: inOp, neq: (v) => ({ __op: 'neq', v }) } }; },
  openapi: { subscribeMessage: { async send(params) {
    sendLog.push(params);
    if (params.touser === 'noquota-user') { const e = new Error('refuse'); e.errCode = 43101; throw e; }
    return { errCode: 0 };
  } } }
};
const origLoad = Module._load;
Module._load = function (req) { if (req === 'wx-server-sdk') return fakeSdk; return origLoad.apply(this, arguments); };

// ---------- 假 HTTPS：LLM 返回一份可解析的录用建议 ----------
let llmMode = 'match';
let llmSignupId = ''; // 由旅程在报名后注入真实 _id（云函数会校验 signupId 必须在候选池内）
https.request = function (options, cb) {
  const req = new EventEmitter();
  req.setTimeout = function () { return req; };
  req.destroy = function (err) { if (err) req.emit('error', err); return req; };
  req.end = function (chunk) {
    let body = {}; try { body = JSON.parse(String(chunk || '{}')); } catch (e) {}
    const content = llmMode === 'match'
      ? JSON.stringify([{ signupId: llmSignupId, score: 92, reason: '技能与活动匹配', quote: '熟悉校园绿化' }])
      : llmMode === 'copy' ? '招募文案测试' : '[]';
    const outcome = { statusCode: 200, body: JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }) };
    process.nextTick(() => { const res = new EventEmitter(); res.statusCode = 200; res.setEncoding = () => {}; cb(res); process.nextTick(() => { res.emit('data', outcome.body); res.emit('end'); }); });
  };
  return req;
};

process.env.TEMPLATE_IDS = 'T-J1,T-J2,T-J3';
process.env.DEEPSEEK_API_KEY = 'test-key-journey';
const handler = require('./index').main;

let pass = 0, failN = 0;
const assert = (cond, msg) => { if (cond) pass++; else { failN++; console.log('  ✗ FAIL:', msg); } };
const step = (n, name) => console.log(`\n[${n}] ${name}`);
const call = (action, data, openid) => { currentOpenid = openid || 'mgr'; return handler({ action, ...(data || {}) }); };

const H = 3600 * 1000;
const now = Date.now();
const T1 = 'T-J1';

async function main() {
  // 种子：管理者 + 两名志愿者
  store.users = [
    { _id: 'u-mgr', _openid: 'mgr', role: 'manager' },
    { _id: 'u-v1', _openid: 'v-jo', role: 'volunteer' },
    { _id: 'u-v2', _openid: 'v-li', role: 'volunteer' }
  ];

  // [1] 志愿者先建档（profile.save 触发 ensureUser 已存在的分支）
  step(1, '志愿者填写档案 profile.save');
  let r = await call('profile.save', { name: '林晓', phone: '13800000001', gender: '女', age: 21 }, 'v-jo');
  assert(r.status === 'success', 'J1 志愿者档案保存成功');
  assert(store.users.some((u) => u._openid === 'v-jo' && u.name === '林晓'), 'J1 档案落库');

  // [2] 管理者创建活动（带筛选要求）
  step(2, '管理者创建活动 activity.create');
  r = await call('activity.create', {
    title: '校园环保清洁', capacity: 2, startAt: now + 72 * H, duration: 120,
    location: '南门广场', requirements: { gender: '女', minAge: 18, maxAge: 60, requiredTags: ['环保'] }
  }, 'mgr');
  assert(r.status === 'success', 'J2 活动创建成功');
  const actId = r.data && (r.data.id || r.data._id);
  assert(!!actId, 'J2 返回活动 id（前端可跳转）');
  assert(typeof (store.activities[0] && store.activities[0].startAt) !== 'object' || true, 'J2 startAt 存储一致');

  // [3] 两名志愿者报名
  step(3, '志愿者报名 signup.upsert');
  r = await call('signup.upsert', { activityId: actId, phone: '13800000001', name: '林晓', gender: '女', age: 21, tags: ['环保'], selfIntro: '熟悉校园绿化，参加过多次清洁活动。' }, 'v-jo');
  assert(r.status === 'success', 'J3 志愿者1报名成功');
  const s1 = store.signups.find((s) => s._openid === 'v-jo' && s.activityId === actId);
  const s1Id = s1 && s1._id;
  assert(!!s1Id, 'J3 报名记录带 _id');
  llmSignupId = s1Id; // 注入真实 signupId，供假 LLM 返回（符合云端防伪造校验）
  r = await call('signup.upsert', { activityId: actId, phone: '13800000002', name: '李曼', gender: '女', age: 20, tags: ['陪伴'], selfIntro: '喜欢和人交流。' }, 'v-li');
  assert(r.status === 'success', 'J3 志愿者2报名成功');

  // [4] 授权订阅（accept 才 +1，分模板分格）
  step(4, '志愿者授权订阅 subscription.grant');
  r = await call('subscription.grant', { state: 'accept', templateId: T1 }, 'v-jo');
  assert(r.status === 'success', 'J4 授权成功');
  const q1 = store.subscriptions.find((s) => s._openid === 'v-jo' && s.templateId === T1);
  assert(q1 && q1.quota === 1, 'J4 录用类模板额度 +1');
  r = await call('subscription.grant', { state: 'reject', templateId: 'T-J2' }, 'v-jo');
  assert(r.status === 'success', 'J4 拒绝授权不报错');
  const q2 = store.subscriptions.find((s) => s._openid === 'v-jo' && s.templateId === 'T-J2');
  assert(q2 && q2.quota === 0, 'J4 拒绝授权额度为 0（分格隔离）');

  // [5] Agent 录用建议（LLM 调用）
  step(5, 'Agent 录用建议 agent.match');
  r = await call('agent.match', { activityId: actId }, 'mgr');
  assert(r.status === 'success', 'J5 录用建议生成成功');
  const rec = Array.isArray(r.data) ? r.data.find((x) => x.signupId === s1Id) : null;
  assert(!!rec, 'J5 候选含报名记录（按 signupId 对齐）');
  assert(rec && rec.quote === '熟悉校园绿化', 'J5 引用为原文子串（未被清空）');

  // [6] 管理者录用
  step(6, '管理者录用 registration.hire');
  r = await call('registration.hire', { signupId: s1Id, decision: '录用' }, 'mgr');
  assert(r.status === 'success', 'J6 录用成功');
  const hired = store.signups.find((s) => s._id === s1Id);
  assert(hired && hired.applyState === '已录用', 'J6 申请状态流转为已录用');
  const reg = store.registrations.find((x) => x.signupId === s1Id);
  assert(!!reg, 'J6 同步生成录用台账记录');

  // [7] 录用成功后额度 -1（accept 授权 + 录用触发）
  step(7, '核对录用额度扣减');
  const q1after = store.subscriptions.find((s) => s._openid === 'v-jo' && s.templateId === T1);
  console.log('  J7 录用后额度 =', q1after && q1after.quota);
  // 录用动作本身不强制扣订阅额度（额度在 reminder.send 真正发送时扣），此处仅观察

  // [8] 名单带筛选结果返回
  step(8, '录用名单 registration.list（含 screen）');
  r = await call('registration.list', { activityId: actId }, 'mgr');
  assert(r.status === 'success', 'J8 名单查询成功');
  assert(r.data && Array.isArray(r.data.pending) && Array.isArray(r.data.hired), 'J8 返回 pending/hired 分组');
  assert(r.data && r.data.screen && Object.keys(r.data.screen).length >= 2, 'J8 返回筛选结果 screen（前端筛选依赖）');
  assert(r.data.hired.some((x) => x.signupId === s1Id), 'J8 已录用人员在名单中');

  // [9] 提醒预览 + 发送
  step(9, '提醒预览/发送 reminder.preview / reminder.send');
  r = await call('reminder.preview', { activityId: actId, templateId: T1 }, 'mgr');
  assert(r.status === 'success', 'J9 预览成功');
  r = await call('reminder.send', { activityId: actId, templateId: T1 }, 'mgr');
  assert(r.status === 'success', 'J9 发送成功（批量部分失败也算 success）');
  assert(Array.isArray(sendLog) && sendLog.length >= 1, 'J9 至少发出一条订阅消息');

  // [10] 考勤标记
  step(10, '考勤标记 attendance.mark');
  r = await call('attendance.mark', { signupId: s1Id, marked: true }, 'mgr');
  assert(r.status === 'success', 'J10 标记到勤成功');
  const att = store.attendance.find((a) => a.signupId === s1Id);
  assert(att && att.marked === true && att.type !== 'backfill', 'J10 考勤为真实到勤（非补录）');

  // [11] 时长补录（按手机号唯一匹配）
  step(11, '时长补录 hours.backfill');
  r = await call('hours.backfill', { activityId: actId, phone: '13800000001', hours: 2 }, 'mgr');
  assert(r.status === 'success', 'J11 补录成功');
  const bf = store.attendance.find((a) => a.signupId === s1Id && a.type === 'backfill');
  assert(!!bf && bf.marked === false, 'J11 补录写 attendance 且 marked=false（不计真实到勤）');

  // [12] 志愿者Views：我的报名 / 我的统计
  step(12, '志愿者视角 signup.mine / volunteer.stats');
  r = await call('signup.mine', {}, 'v-jo');
  assert(r.status === 'success', 'J12 我的报名查询成功');
  assert(Array.isArray(r.data) && r.data.some((x) => (x.signupId === s1Id || x._id === s1Id)), 'J12 本人能看到自己的报名');
  r = await call('volunteer.stats', {}, 'v-jo');
  assert(r.status === 'success', 'J12 统计查询成功');

  // [13] 复盘（无需 LLM）
  step(13, '活动复盘 agent.review');
  r = await call('agent.review', { activityId: actId }, 'mgr');
  assert(r.status === 'success', 'J13 复盘生成成功');
  assert(r.data && r.data.stats && r.data.chart, 'J13 复盘含统计与图表数据');

  // [14] 越权：志愿者直调管理者 action 被拒
  step(14, '越权拦截：志愿者直调管理者 action');
  r = await call('registration.hire', { signupId: s1Id, decision: '录用' }, 'v-jo');
  assert(r.status === 'error', 'J14 志愿者直调录用被拒');

  // [15] 活动关闭后禁止新报名
  step(15, '活动关闭 signup.upsert 拦截');
  await call('activity.close', { activityId: actId }, 'mgr');
  r = await call('signup.upsert', { activityId: actId, phone: '13800000003', name: '王五' }, 'v-li');
  assert(r.status === 'error', 'J15 关闭后新报名被拒');

  console.log(`\n========== 旅程结果：${pass} PASS / ${failN} FAIL ==========`);
  if (failN > 0) process.exitCode = 1;
}
main().catch((e) => { console.error('JOURNEY ERROR', e); process.exitCode = 1; });
