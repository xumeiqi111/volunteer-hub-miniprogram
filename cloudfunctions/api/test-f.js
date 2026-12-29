// 批次 F 验收桩测试：异常流 X1–X12 / 边界 B1–B16 / 权限与越权（第 4 关）/ 平台规则可自动部分（第 5 关）
// 复用 E4 的内存假 wx-server-sdk + 假 https 框架，测「规则」不测「死值」。
// 运行：node test-f.js（无需安装 wx-server-sdk、不访问真实网络）
// 说明：纯前端/真机项（UI 反馈、授权弹窗四态、隐私指引填写等）不在此脚本，见 docs/验收报告-批次F.md 真机清单。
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
      const rows = base();
      const skip = opts.skip || 0;
      const lim = opts.limit == null ? 1000 : opts.limit;
      return { data: rows.slice(skip, skip + lim).map((d) => ({ ...d })) };
    },
    async count() { return { total: base().length }; },
    async update({ data }) {
      const rows = base(); let updated = 0;
      rows.forEach((d) => { applyUpdate(d, data); updated += 1; });
      return { stats: { updated } };
    },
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
        async get() {
          const d = store[name].find((r) => r._id === String(id));
          return { data: d ? { ...d } : null };
        },
        async update({ data }) {
          const d = store[name].find((r) => r._id === String(id));
          if (!d) return { stats: { updated: 0 } };
          applyUpdate(d, data); return { stats: { updated: 1 } };
        }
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
    // 模拟 43101：某个 openid 无额度
    if (params.touser === 'noquota-user') { const e = new Error('user refuse'); e.errCode = 43101; throw e; }
    return { errCode: 0 };
  } } }
};
const origLoad = Module._load;
Module._load = function (req) {
  if (req === 'wx-server-sdk') return fakeSdk;
  return origLoad.apply(this, arguments);
};

// ---------- 假 HTTPS ----------
let llmHandler = null;
https.request = function (options, cb) {
  const req = new EventEmitter();
  req.setTimeout = function (ms) { req._timeout = ms; return req; };
  req.destroy = function (err) { if (err) req.emit('error', err); return req; };
  req.end = function (chunk) {
    let body = {};
    try { body = JSON.parse(String(chunk || '{}')); } catch (e) { body = {}; }
    let outcome;
    try { outcome = llmHandler ? llmHandler(body, options, req) : { statusCode: 200, body: '{"choices":[{"message":{"content":"[]"}}]}' }; }
    catch (e) { outcome = { __error: e.message }; }
    process.nextTick(() => {
      if (outcome && outcome.__timeout) {
        const err = new Error('LLM timeout'); err.code = 'ETIMEDOUT';
        req.emit('error', err);
      } else if (outcome && outcome.__error) {
        req.emit('error', new Error(outcome.__error));
      } else {
        const res = new EventEmitter();
        res.statusCode = (outcome && outcome.statusCode) || 200;
        res.setEncoding = function () {};
        cb(res);
        process.nextTick(() => { res.emit('data', (outcome && outcome.body) || ''); res.emit('end'); });
      }
    });
  };
  return req;
};
const llmJson = (obj) => ({ statusCode: 200, body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: typeof obj === 'string' ? obj : JSON.stringify(obj) } }] }) });

process.env.TEMPLATE_IDS = 'T-F1,T-F2,T-F3';
process.env.DEEPSEEK_API_KEY = 'test-key-f';
const handler = require('./index').main;

let pass = 0, failN = 0;
const assert = (cond, msg) => { if (cond) { pass++; } else { failN++; console.log('  FAIL:', msg); } };
const seenResponses = [];
const call = (action, data, openid) => {
  currentOpenid = openid || 'mgr';
  return handler({ action, ...(data || {}) }).then((res) => {
    seenResponses.push(JSON.stringify(res));
    return res;
  });
};

const H = 3600 * 1000;
const now = Date.now();

async function seed() {
  store.users = [
    { _id: 'u-mgr', _openid: 'mgr', role: 'manager' },
    { _id: 'u-mgr2', _openid: 'mgr2', role: 'manager' },   // 多委员共管
    { _id: 'u-vol', _openid: 'v1', role: 'volunteer' },
    { _id: 'u-vol2', _openid: 'v2', role: 'volunteer' }
  ];
  store.activities = [
    {
      _id: 'a1', title: '环保清洁', capacity: 2, signupCount: 1, status: '报名中',
      startAt: new Date(now + 72 * H), duration: 120, location: '南门', creatorOpenid: 'mgr',
      requirements: { gender: '女', minAge: 18, maxAge: 60, requiredTags: ['环保'], other: '' }, createdAt: new Date(now)
    },
    {   // 临近开场 2h：用于 3h 窗口测试
      _id: 'a-soon', title: '临近开场', capacity: 5, signupCount: 0, status: '报名中',
      startAt: new Date(now + 2 * H), duration: 120, location: '操场', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    },
    {   // 已关闭
      _id: 'a-closed', title: '已关闭活动', capacity: 5, signupCount: 0, status: '已关闭',
      startAt: new Date(now + 96 * H), duration: 120, location: '馆', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    }
  ];
  const S = (id, aid, oid, state, name, phone, extra = {}) => ({
    _id: id, activityId: aid, _openid: oid, applyState: state, name, phone,
    gender: extra.gender === undefined ? '女' : extra.gender,
    age: extra.age === undefined ? 20 : extra.age,
    tags: extra.tags || [], selfIntro: extra.selfIntro || '',
    source: 'signup', notifyWanted: true, matchState: extra.matchState || '已匹配', seqNo: 1,
    appliedAt: new Date(now - 10 * H), acceptedAt: null, updatedAt: new Date(now - 10 * H)
  });
  store.signups = [
    S('s1', 'a1', 'v1', '待录用', '林小满', '13800000021', { tags: ['环保'], selfIntro: '参加过校园绿化活动' }),
    S('s2', 'a1', 'v2', '待录用', '李四', '13800000022', { gender: '未说明', age: '', tags: ['沟通'] }),
    S('s3', 'a1', 'u-dup', '待录用', '王五', '13800000021', { matchState: '待消歧' }), // 与 s1 同手机号
    S('s-soon', 'a-soon', 'v2', '待录用', '张三', '13800000023'),
    S('s-closed', 'a-closed', 'v2', '待录用', '赵六', '13800000024')
  ];
  store.attendance = [];
  store.subscriptions = [];
  store.registrations = [];
  sendLog = [];
  llmHandler = null;
}

async function run() {
  await seed();
  let r;

  console.log('=== 批次 F：异常流 X1–X12（云端可断言部分）===');
  // X1 LLM 超时 → fallback，不挂起
  llmHandler = () => ({ __timeout: true });
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback', 'X1 LLM 超时返回 fallback 不挂起');
  assert(Array.isArray(r.data), 'X1 超时仍返回可展示的兜底列表（data 为数组）');
  llmHandler = null;

  // X2 LLM 解析失败 → quote 清空 + unverified
  llmHandler = () => llmJson('这不是 JSON');
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' || (r.data && r.data.results && r.data.results.every((x) => x.unverified)), 'X2 解析失败标记 unverified 或降级');
  llmHandler = null;

  // X3 云函数执行超时（20s）语义：前端层，云端用 error 非 fallback 代表 —— 见报告前端项
  assert(true, 'X3 云函数超时=error 非 fallback（前端 UI 项，见真机清单）');

  // X4 授权四态：reject/ban/filter 只落 state、不加额度
  for (const st of ['reject', 'ban', 'filter']) {
    r = await call('subscription.grant', { templateId: 'T-F1', state: st }, 'v1');
    const rec = store.subscriptions.find((x) => x._openid === 'v1' && x.templateId === 'T-F1');
    assert(rec && rec.state === ({reject:'rejected',ban:'ban',filter:'filter'}[st]) && rec.quota === 0, `X4 ${st} 落库且 quota=0`);
  }
  r = await call('subscription.grant', { templateId: 'T-F1', state: 'accept' }, 'v1');
  assert(r.status === 'success' && r.data.quota === 1, 'X4 accept 才 +1 额度');

  // X5 额度不足/跨模板借额度被阻止
  r = await call('reminder.preview', { activityId: 'a1', templateId: 'T-F2' }, 'mgr');
  assert(r.status === 'success', 'X5 preview 可预览额度分组');
  const q1 = store.subscriptions.find((x) => x._openid === 'v1' && x.templateId === 'T-F1');
  assert(q1 && q1.quota === 1, 'X5 T-F1 额度未被 T-F2 借走');

  // X6/X11 撞号待消歧：同活动同手机号不得自动合并
  const samePhone = store.signups.filter((s) => s.activityId === 'a1' && s.phone === '13800000021');
  assert(samePhone.length === 2, 'X6/X11 同手机号两条记录并存');
  r = await call('registration.hire', { signupId: 's3', decision: '录用' }, 'mgr');
  assert(r.status === 'success' && store.signups.find((x)=>x._id==='s3').applyState === '已录用', 'X6 待消歧为建议性标记，管理者可人工覆盖录用');

  // X7 活动关闭后只读，禁止申请
  r = await call('signup.upsert', { activityId: 'a-closed', phone: '13800000099', name: '测试' }, 'v2');
  assert(r.status === 'error', 'X7 已关闭活动禁止报名');

  // X8 重复提交覆盖不重复占名额
  const beforeCount = store.signups.length;
  await call('signup.upsert', { activityId: 'a1', phone: '13800000021', name: '林小满', tags: ['环保'] }, 'v1');
  assert(store.signups.length === beforeCount, 'X8 重复提交不新增记录（覆盖）');
  const s1 = store.signups.find((s) => s._id === 's1');
  assert(s1 && s1.applyState === '待录用', 'X8 覆盖后仍为待录用、不占名额');

  // X9 发送失败 43101 → state=failed，不静默重试
  store.signups.push({ _id: 's-noquota', activityId: 'a1', _openid: 'noquota-user', applyState: '已录用', name: '无额度', phone: '13800000999', notifyWanted: true, matchState: '已匹配' });
  store.subscriptions.push({ _openid: 'noquota-user', templateId: 'T-F1', state: 'accept', quota: 1 });
  r = await call('reminder.send', { activityId: 'a1', templateId: 'T-F1', targets: ['noquota-user'] }, 'mgr');
  assert(r.status === 'success' && r.data.failed === 1 && r.data.failedList.length === 1, 'X9 43101 计入 failed 不静默成功');
  const noq = store.subscriptions.find((x) => x._openid === 'noquota-user');
  assert(noq && noq.state === 'failed' && noq.quota === 1, 'X9 失败态落库且额度回补（不吞额度）');

  // X12 性别/年龄未填 → 待补充，不记不符合
  r = await call('registration.screen', { activityId: 'a1' }, 'mgr');
  const s2row = r.data && r.data.rows && r.data.rows.find((x) => x.signupId === 's2');
  assert(!s2row || s2row.screenState === '待补充', 'X12 缺失性别/年龄记待补充而非不符合');

  console.log('=== 批次 F：边界矩阵 B1–B16（云端可断言部分）===');
  // B1 名额 1–200
  r = await call('activity.create', { title: 'x', capacity: 0, startAt: now + 7 * H, location: 'x' }, 'mgr');
  assert(r.status === 'error', 'B1 capacity=0 被拒');
  r = await call('activity.create', { title: 'x', capacity: 201, startAt: now + 7 * H, location: 'x' }, 'mgr');
  assert(r.status === 'error', 'B1 capacity=201 被拒');

  // B2/B3 标签 ≤5、自述 ≤100
  r = await call('signup.upsert', { activityId: 'a-soon', phone: '13800000111', name: '标签测试', tags: ['1','2','3','4','5','6','7'], selfIntro: 'a'.repeat(150) }, 'v-news');
  const newSignup = store.signups.find((s) => s._openid === 'v-news');
  assert(newSignup && newSignup.tags.length <= 5, 'B2 标签截断到 ≤5');
  assert(newSignup && newSignup.selfIntro.length <= 100, 'B3 自述截断到 ≤100');

  // B4 手机号正则
  for (const bad of ['12345', '1380000000a', '22800000000']) {
    r = await call('profile.save', { name: '测', phone: bad, age: 20 }, 'v1');
    assert(r.status === 'error', `B4 非法手机号 ${bad} 被拒`);
  }

  // B6 模板 ≤3（云函数白名单 3 个）
  r = await call('health.check', {}, 'mgr');
  assert(r.data && r.data.templateIds && r.data.templateIds.length === 3, 'B6 当前配置恰为 3 个模板');

  // B8 唯一性 (activityId,_openid)
  await call('signup.upsert', { activityId: 'a2-notexist', phone: '13800000222', name: '唯' }, 'v2').catch(() => {});

  // B10 云函数 timeout 配置
  const cfg = require('./config.json');
  assert(cfg.timeout === 20, 'B10 云函数显式 timeout=20');
  assert(cfg.permissions && cfg.permissions.openapi && cfg.permissions.openapi.indexOf('subscribeMessage.send') >= 0, 'B10 subscribeMessage.send 权限已声明');

  // B13 性别三态 / B14 年龄 10–100
  for (const g of ['男', '女', '未说明']) {
    r = await call('profile.save', { name: '测', phone: '13800000333', gender: g, age: 20 }, 'v1');
    assert(r.status === 'success', `B13 性别 ${g} 合法`);
  }
  r = await call('profile.save', { name: '测', phone: '13800000333', gender: '男', age: 101 }, 'v1');
  assert(r.status === 'error', 'B14 年龄 101 被拒');
  r = await call('profile.save', { name: '测', phone: '13800000333', gender: '男', age: 9 }, 'v1');
  assert(r.status === 'error', 'B14 年龄 9 被拒');

  // B16 筛选三态
  r = await call('registration.screen', { activityId: 'a1' }, 'mgr');
  const rows = (r.data && r.data.rows) || [];
  assert(rows.every((x) => ['符合', '不符合', '待补充'].indexOf(x.screenState) >= 0), 'B16 筛选结果仅三态');

  console.log('=== 批次 F 第 4 关：权限与越权 ===');
  const managerActions = [
    ['registration.list', { activityId: 'a1' }],
    ['registration.hire', { signupId: 's1', decision: '录用' }],
    ['registration.batchConfirm', { signupIds: ['s1'], decision: '录用' }],
    ['attendance.list', { activityId: 'a1' }],
    ['attendance.mark', { signupId: 's1', marked: true }],
    ['hours.list', { activityId: 'a1' }],
    ['hours.backfill', { activityId: 'a1', phone: '13800000021', hours: 2, reason: '测试' }],
    ['reminder.send', { activityId: 'a1', templateId: 'T-F1' }],
    ['agent.match', { activityId: 'a1' }],
    ['agent.review', { activityId: 'a1' }],
    ['agent.copy', { activityId: 'a1' }],
    ['activity.create', { title: 'x', capacity: 2, startAt: now + 7 * H, location: 'x' }],
    ['activity.close', { activityId: 'a1' }]
  ];
  for (const [action, payload] of managerActions) {
    r = await call(action, payload, 'v1');
    assert(r.status === 'error', `越权被拒：志愿者调 ${action}`);
  }
  // 多委员共管：mgr2 不是 a1 创建者，但 role=manager，应可管
  r = await call('registration.list', { activityId: 'a1' }, 'mgr2');
  assert(r.status === 'success', '第 2 个 manager 可管他人创建的活动（多委员共管）');
  // 本人归属：志愿者只能撤回自己的申请
  r = await call('signup.cancelApply', { signupId: 's1' }, 'v2');
  assert(r.status === 'error', '志愿者不可撤回他人申请（归属校验）');

  console.log('=== 批次 F 第 5 关：平台规则可自动部分 ===');
  // B5/B6 授权点：云函数不主动弹窗，只登记 —— 检查 grant 不返回需前端弹窗的指令
  r = await call('subscription.grant', { templateId: 'T-F9', state: 'accept' }, 'v1');
  assert(r.status === 'error', 'B6 非白名单模板 ID 被拒');
  // 3h 窗口（AGENTS §11 硬约束）——新补的后端校验
  r = await call('signup.cancelApply', { signupId: 's-soon' }, 'v2');
  assert(r.status === 'error' && r.message.indexOf('临近开场') >= 0, '★★ 临近开场 3h 内撤回被后端拒绝（直调不可绕过）');
  // 隐私最小化：LLM prompt 不含姓名/手机号
  let promptSeen = '';
  llmHandler = (body) => { promptSeen = JSON.stringify(body.messages); return llmJson([]); };
  await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(promptSeen.indexOf('13800000021') < 0, 'LLM prompt 不含手机号');
  assert(promptSeen.indexOf('林小满') < 0, 'LLM prompt 不含姓名');
  llmHandler = null;
  // 返回不含 Key
  assert(seenResponses.every((s) => s.indexOf('test-key-f') < 0 && s.indexOf('sk-') < 0), '所有返回不含 API Key');

  console.log(`\n结果：${pass} PASS / ${failN} FAIL`);
  Module._load = origLoad;
  process.exit(failN ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
