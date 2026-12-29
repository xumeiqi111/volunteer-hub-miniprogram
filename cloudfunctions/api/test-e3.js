// 批次 E3 云函数桩测试：内存假 wx-server-sdk 跑真实 index.js handler
// 测「规则」不测「死值」：名额上限 / 状态机 / 撞号拒绝 / 补录不计出勤 / attendance._openid 归属 / 权限
// 运行：node test-e3.js（无需安装 wx-server-sdk 或真云环境）
const Module = require('module');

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
    { _id: 'u-vol', _openid: 'v1', role: 'volunteer' }
  ];
  store.activities = [
    {
      _id: 'a1', title: '环保清洁', capacity: 5, signupCount: 4, status: '报名中',
      startAt: new Date(now + 72 * H), duration: 120, location: '南门', creatorOpenid: 'mgr',
      requirements: { gender: '女', minAge: 18, maxAge: 30, requiredTags: ['沟通'] }, createdAt: new Date(now)
    },
    {
      _id: 'a2', title: '图书馆', capacity: 1, signupCount: 1, status: '报名中',
      startAt: new Date(now + 48 * H), duration: 180, location: '图书馆', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    },
    {
      _id: 'a3', title: '敬老院', capacity: 30, signupCount: 0, status: '报名中',
      startAt: new Date(now - 80 * H), duration: 120, location: '敬老院', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    }
  ];
  const S = (id, aid, oid, state, name, phone, extra = {}) => ({
    _id: id, activityId: aid, _openid: oid, applyState: state, name, phone,
    gender: extra.gender === undefined ? '女' : extra.gender,
    age: extra.age === undefined ? 20 : extra.age,
    tags: extra.tags === undefined ? ['沟通'] : extra.tags,
    selfIntro: '', source: 'signup', notifyWanted: extra.notifyWanted !== false,
    matchState: extra.matchState || '已匹配', seqNo: 1,
    appliedAt: new Date(now - 10 * H), acceptedAt: null, updatedAt: new Date(now - 10 * H)
  });
  store.signups = [
    S('s1', 'a1', 'v1', '待录用', '甲', '13800000001'),                              // 符合要求
    S('s2', 'a1', 'v2', '待录用', '乙', '13800000002', { gender: '男' }),             // 性别不符
    S('s3', 'a1', 'v3', '待录用', '丙', '13800000003', { gender: '', age: '', tags: [] }), // 信息缺失
    S('s4', 'a1', 'v4', '已录用', '丁', '13800000004', { age: 22 }),
    S('s5', 'a2', 'v5', '已录用', '戊', '13800000005'),
    S('s6', 'a1', 'v6', '已撤回申请', '己', '13800000006'),
    S('s7', 'a1', 'v7', '已录用', '庚', '13800000007', { notifyWanted: false }),
    S('s8', 'a1', 'v8', '已录用', '辛', '13800000009'),
    S('s9', 'a1', 'v9', '已录用', '壬', '13800000009'),                              // 与 s8 撞号
    S('s10', 'a2', 'v10', '待录用', '癸', '13800000010'),                            // 活动已满
    S('s11', 'a3', 'v11', '待录用', '子', '13800000011')                             // 活动已结束
  ];
  store.subscriptions = [
    { _id: 'sub1', _openid: 'v4', templateId: 'T1', quota: 1 },
    { _id: 'sub2', _openid: 'v1', templateId: 'T1', quota: 0 }
  ];
  store.attendance = [];
}

async function run() {
  await seed();

  // ===== 1. 权限：志愿者一律拒绝 =====
  let r = await call('registration.list', { activityId: 'a1' }, 'v1');
  assert(r.status === 'error', '志愿者不能查看录用名单');
  r = await call('attendance.list', { activityId: 'a1' }, 'v1');
  assert(r.status === 'error', '志愿者不能查看考勤');
  r = await call('hours.backfill', { activityId: 'a1', phone: '13800000001', hours: 2 }, 'v1');
  assert(r.status === 'error', '志愿者不能补录时长');

  // ===== 2. registration.list 三组 + 筛选 =====
  r = await call('registration.list', { activityId: 'a1' }, 'mgr');
  const d = r.data || {};
  assert(r.status === 'success', 'registration.list 成功');
  assert((d.pending || []).length === 3, '待录用 3 人（撤回者不计）');
  assert((d.hired || []).length === 4, '已录用 4 人');
  assert((d.remindable || []).length === 1, '★ 待提醒 1 人（愿接收 + 有额度，未授权/无额度均排除）');
  assert(d.remindable[0].signupId === 's4', '待提醒命中有额度的 s4');
  assert(d.pending.every((x) => x.signupId && x.status), '分组行带 signupId 与状态文案');
  assert(d.screen.s1.state === '符合', '筛选：符合');
  assert(d.screen.s2.state === '不符合', '筛选：明确不符 → 不符合');
  assert(d.screen.s3.state === '待补充', '筛选：信息缺失 → 待补充');
  assert(d.screen.s2.reason.indexOf('性别') >= 0, '不符合原因可解释');

  // ===== 3. search 只按手机号前缀，忽略姓名 =====
  r = await call('registration.search', { activityId: 'a1', phone: '13800000001' }, 'mgr');
  assert(r.status === 'success' && r.data.length === 1 && r.data[0].signupId === 's1', '手机号精确命中 1 条');
  r = await call('registration.search', { activityId: 'a1', phone: '1380000000', name: '甲' }, 'mgr');
  assert(r.data.length >= 4 && r.data.every((x) => String(x.phone).indexOf('1380000000') === 0), '★ 前缀匹配且姓名入参被忽略');
  r = await call('registration.search', { activityId: 'a1', phone: '' }, 'mgr');
  assert(r.data.length === 0, '空关键词返回空');

  // ===== 4. screen 与 list.screen 同源 =====
  r = await call('registration.screen', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.data.s2.state === '不符合' && r.data.s3.state === '待补充', 'screen 结果与 list 一致');

  // ===== 5. 录用：占名额、状态机 =====
  r = await call('registration.hire', { signupId: 's1', decision: '录用' }, 'mgr');
  assert(r.status === 'success' && r.data.applyState === '已录用' && r.data.quotaChanged === true, '待录用 → 已录用，占名额');
  assert(r.data.signupCount === 5, '★ 名额计数以 signups 为准（4 → 5）');
  const reg1 = store.registrations.find((x) => x.signupId === 's1');
  assert(reg1 && reg1.volunteerStatus === '已录用', 'registrations 投影写入已录用');
  assert(reg1.confirmedBy === 'mgr', '确认人 = 操作人 openid');

  // 名额已满（a1 5/5）→ 再录必失败
  r = await call('registration.hire', { signupId: 's2', decision: '录用' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('名额已满') >= 0, '★ 名额满时拒绝录用');

  // 已录用不可重复录用
  r = await call('registration.hire', { signupId: 's4', decision: '录用' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('仅待录用') >= 0, '仅待录用可录用/驳回');

  // 活动已结束不可录用
  r = await call('registration.hire', { signupId: 's11', decision: '录用' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('已结束') >= 0, '★ 已结束活动不可录用');

  // decision 非法
  r = await call('registration.hire', { signupId: 's2', decision: '通过' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('decision') >= 0, 'decision 非法被拒');

  // ===== 6. 驳回：不占名额 =====
  r = await call('registration.hire', { signupId: 's3', decision: '驳回' }, 'mgr');
  assert(r.status === 'success' && r.data.applyState === '未录用' && r.data.quotaChanged === false, '驳回不占名额');
  const reg3 = store.registrations.find((x) => x.signupId === 's3');
  assert(reg3 && reg3.volunteerStatus === '未录用', 'registrations 投影写入未录用');

  // ===== 7. 取消录用：状态回退 + 名额释放 =====
  r = await call('registration.cancelHire', { signupId: 's4' }, 'mgr');
  assert(r.status === 'success' && r.data.applyState === '待录用' && r.data.quotaChanged === true, '已录用 → 待录用，释放名额');
  assert(r.data.signupCount === 4 && r.data.status === '报名中', '★ 释放后名额 4、状态回报名中');
  assert(store.activities.find((a) => a._id === 'a1').signupCount === 4, '活动计数器与 signups 同步');
  r = await call('registration.cancelHire', { signupId: 's4' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('仅已录用') >= 0, '非已录用不可取消录用');

  // ===== 8. batchConfirm：部分失败必须标 fallback =====
  r = await call('registration.batchConfirm', { signupIds: ['s1', 's2'], decision: '驳回' }, 'mgr');
  assert(r.status === 'fallback', '★ 部分失败 → fallback，不静默全成功');
  assert(r.data.count === 2 && r.data.rejected === 1 && r.data.failed.length === 1, '批量结果分类正确（1 成功 / 1 失败）');
  assert(r.data.failed[0].signupId === 's1' && r.data.failed[0].reason, '失败项带 signupId 与原因');
  // s2 驳回成功 → 回退
  r = await call('registration.revert', { signupIds: ['s2'] }, 'mgr');
  assert(r.status === 'success' && r.data.reverted === 1, '撤销回退 1 条');
  assert(store.signups.find((s) => s._id === 's2').applyState === '待录用', '回退后回到待录用');

  // ===== 9. 取消记录 =====
  r = await call('registration.cancellations', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.data.some((x) => x.signupId === 's6'), '取消记录含撤回者');
  assert(r.data.every((x) => typeof x.updatedAt === 'number'), '★ 取消记录时间戳为 number');

  // ===== 10. 考勤：名单 = 已录用，左连接标记 =====
  r = await call('attendance.list', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success', 'attendance.list 成功');
  const hiredCnt = store.signups.filter((s) => s.activityId === 'a1' && s.applyState === '已录用').length;
  assert(r.data.length === hiredCnt, '★ 考勤名单条数 == 已录用人数（左连接，无需预先建记录）');
  assert(r.data.every((x) => x.marked === false && x.time === ''), '初始未标记、无时间');
  const s7row = r.data.find((x) => x.signupId === 's7');
  assert(s7row && s7row.notifyWanted === false, '★ 带 notifyWanted（考勤页未授权计数依赖）');
  assert(s7row.tag === '沟通', 'tag 由申请技能标签派生');
  assert(r.data.every((x) => typeof x.name === 'string'), '行含姓名');

  // ===== 11. 标记到场：_openid 必须是志愿者本人 =====
  r = await call('attendance.mark', { signupId: 's1', marked: true }, 'mgr');
  assert(r.status === 'success' && r.data.marked === true, '标记到场成功');
  const att = store.attendance.find((t) => t.signupId === 's1');
  assert(att && att._openid === 'v1', '★ attendance._openid = 志愿者本人（非操作委员）');
  assert(att.markedBy === 'mgr' && att.markedAt, 'markedBy 记录操作委员、markedAt 有值');
  r = await call('attendance.list', { activityId: 'a1' }, 'mgr');
  const m1 = r.data.find((x) => x.signupId === 's1');
  assert(m1.marked === true && /^\d{2}:\d{2}$/.test(m1.time), '考勤列表回显 marked 与 HH:mm 时间');

  // 本人统计：签到才计
  currentOpenid = 'v1';
  r = await handler({ action: 'volunteer.stats' });
  assert(r.data.attended === 1, '★ 本人 attended=1（_openid 归属正确才会命中）');

  // 非已录用不可标记
  r = await call('attendance.mark', { signupId: 's4', marked: true }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('仅已录用') >= 0, '非已录用不可标记到场');

  // ===== 12. 时长补录：撞号 / 查无此人 / 非已录用 一律拒绝 =====
  r = await call('hours.backfill', { activityId: 'a1', phone: '123', hours: 2 }, 'mgr');
  assert(r.status === 'error', '非法手机号被拒');
  r = await call('hours.backfill', { activityId: 'a1', phone: '13800000001', hours: 25 }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('0–24') >= 0, '超 24 小时被拒');
  r = await call('hours.backfill', { activityId: 'a1', phone: '13999999999', hours: 2 }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('未找到') >= 0, '查无此人被拒');
  r = await call('hours.backfill', { activityId: 'a1', phone: '13800000009', hours: 2 }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('多条记录') >= 0, '★ 撞号必须先消歧，禁止补录');
  r = await call('hours.backfill', { activityId: 'a1', phone: '13800000003', hours: 2 }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('已录用') >= 0, '未录用者不可补录时长');

  // 正常补录（s7 仍为已录用；s4 已在第 7 步被取消录用）
  r = await call('hours.backfill', { activityId: 'a1', phone: '13800000007', hours: 2, reason: 'i 志愿签到失败' }, 'mgr');
  assert(r.status === 'success' && r.data.hours === 2 && r.data.id, '补录成功并返回记录 id');
  assert(typeof r.data.createdAt === 'number', '★ 补录 createdAt 为 number');
  const backfillDoc = store.attendance.find((t) => t.type === 'backfill');
  assert(backfillDoc && backfillDoc._openid === 'v7' && backfillDoc.marked === false, '★ 补录写 attendance(type=backfill) 且不算出勤');

  r = await call('hours.list', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.data.length === 1, '补录列表 1 条');
  assert(r.data[0].name === '庚' && r.data[0].hours === 2 && typeof r.data[0].createdAt === 'number', '补录列表字段完整');

  // 补录不污染出勤统计（v7 只有补录、无签到）
  currentOpenid = 'v7';
  r = await handler({ action: 'volunteer.stats' });
  assert(r.data.attended === 0, '★ 补录时长不计入出勤（时长 ≠ 考勤）');

  // 补录不进考勤看板
  r = await call('attendance.list', { activityId: 'a1' }, 'mgr');
  assert(r.data.length === hiredCnt, '★ 补录记录不重复出现在考勤名单');

  // ===== 13. 未知 action 明确报错（E4 已实现，占位清零）=====
  r = await call('not.exist.action', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('未实现') >= 0, '未知 action 明确报错（不静默成功）');

  console.log(`\n结果：${pass} PASS / ${failN} FAIL`);
  Module._load = origLoad;
  process.exit(failN ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
