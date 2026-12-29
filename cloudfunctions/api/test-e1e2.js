// 批次 E1/E2 云函数桩测试：内存假 wx-server-sdk 跑真实 index.js handler
// 测「规则」不测「死值」：状态派生 / 权限 / 唯一约束 / 3h 窗口 / 名额原子 / 契约类型
// 运行：node test-e1e2.js（无需安装 wx-server-sdk 或真云环境）
const Module = require('module');

// ---------- 内存数据库 ----------
const store = { users: [], activities: [], signups: [], attendance: [], subscriptions: [] };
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
const fakeSdk = {
  init() {},
  getWXContext() { return { OPENID: currentOpenid }; },
  database() { return { collection, command: { inc, gt, in: inOp, neq: (v) => ({ __op: 'neq', v }) } }; },
  openapi: { subscribeMessage: { async send() { return { errCode: 0 }; } } }
};
const origLoad = Module._load;
Module._load = function (req) {
  if (req === 'wx-server-sdk') return fakeSdk;
  return origLoad.apply(this, arguments);
};

process.env.TEMPLATE_IDS = 'T1,T2,T3';
const handler = require('./index').main;

// ---------- 断言 ----------
let pass = 0, failN = 0;
const assert = (cond, msg) => { if (cond) { pass++; } else { failN++; console.log('  FAIL:', msg); } };
const call = (action, data, openid) => { currentOpenid = openid || 'mgr'; return handler({ action, ...(data || {}) }); };

const H = 3600 * 1000;
const now = Date.now();

async function seed() {
  store.users = [
    { _id: 'u-mgr', _openid: 'mgr', role: 'manager' },
    { _id: 'u-vol', _openid: 'vol', role: 'volunteer' }
  ];
  store.activities = [
    { _id: 'a1', title: '环保清洁', capacity: 2, signupCount: 1, status: '报名中', startAt: new Date(now + 72 * H), duration: 120, location: '南门', creatorOpenid: 'mgr', requirements: {}, createdAt: new Date(now) },
    { _id: 'a2', title: '图书馆', capacity: 2, signupCount: 2, status: '报名中', startAt: new Date(now + 48 * H), duration: 180, location: '图书馆', creatorOpenid: 'mgr', requirements: {}, createdAt: new Date(now) },
    { _id: 'a3', title: '敬老院', capacity: 30, signupCount: 0, status: '报名中', startAt: new Date(now - 80 * H), duration: 120, location: '敬老院', creatorOpenid: 'mgr', requirements: {}, createdAt: new Date(now) },
    { _id: 'a4', title: '可取消活动', capacity: 5, signupCount: 1, status: '报名中', startAt: new Date(now + 72 * H), duration: 60, location: '东门', creatorOpenid: 'mgr', requirements: {}, createdAt: new Date(now) },
    { _id: 'a5', title: '临近开场', capacity: 5, signupCount: 1, status: '报名中', startAt: new Date(now + 1 * H), duration: 60, location: '西门', creatorOpenid: 'mgr', requirements: {}, createdAt: new Date(now) }
  ];
  store.signups = [
    { _id: 's1', activityId: 'a1', _openid: 'vol', applyState: '已录用', name: '林', phone: '13800000001', notifyWanted: true, seqNo: 1, tags: [] },
    { _id: 's2', activityId: 'a1', _openid: 'other', applyState: '待录用', name: '陈', phone: '13800000002', notifyWanted: true, seqNo: 2, tags: [] },
    { _id: 's3', activityId: 'a2', _openid: 'x1', applyState: '已录用', name: '甲', phone: '13800000003', notifyWanted: true, seqNo: 1, tags: [] },
    { _id: 's4', activityId: 'a2', _openid: 'x2', applyState: '已录用', name: '乙', phone: '13800000004', notifyWanted: true, seqNo: 2, tags: [] },
    { _id: 's5', activityId: 'a4', _openid: 'vol', applyState: '已录用', name: '林', phone: '13800000001', notifyWanted: true, seqNo: 1, tags: [] },
    { _id: 's6', activityId: 'a5', _openid: 'vol', applyState: '已录用', name: '林', phone: '13800000001', notifyWanted: true, seqNo: 1, tags: [] }
  ];
  store.attendance = [
    { _id: 't1', activityId: 'a1', signupId: 's1', _openid: 'vol', marked: true, type: 'mark', markedBy: 'mgr', markedAt: new Date(now) }
  ];
}

async function run() {
  await seed();

  // ===== E1 只读 =====
  // 1. activity.list 状态派生 + 结束沉底 + startAt 必须是 number
  let r = await call('activity.list', {}, 'mgr');
  assert(r.status === 'success' && r.data.length === 5, 'list 返回 5 个活动');
  const a2v = r.data.find((a) => a.id === 'a2');
  assert(a2v && a2v.status === '已满', '已录用数达上限 → 已满');
  assert(r.data[r.data.length - 1].id === 'a3', '已结束活动沉底');
  assert(r.data.every((a) => typeof a.startAt === 'number'), '★ startAt 全部为 number（前端算术排序依赖）');
  assert(r.data.every((a) => typeof a.timeLabel === 'string' && a.timeLabel.indexOf('年') >= 0), 'timeLabel 已生成且含年份');

  // 2. 志愿者看不到已关闭（此处无关闭，数量同 5）
  r = await call('activity.list', {}, 'vol');
  assert(r.status === 'success' && r.data.length === 5, '志愿者 list 正常');

  // 3. activity.get 我的申请态
  r = await call('activity.get', { activityId: 'a1' }, 'vol');
  assert(r.status === 'success' && r.data.myApplyState === '已录用', 'get 返回本人已录用态');
  assert(r.data.mySignupId === 's1', 'get 返回本人 signupId');
  assert(typeof r.data.startAt === 'number', 'get 的 startAt 为 number');

  // 4. profile.get 新档案默认值
  r = await call('profile.get', {}, 'vol');
  assert(r.status === 'success' && r.data.name === '' && r.data.role === 'volunteer', 'profile.get 返回空档案默认值');

  // 5. profile.save 校验
  r = await call('profile.save', { name: '林晓', phone: '123', gender: '女', age: 21 }, 'vol');
  assert(r.status === 'error', '非法手机号被拒');
  r = await call('profile.save', { name: '林晓', phone: '13800138009', gender: '女', age: 21 }, 'vol');
  assert(r.status === 'success' && r.data.saved === true, '合法档案保存成功');
  r = await call('profile.get', {}, 'vol');
  assert(r.data.name === '林晓' && r.data.phone === '13800138009', 'profile.get 能读回刚保存的档案');

  // 6. volunteer.stats 双角色口径
  r = await call('volunteer.stats', {}, 'vol');
  assert(r.status === 'success' && r.data.attended === 1, '志愿者 attended=1（签到才计）');
  assert(r.data.created === 0, '志愿者 created=0');
  r = await call('volunteer.stats', {}, 'mgr');
  assert(r.data.created === 5, '管理者 created=5（本人创建数）');

  // 7. signup.attended 数量必须与 stats.attended 一致（同源）
  r = await call('signup.attended', {}, 'vol');
  assert(r.status === 'success' && r.data.length === 1, '★ 已签到列表长度 == stats.attended（同源）');
  assert(r.data[0].state === '已签到' && r.data[0].dateLabel.indexOf('年') >= 0, '已签到记录字段完整');

  // ===== E2 写 + 权限 =====
  // 8. 权限：志愿者不能 create / close
  r = await call('activity.create', { title: 'X', capacity: 5, startAt: now + 24 * H, duration: 60, location: 'Y' }, 'vol');
  assert(r.status === 'error', '志愿者创建活动被拒');
  r = await call('activity.close', { activityId: 'a1' }, 'vol');
  assert(r.status === 'error', '志愿者关闭活动被拒');

  // 9. 管理者创建活动
  r = await call('activity.create', { title: '新活动', desc: 'd', capacity: 3, startAt: now + 24 * H, duration: 90, location: '广场' }, 'mgr');
  assert(r.status === 'success' && r.data.status === '报名中', '创建活动成功且状态报名中');
  assert(typeof r.data.startAt === 'number' && r.data.id, '创建返回 id 且 startAt 为 number');
  const newId = r.data.id;

  // 10. 关闭活动 → 状态已关闭 + ended
  r = await call('activity.close', { activityId: newId }, 'mgr');
  assert(r.status === 'success' && r.data.status === '已关闭', '关闭活动成功');
  r = await call('activity.list', {}, 'mgr');
  const closed = r.data.find((a) => a.id === newId);
  assert(closed && closed.status === '已关闭' && closed.ended === true, '关闭后列表呈现已关闭且沉底态');
  r = await call('activity.list', {}, 'vol');
  assert(!r.data.find((a) => a.id === newId), '志愿者看不到已关闭活动');

  // 11. signup.upsert 新申请（新用户）+ 手机号校验 + 唯一约束
  r = await call('signup.upsert', { activityId: 'a1', phone: '123', name: '新人', gender: '男', age: 20, tags: [], selfIntro: '' }, 'newbie');
  assert(r.status === 'error', '新申请非法手机号被拒');
  const before = store.signups.length;
  r = await call('signup.upsert', { activityId: 'a1', phone: '13900139000', name: '新人', gender: '男', age: 20, tags: ['体力'], selfIntro: '能干活' }, 'newbie');
  assert(r.status === 'success' && r.data.overwritten === false, '新申请成功且 overwritten=false');
  assert(typeof r.data.seqNo === 'number' && r.data.seqNo >= 1, '返回合法 seqNo');
  assert(store.signups.length === before + 1, '新申请新增一条记录');
  const firstSignupId = r.data.signupId;
  // 重复提交 → 覆盖，不新增
  r = await call('signup.upsert', { activityId: 'a1', phone: '13900139000', name: '新人', gender: '男', age: 20, tags: ['体力', '沟通'], selfIntro: '改一下' }, 'newbie');
  assert(r.status === 'success' && r.data.overwritten === true && r.data.signupId === firstSignupId, '★ 重复提交覆盖同一条（唯一约束）');
  assert(store.signups.length === before + 1, '覆盖不新增记录');

  // 12. 覆盖已录用记录：不改变已录用状态（已录用不可重申）
  r = await call('signup.upsert', { activityId: 'a1', phone: '13800000001', name: '林', gender: '女', age: 22, tags: [], selfIntro: 'x' }, 'vol');
  assert(r.status === 'success' && r.data.overwritten === true, '已录用记录可覆盖内容');
  const s1 = store.signups.find((s) => s._id === 's1');
  assert(s1.applyState === '已录用', '★ 覆盖后已录用状态不变（不可重申）');

  // 13. 撤回申请：仅待录用；非本人被拒
  r = await call('signup.cancelApply', { signupId: 's1' }, 'vol');
  assert(r.status === 'error', '已录用记录不能撤回申请');
  r = await call('signup.cancelApply', { signupId: 's2' }, 'vol');
  assert(r.status === 'error', '非本人记录不能撤回');
  r = await call('signup.upsert', { activityId: 'a1', phone: '13911112222', name: '待撤', gender: '男', age: 20, tags: [], selfIntro: '' }, 'cancel-user');
  const cancelId = r.data.signupId;
  r = await call('signup.cancelApply', { signupId: cancelId }, 'cancel-user');
  assert(r.status === 'success' && r.data.applyState === '已撤回申请' && r.data.quotaChanged === false, '待录用可撤回且不动名额');

  // 14. 取消报名：3h 窗口 + 非本人 + 已签到
  r = await call('signup.cancelEnroll', { signupId: 's6' }, 'vol'); // a5 距开场 1h
  assert(r.status === 'error' && r.data === null, '★ 距开场 ≤3h 不可取消');
  r = await call('signup.cancelEnroll', { signupId: 's5' }, 'other');
  assert(r.status === 'error', '非本人不能取消报名');
  await call('attendance.mark', { signupId: 's1', marked: true }, 'mgr'); // E3 未实现会报错，忽略
  r = await call('signup.cancelEnroll', { signupId: 's1' }, 'vol'); // s1 有 t1 已签到
  assert(r.status === 'error', '已签到不可取消');

  // 15. 取消报名成功 + 名额原子 -1
  const a4Before = store.activities.find((a) => a._id === 'a4').signupCount;
  r = await call('signup.cancelEnroll', { signupId: 's5' }, 'vol');
  assert(r.status === 'success' && r.data.applyState === '已取消报名', '已录用可取消报名');
  const a4After = store.activities.find((a) => a._id === 'a4').signupCount;
  assert(a4After === a4Before - 1, '★ 取消报名后 signupCount 原子 -1');
  assert(r.data.status === '报名中', '释放名额后状态回报名中');

  // 16. 未知 action 仍明确报错（E4 已实现，占位清零）
  r = await call('not.exist.action', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('未实现') >= 0, '未知 action 明确报错');

  console.log(`\n结果：${pass} PASS / ${failN} FAIL`);
  Module._load = origLoad;
  process.exit(failN ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
