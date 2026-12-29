// cloudfunctions/api/index.js —— 单入口云函数（event.action 分发）
// 批次 D：订阅消息真链路（subscription.grant / reminder.preview / reminder.send）
// 批次 E1/E2：活动域 · 档案域 · 申请域（只读 + 写）共 13 个 action
// 批次 E3：录用确认 / 到勤标记 / 志愿时长补录 共 12 个 action
// 批次 E4：Agent（agent.match / diff / review / copy）与 health.llm（DeepSeek LLM，8s 超时 + 降级兜底）
//
// 硬约束（AGENTS.md + spec v1.7 §5.4）：
//   · openid 一律取登录态（cloud.getWXContext），禁止前端传入
//   · role 一律查 users 集合，禁止信任前端 role / 前端角色切换仅 mock 生效
//   · 活动级写操作走 assertManager（单组织多委员共管，不校验创建者归属）
//   · 申请写操作只校验本人归属（assertSelf），不校验 role —— 与 mock 行为一致，委员本人也可报名
//   · 额度按 (openid, templateId) 分格；云函数 timeout 20s；无跨请求全局状态
//   · ★ 契约①：返回的 startAt / appliedAt / acceptedAt / createdAt 一律为毫秒时间戳 number
//     （前端 activity-list 对 startAt 做算术排序 `y.startAt - x.startAt`；返回 Date/ISO 字符串会变 NaN、列表乱序）
//   · ★ 契约②：活动对象返回 id（= _id）与 _id 双字段；申请记录返回 signupId（= _id）与 _id
//   · ★ 时区：云函数运行在 UTC，日期展示必须显式 +8 后用 getUTC*，否则时间整体差 8 小时
const cloud = require('wx-server-sdk');
const https = require('https');
const { URL } = require('url');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const HOUR = 60 * 60 * 1000;
const TZ = 8 * HOUR; // Asia/Shanghai

// 模板 ID：优先云函数环境变量，回退占位值；必须与前端 services/config.js 的 TEMPLATE_IDS 同步
const TEMPLATE_IDS = (process.env.TEMPLATE_IDS || 'TEMPLATE_ID_1,TEMPLATE_ID_2,TEMPLATE_ID_3')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MINIPROGRAM_STATE = process.env.MINIPROGRAM_STATE || 'developer';
const REMINDER_PAGE = 'pages/volunteer/my-signups/my-signups';

const APPLY = { PENDING: '待录用', HIRED: '已录用', REJECTED: '未录用', WITHDRAWN: '已撤回申请', CANCELLED: '已取消报名' };
const ACTIVE_STATES = [APPLY.PENDING, APPLY.HIRED];
const VALID_AUTH_STATE = ['accept', 'reject', 'ban', 'filter'];

// ---------- 三态返回 ----------
const ok = (data, node, ms) => ({ status: 'success', data, message: '', node_name: node, latency_ms: Date.now() - ms });
const fail = (message, node, ms, status = 'error') => ({ status, data: null, message, node_name: node, latency_ms: Date.now() - ms });
// 降级：data 仍返回兜底结果（不是 null），前端据此展示降级横幅 + 结果
const fallback = (data, message, node, ms) => ({ status: 'fallback', data, message, node_name: node, latency_ms: Date.now() - ms });
const log = (action, status, ms, extra) => console.log(JSON.stringify({
  action, status, latency_ms: Date.now() - ms, node_name: action, ...(extra || {})
}));

// ---------- 基础工具 ----------
function getOpenid() {
  const ctx = cloud.getWXContext();
  const openid = ctx && ctx.OPENID;
  if (!openid) throw new Error('无法获取登录态 openid');
  return openid;
}

// 任意日期输入（Date / 毫秒 / ISO 字符串）→ 毫秒时间戳；非法返回 0
const toNum = (v) => {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
};

// 分页取全量（云函数端单次 get 上限 100/1000，统一按 100 分页，最多 max 条）
async function getAll(name, where, max = 2000) {
  const out = [];
  const pageSize = 100;
  for (let skip = 0; skip < max; skip += pageSize) {
    let q = db.collection(name);
    if (where) q = q.where(where);
    const r = await q.skip(skip).limit(pageSize).get();
    const rows = (r && r.data) || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

async function getDoc(name, id) {
  if (!id) return null;
  try {
    const r = await db.collection(name).doc(String(id)).get();
    return r && r.data ? r.data : null;
  } catch (e) { return null; }
}

async function updateDoc(name, id, data) {
  try {
    const r = await db.collection(name).doc(String(id)).update({ data });
    return r && r.stats ? Number(r.stats.updated || 0) : 0;
  } catch (e) { return 0; }
}

async function getUser(openid) {
  const r = await db.collection('users').where({ _openid: openid }).limit(1).get();
  return r && r.data && r.data.length ? r.data[0] : null;
}
async function roleOf(openid) {
  const u = await getUser(openid);
  return u && u.role === 'manager' ? 'manager' : 'volunteer';
}
// 新用户首次进入时落一条默认 volunteer 记录（云函数 add 不自动带 _openid，必须显式写）
async function ensureUser(openid) {
  let u = await getUser(openid);
  if (!u) {
    const now = Date.now();
    const doc = { _openid: openid, role: 'volunteer', createdAt: new Date(now) };
    const r = await db.collection('users').add({ data: doc });
    u = { ...doc, _id: r._id };
  }
  return u;
}

// 单组织多委员共管：任一 role=manager 均可管全部活动；不校验创建者归属
async function assertManager(openid) {
  return (await roleOf(openid)) === 'manager';
}

// ---------- 日期展示（显式 +8，用 getUTC* 保证任何运行时时区都正确）----------
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad2 = (n) => String(n).padStart(2, '0');
function timeRangeOf(startNum, durMin) {
  const s = new Date(startNum + TZ);
  const e = new Date(startNum + Number(durMin || 0) * 60000 + TZ);
  return `${pad2(s.getUTCHours())}:${pad2(s.getUTCMinutes())}–${pad2(e.getUTCHours())}:${pad2(e.getUTCMinutes())}`;
}
function dateLabelOf(startNum) {
  const d = new Date(startNum + TZ);
  return `${d.getUTCFullYear()}年${pad2(d.getUTCMonth() + 1)}月${pad2(d.getUTCDate())}日 ${WEEK[d.getUTCDay()]}`;
}
const timeLabelOf = (startNum, dur) => `${dateLabelOf(startNum)} ${timeRangeOf(startNum, dur)}`;

// ---------- 活动派生（与 mock 的 recalc / viewOf 逐字段对齐）----------
function endAtOf(a) {
  return toNum(a.startAt) + Number(a.duration || 0) * 60 * 1000 + 48 * HOUR;
}
// 状态优先级：已关闭 > 已结束 > 已满 > 报名中
function statusOf(a, hiredCount, nowTs) {
  if (a.status === '已关闭') return '已关闭';
  if (nowTs >= endAtOf(a)) return '已结束';
  if (hiredCount >= Number(a.capacity || 0)) return '已满';
  return '报名中';
}
function displayStateOf(status, mine) {
  if (mine && ACTIVE_STATES.indexOf(mine.applyState) >= 0) return mine.applyState;
  if (mine && mine.applyState === APPLY.CANCELLED && status === '报名中') return '待接龙';
  if (mine && [APPLY.REJECTED, APPLY.WITHDRAWN].indexOf(mine.applyState) >= 0) return mine.applyState;
  if (status !== '报名中') return status;
  return '待接龙';
}

// 一次性聚合：课设规模（<2000 条）下全量取回内存聚合，避免 N+1 查询
async function loadAggregates() {
  const signups = await getAll('signups');
  const attendance = await getAll('attendance');
  const hiredBy = {}, appliedBy = {}, attendedBy = {}, mineBy = {};
  for (const s of signups) {
    const aid = s.activityId;
    if (ACTIVE_STATES.indexOf(s.applyState) >= 0) appliedBy[aid] = (appliedBy[aid] || 0) + 1;
    if (s.applyState === APPLY.HIRED) hiredBy[aid] = (hiredBy[aid] || 0) + 1;
    mineBy[`${aid}|${s._openid}`] = s;
  }
  for (const t of attendance) {
    if (t.marked && t.type !== 'backfill') attendedBy[t.activityId] = (attendedBy[t.activityId] || 0) + 1;
  }
  return { signups, attendance, hiredBy, appliedBy, attendedBy, mineBy };
}

function viewOf(a, openid, agg, nowTs) {
  const aid = a._id;
  const hired = agg.hiredBy[aid] || 0;
  const applied = agg.appliedBy[aid] || 0;
  const attended = agg.attendedBy[aid] || 0;
  const status = statusOf(a, hired, nowTs);
  const mine = agg.mineBy[`${aid}|${openid}`] || null;
  const startNum = toNum(a.startAt);
  const dur = Number(a.duration || 0);
  return {
    id: aid, _id: aid,
    title: a.title || '', desc: a.desc || '',
    creatorOpenid: a.creatorOpenid || '',
    capacity: Number(a.capacity || 0),
    status,
    startAt: startNum,
    duration: dur,
    location: a.location || '',
    requirements: a.requirements || {},
    createdAt: toNum(a.createdAt),
    signupCount: hired,
    appliedCount: applied,
    attendedCount: attended,
    endAt: startNum + dur * 60000 + 48 * HOUR,
    timeLabel: timeLabelOf(startNum, dur),
    dateLabel: dateLabelOf(startNum),
    timeRangeLabel: timeRangeOf(startNum, dur),
    locationLabel: a.location || '地点待公布',
    myApplyState: displayStateOf(status, mine),
    mySignupId: mine ? mine._id : '',
    ended: status === '已结束' || status === '已关闭'
  };
}

// =====================================================================
// E1 · 只读：活动列表 / 详情、档案读写、统计、申请列表
// =====================================================================

async function activityList(openid, payload, ms) {
  if (payload.simulateEmpty === true) return ok([], 'activity.list', ms);
  const role = await roleOf(openid);
  const acts = await getAll('activities');
  const agg = await loadAggregates();
  const nowTs = Date.now();
  let list = acts.map((a) => viewOf(a, openid, agg, nowTs));
  if (role !== 'manager') list = list.filter((a) => a.status !== '已关闭');
  // 结束态沉底（与 mock 一致；组内排序交给前端 activity-list）
  list.sort((a, b) => (a.ended ? 1 : 0) - (b.ended ? 1 : 0));
  return ok(list, 'activity.list', ms);
}

async function activityGet(openid, payload, ms) {
  const id = String(payload.id || payload.activityId || '');
  if (!id) return fail('缺少活动 ID', 'activity.get', ms);
  const a = await getDoc('activities', id);
  if (!a) return fail('活动不存在', 'activity.get', ms);
  const agg = await loadAggregates();
  const view = viewOf(a, openid, agg, Date.now());
  const mine = agg.mineBy[`${id}|${openid}`] || null;
  return ok({ ...view, mySignup: mine ? withSignupId(mine) : null, displayState: view.myApplyState }, 'activity.get', ms);
}

async function profileGet(openid, payload, ms) {
  const u = await ensureUser(openid);
  return ok({
    name: u.name || '',
    phone: u.phone || '',
    gender: u.gender || '未说明',
    age: (u.age === 0 || u.age) ? Number(u.age) : '',
    tags: Array.isArray(u.tags) ? u.tags : [],
    selfIntro: u.selfIntro || '',
    role: u.role === 'manager' ? 'manager' : 'volunteer',
    updatedAt: toNum(u.profileUpdatedAt) || ''
  }, 'profile.get', ms);
}

async function profileSave(openid, payload, ms) {
  // 仅按登录态 openid 写本人，禁止代他人（payload 里的 openid 一律忽略）
  const name = String(payload.name || '').trim();
  const phone = String(payload.phone || '').trim();
  const gender = String(payload.gender || '未说明');
  const ageNum = Number(payload.age);
  if (!name || name.length > 20) return fail('姓名必填且不超过 20 字', 'profile.save', ms);
  if (!/^1[3-9]\d{9}$/.test(phone)) return fail('请填写正确的 11 位手机号', 'profile.save', ms);
  if (['男', '女', '未说明'].indexOf(gender) < 0) return fail('性别取值非法', 'profile.save', ms);
  if (!Number.isInteger(ageNum) || ageNum < 10 || ageNum > 100) return fail('年龄需为 10–100 的整数', 'profile.save', ms);
  const tags = Array.isArray(payload.tags) ? payload.tags.slice(0, 5) : [];
  const selfIntro = String(payload.selfIntro || '').slice(0, 100);

  const now = Date.now();
  const u = await ensureUser(openid);
  await updateDoc('users', u._id, {
    name, phone, gender, age: ageNum, tags, selfIntro,
    bindState: '已绑定', profileUpdatedAt: new Date(now), updatedAt: new Date(now)
  });
  return ok({
    saved: true,
    profile: { name, phone, gender, age: ageNum, tags, selfIntro, updatedAt: now }
  }, 'profile.save', ms);
}

async function volunteerStats(openid, payload, ms) {
  const total = (await db.collection('attendance').where({ _openid: openid, marked: true }).count()).total;
  const backfill = (await db.collection('attendance').where({ _openid: openid, marked: true, type: 'backfill' }).count()).total;
  const attended = Math.max(0, total - backfill);
  const created = (await db.collection('activities').where({ creatorOpenid: openid }).count()).total;
  return ok({ openid, attended, created }, 'volunteer.stats', ms);
}

const SIGNUP_TEXT = (s) => (s === APPLY.PENDING ? '待录用' : (s === APPLY.HIRED ? '已录用' : s));
// 申请记录出口统一：补 signupId（= _id）、状态文案，并把 Date 字段归一到毫秒时间戳
const withSignupId = (s) => ({
  ...s,
  signupId: s._id,
  status: SIGNUP_TEXT(s.applyState),
  appliedAt: toNum(s.appliedAt),
  acceptedAt: s.acceptedAt ? toNum(s.acceptedAt) : null,
  updatedAt: toNum(s.updatedAt)
});

async function signupList(openid, payload, ms) {
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'signup.list', ms);
  const rows = await getAll('signups', { activityId });
  return ok(rows.map(withSignupId), 'signup.list', ms);
}

async function signupMine(openid, payload, ms) {
  const rows = await getAll('signups', { _openid: openid });
  return ok(rows.filter((s) => ACTIVE_STATES.indexOf(s.applyState) >= 0).map(withSignupId), 'signup.mine', ms);
}

async function signupAttended(openid, payload, ms) {
  // 本人已签到历史：数量必须等于 volunteer.stats.attended（同源 attendance.marked 且非补录）
  const rows = await getAll('attendance', { _openid: openid, marked: true });
  const real = rows.filter((t) => t.type !== 'backfill');
  const acts = await getAll('activities');
  const actMap = {};
  acts.forEach((a) => { actMap[a._id] = a; });
  const list = real.map((t) => {
    const a = actMap[t.activityId] || {};
    const startNum = toNum(a.startAt);
    return {
      signupId: t.signupId || '',
      activityId: t.activityId,
      title: a.title || '历史志愿活动',
      location: a.location || '地点待公布',
      dateLabel: startNum ? dateLabelOf(startNum) : '',
      hours: Math.max(1, Math.round(Number(a.duration || 120) / 60)),
      state: '已签到'
    };
  });
  return ok(list, 'signup.attended', ms);
}

// =====================================================================
// E2 · 写：创建/关闭活动、提交/覆盖申请、撤回、取消报名
// =====================================================================

async function activityCreate(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可创建活动', 'activity.create', ms);
  const title = String(payload.title || '').trim();
  const capacity = Number(payload.capacity);
  const startAt = Number(payload.startAt);
  const duration = Number(payload.duration);
  const location = String(payload.location || '').trim();
  if (!title || title.length > 40) return fail('活动名称必填且不超过 40 字', 'activity.create', ms);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 200) return fail('名额需为 1–200 的整数', 'activity.create', ms);
  if (!startAt || Number.isNaN(startAt)) return fail('集合时间无效', 'activity.create', ms);
  if (!Number.isInteger(duration) || duration < 10 || duration > 1440) return fail('时长需为 10–1440 分钟', 'activity.create', ms);
  if (!location || location.length > 50) return fail('集合地点必填且不超过 50 字', 'activity.create', ms);

  const now = Date.now();
  const doc = {
    title,
    desc: String(payload.desc || '').slice(0, 500),
    creatorOpenid: openid,
    capacity,
    signupCount: 0,
    status: '报名中',
    startAt: new Date(startAt),
    duration,
    location,
    requirements: payload.requirements || {},
    createdAt: new Date(now)
  };
  const r = await db.collection('activities').add({ data: doc });
  const a = { ...doc, _id: r._id };
  const agg = await loadAggregates();
  return ok(viewOf(a, openid, agg, now), 'activity.create', ms);
}

async function activityClose(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可关闭活动', 'activity.close', ms);
  const id = String(payload.activityId || '');
  if (!id) return fail('缺少 activityId', 'activity.close', ms);
  const a = await getDoc('activities', id);
  if (!a) return fail('活动不存在', 'activity.close', ms);
  await updateDoc('activities', id, { status: '已关闭', updatedAt: new Date() });
  return ok({ activityId: id, status: '已关闭' }, 'activity.close', ms);
}

async function signupUpsert(openid, payload, ms) {
  // 成功页「仅更新通知意愿」分支（不改报名内容）
  if (payload.onlyNotify === true && payload.signupId) {
    const own = await getDoc('signups', payload.signupId);
    if (!own || own._openid !== openid) return fail('申请记录不存在或非本人', 'signup.upsert', ms);
    await updateDoc('signups', String(payload.signupId), { notifyWanted: !!payload.notifyWanted, updatedAt: new Date() });
    return ok({ signupId: String(payload.signupId), notifyWanted: !!payload.notifyWanted }, 'signup.upsert', ms);
  }

  const phone = String(payload.phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) return fail('请填写正确的 11 位手机号', 'signup.upsert', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少 activityId', 'signup.upsert', ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', 'signup.upsert', ms);

  const hiredCnt = (await db.collection('signups').where({ activityId, applyState: APPLY.HIRED }).count()).total;
  const status = statusOf(a, hiredCnt, Date.now());
  const now = Date.now();

  const existRes = await db.collection('signups').where({ activityId, _openid: openid }).limit(1).get();
  const exist = existRes && existRes.data && existRes.data.length ? existRes.data[0] : null;

  // X7 只读闸：无论首次申请还是重复覆盖，活动非「报名中」一律拒绝（前端置灰不可作为唯一防线）
  if (status !== '报名中') return fail('当前活动不可申请', 'signup.upsert', ms);

  if (exist) {
    const terminal = [APPLY.REJECTED, APPLY.WITHDRAWN, APPLY.CANCELLED].indexOf(exist.applyState) >= 0;
    if (terminal && status !== '报名中') return fail('当前活动不可再申请', 'signup.upsert', ms);
    const patch = {
      name: String(payload.name || '').slice(0, 20),
      phone,
      gender: String(payload.gender || '未说明'),
      age: Number(payload.age),
      tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 5) : [],
      selfIntro: String(payload.selfIntro || '').slice(0, 100),
      source: payload.source || 'signup',
      updatedAt: new Date(now)
    };
    // 终态或待录用 → 重申回到待录用（已录用不可重申，保持不变）
    if (terminal || exist.applyState === APPLY.PENDING) {
      patch.applyState = APPLY.PENDING;
      patch.cancelType = null;
      patch.acceptedAt = null;
    }
    await updateDoc('signups', exist._id, patch);
    return ok({ signupId: exist._id, seqNo: Number(exist.seqNo || 0), overwritten: true }, 'signup.upsert', ms);
  }

  if (status !== '报名中') return fail('当前活动不可申请', 'signup.upsert', ms);
  const appliedCnt = (await db.collection('signups')
    .where({ activityId, applyState: _.in(ACTIVE_STATES) }).count()).total;
  const seqNo = appliedCnt + 1;
  const doc = {
    activityId,
    _openid: openid,
    phone,
    name: String(payload.name || '').slice(0, 20),
    gender: String(payload.gender || '未说明'),
    age: Number(payload.age),
    tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 5) : [],
    selfIntro: String(payload.selfIntro || '').slice(0, 100),
    source: payload.source || 'signup',
    applyState: APPLY.PENDING,
    seqNo,
    appliedAt: new Date(now),
    acceptedAt: null,
    notifyWanted: payload.notifyWanted !== false,
    cancelType: null,
    matchState: '已匹配',
    updatedAt: new Date(now)
  };
  const r = await db.collection('signups').add({ data: doc });
  return ok({ signupId: r._id, seqNo, overwritten: false }, 'signup.upsert', ms);
}

async function signupCancelApply(openid, payload, ms) {
  const signupId = String(payload.signupId || '');
  if (!signupId) return fail('缺少 signupId', 'signup.cancelApply', ms);
  const s = await getDoc('signups', signupId);
  if (!s || s._openid !== openid) return fail('申请记录不存在或非本人', 'signup.cancelApply', ms);
  if (s.applyState !== APPLY.PENDING) return fail('仅待录用申请可撤回', 'signup.cancelApply', ms);
  // 与 cancelEnroll 同一 3 小时窗口：前端置灰不能代替后端校验（AGENTS §11 自检项）
  const a = await getDoc('activities', s.activityId);
  if (a && toNum(a.startAt) - Date.now() <= 3 * HOUR) {
    return fail('临近开场不可撤回', 'signup.cancelApply', ms);
  }
  await updateDoc('signups', signupId, { applyState: APPLY.WITHDRAWN, cancelType: '撤回申请', updatedAt: new Date() });
  return ok({ signupId, applyState: APPLY.WITHDRAWN, quotaChanged: false }, 'signup.cancelApply', ms);
}

async function signupCancelEnroll(openid, payload, ms) {
  const signupId = String(payload.signupId || '');
  if (!signupId) return fail('缺少 signupId', 'signup.cancelEnroll', ms);
  const s = await getDoc('signups', signupId);
  if (!s || s._openid !== openid) return fail('报名记录不存在或非本人', 'signup.cancelEnroll', ms);
  if (s.applyState !== APPLY.HIRED) return fail('仅已录用报名可取消', 'signup.cancelEnroll', ms);

  const a = await getDoc('activities', s.activityId);
  if (!a) return fail('活动不存在', 'signup.cancelEnroll', ms);
  const nowTs = Date.now();
  const hiredCnt = (await db.collection('signups').where({ activityId: s.activityId, applyState: APPLY.HIRED }).count()).total;
  const status = statusOf(a, hiredCnt, nowTs);
  if (status === '已结束' || status === '已关闭') return fail('活动已结束，不可取消', 'signup.cancelEnroll', ms);
  if (toNum(a.startAt) - nowTs <= 3 * HOUR) return fail('临近开场不可取消', 'signup.cancelEnroll', ms);
  const marked = (await db.collection('attendance').where({ signupId, marked: true }).count()).total;
  if (marked > 0) return fail('已签到不可取消', 'signup.cancelEnroll', ms);

  await updateDoc('signups', signupId, { applyState: APPLY.CANCELLED, cancelType: '取消报名', updatedAt: new Date() });
  // 名额 -1：带 signupCount>0 条件，防止并发扣成负数（原子）
  await db.collection('activities')
    .where({ _id: s.activityId, signupCount: _.gt(0) })
    .update({ data: { signupCount: _.inc(-1), updatedAt: new Date() } });

  const afterCnt = (await db.collection('signups').where({ activityId: s.activityId, applyState: APPLY.HIRED }).count()).total;
  const a2 = { ...a, signupCount: afterCnt };
  return ok({
    signupId, applyState: APPLY.CANCELLED,
    signupCount: afterCnt, status: statusOf(a2, afterCnt, Date.now()), quotaChanged: true
  }, 'signup.cancelEnroll', ms);
}

// =====================================================================
// 批次 D · 订阅额度与提醒（保持原实现不变）
// =====================================================================
async function quotaOf(openid, templateId) {
  const r = await db.collection('subscriptions').where({ _openid: openid, templateId }).limit(1).get();
  return r.data && r.data.length ? Number(r.data[0].quota || 0) : 0;
}

async function subscriptionGrant(openid, payload, ms) {
  const state = String(payload.state || 'reject');
  const templateId = String(payload.templateId || '');
  if (VALID_AUTH_STATE.indexOf(state) < 0) return fail('非法的授权状态', 'subscription.grant', ms);
  if (TEMPLATE_IDS.indexOf(templateId) < 0) return fail('模板 ID 不在白名单内', 'subscription.grant', ms);

  const stateMap = { accept: 'granted', reject: 'rejected', ban: 'ban', filter: 'filter' };
  const dbState = stateMap[state];
  const where = { _openid: openid, templateId };
  const r = await db.collection('subscriptions').where(where).limit(1).get();
  const now = Date.now();
  let quota;
  if (r.data && r.data.length) {
    quota = state === 'accept' ? _.inc(1) : 0;
    await db.collection('subscriptions').doc(r.data[0]._id).update({
      data: { quota, state: dbState, updatedAt: now }
    });
  } else {
    quota = state === 'accept' ? 1 : 0;
    await db.collection('subscriptions').add({
      data: { ...where, quota, state: dbState, createdAt: now, updatedAt: now }
    });
  }
  const finalQuota = state === 'accept' ? (await quotaOf(openid, templateId)) : 0;
  return ok({ granted: state === 'accept', quota: finalQuota, templateId, state }, 'subscription.grant', ms);
}

async function sendablePool(activityId, templateId) {
  const r = await db.collection('signups')
    .where({ activityId: String(activityId), applyState: APPLY.HIRED })
    .get();
  const list = r.data || [];
  const sendable = [], manual = [];
  for (const s of list) {
    const row = { name: s.name, phone: s.phone, _openid: s._openid };
    if (s.notifyWanted && (await quotaOf(s._openid, templateId)) > 0) {
      sendable.push(row);
    } else {
      manual.push({ ...row, reason: s.notifyWanted ? '额度不足' : '未选择接收通知' });
    }
  }
  return { sendable, manual };
}

async function reminderPreview(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无管理权限', 'reminder.preview', ms);
  const templateId = String(payload.templateId || TEMPLATE_IDS[0] || '');
  const { sendable, manual } = await sendablePool(payload.activityId, templateId);
  return ok({
    sendable: sendable.length,
    manual: manual.length,
    sendableList: sendable.map((s) => ({ name: s.name, phone: s.phone })),
    manualList: manual.map((s) => ({ name: s.name, phone: s.phone, reason: s.reason }))
  }, 'reminder.preview', ms);
}

async function reminderSend(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无管理权限', 'reminder.send', ms);
  const templateId = String(payload.templateId || TEMPLATE_IDS[0] || '');
  if (TEMPLATE_IDS.indexOf(templateId) < 0) return fail('模板 ID 不在白名单内', 'reminder.send', ms);
  const { sendable } = await sendablePool(payload.activityId, templateId);
  let sent = 0, failed = 0;
  const failedList = [];
  for (const s of sendable) {
    try {
      // 发送成功即原子扣额度（quota>0 才扣，防并发扣成负数）
      const dec = await db.collection('subscriptions')
        .where({ _openid: s._openid, templateId, quota: _.gt(0) })
        .update({ data: { quota: _.inc(-1), state: 'sent', updatedAt: Date.now() } });
      if (!dec.stats || !dec.stats.updated) throw new Error('额度已被占用');
      await cloud.openapi.subscribeMessage.send({
        touser: s._openid,
        templateId,
        page: payload.page || REMINDER_PAGE,
        data: payload.templateData || {},
        miniprogramState: MINIPROGRAM_STATE
      });
      sent += 1;
    } catch (e) {
      failed += 1;
      failedList.push({ name: s.name, phone: s.phone, reason: e.errCode === 43101 ? '用户已拒收' : '发送失败' });
      // 43101 等失败：不静默重试，额度回补并置 failed，转人工
      await db.collection('subscriptions')
        .where({ _openid: s._openid, templateId })
        .update({ data: { quota: _.inc(1), state: 'failed', updatedAt: Date.now() } });
    }
  }
  return ok({ sent, failed, failedList, manual: 0 }, 'reminder.send', ms);
}

// =====================================================================
// E3 · 录用确认 / 到勤标记 / 志愿时长补录（12 个 action）
// 契约与 services/mock.js 逐字段对齐；集合：signups / registrations / attendance
//   · registrations 是 signups 的投影集合（volunteerStatus / matchState / confirmedBy），
//     写入为 best-effort：集合不存在不影响主流程（主键与状态仍以 signups 为准）
//   · 补录时长写入 attendance 且 type='backfill'（不新建集合）——
//     E1 的 volunteer.stats 与 signup.attended 已按该口径排除补录，保证「时长 ≠ 出勤」
//   · attendance._openid 必须写「志愿者本人 openid」，否则本人历史签到查不到
// =====================================================================

// 与 mock screenOne 逐字段一致：信息缺失=待补充，明确不符=不符合
function screenOne(row, requirement = {}) {
  const reasons = [];
  let pending = false;
  const gender = requirement.gender || '不限';
  if (gender !== '不限') {
    if (!row.gender || row.gender === '未说明') { pending = true; reasons.push('性别未填'); }
    else if (row.gender !== gender) reasons.push(`性别要求 ${gender}`);
  }
  const min = Number(requirement.minAge);
  const max = Number(requirement.maxAge);
  const hasAgeRule = (requirement.minAge !== '' && requirement.minAge != null && !Number.isNaN(min)) ||
    (requirement.maxAge !== '' && requirement.maxAge != null && !Number.isNaN(max));
  if (hasAgeRule) {
    const age = Number(row.age);
    if (row.age === '' || row.age == null || Number.isNaN(age)) { pending = true; reasons.push('年龄未填'); }
    else {
      if (!Number.isNaN(min) && age < min) reasons.push(`年龄需 ≥${min}`);
      if (!Number.isNaN(max) && age > max) reasons.push(`年龄需 ≤${max}`);
    }
  }
  const needTags = requirement.requiredTags || [];
  if (needTags.length) {
    const own = row.tags || [];
    if (!own.length) { pending = true; reasons.push('技能标签未填'); }
    else if (!needTags.some((t) => own.indexOf(t) >= 0)) reasons.push(`需技能：${needTags.join('/')}`);
  }
  const state = !reasons.length ? '符合' : (pending ? '待补充' : '不符合');
  return { eligible: state === '符合', state, reason: reasons.join('；') || '符合活动要求' };
}

const hhmmOf = (ts) => {
  const d = new Date(Number(ts) + TZ);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
};

// registrations 投影：best-effort，失败不阻断录用主流程
async function syncRegistration(signup, volunteerStatus, managerOpenid) {
  try {
    const signupId = signup._id;
    const now = new Date();
    const patch = {
      activityId: signup.activityId,
      signupId,
      phone: signup.phone || '',
      name: signup.name || '',
      volunteerStatus,
      matchState: signup.matchState === '待消歧' ? '待消歧' : '已匹配',
      source: signup.source || 'signup',
      confirmedBy: managerOpenid,
      confirmedAt: now,
      updatedAt: now
    };
    const r = await db.collection('registrations').where({ signupId }).limit(1).get();
    if (r.data && r.data.length) await updateDoc('registrations', r.data[0]._id, patch);
    else await db.collection('registrations').add({ data: { ...patch, _openid: signup._openid || '' } });
  } catch (e) {
    console.warn('[syncRegistration] 投影写入失败（需在控制台建 registrations 集合）:', e.message);
  }
}

// 名额计数以 signups 为准（反范式计数器只做同步，避免历史漂移导致误判）
async function syncActivityCount(activityId) {
  const hired = (await db.collection('signups').where({ activityId, applyState: APPLY.HIRED }).count()).total;
  await updateDoc('activities', activityId, { signupCount: hired, updatedAt: new Date() });
  return hired;
}

async function registrationList(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可查看录用名单', 'registration.list', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'registration.list', ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', 'registration.list', ms);

  const rows = (await getAll('signups', { activityId })).map(withSignupId);
  const pending = rows.filter((r) => r.applyState === APPLY.PENDING);
  const hired = rows.filter((r) => r.applyState === APPLY.HIRED);

  // 额度一次性取回后在内存索引，避免逐人查询（N+1）
  const subs = await getAll('subscriptions');
  const quotaMap = {};
  subs.forEach((s) => { quotaMap[`${s._openid}|${s.templateId}`] = Number(s.quota || 0); });
  const hasQuota = (oid) => TEMPLATE_IDS.some((t) => (quotaMap[`${oid}|${t}`] || 0) > 0);
  const remindable = hired.filter((r) => r.notifyWanted && hasQuota(r._openid));

  const screen = {};
  rows.forEach((r) => { screen[r.signupId] = screenOne(r, a.requirements || {}); });
  return ok({ pending, hired, remindable, screen }, 'registration.list', ms);
}

// 单条录用/驳回（batchConfirm 复用，避免递归进 handler 重复鉴权）
async function hireOne(signupId, decision, managerOpenid) {
  const s = await getDoc('signups', signupId);
  if (!s) return { ok: false, message: '申请记录不存在' };
  if (s.applyState !== APPLY.PENDING) return { ok: false, message: '仅待录用申请可录用/驳回' };
  const a = await getDoc('activities', s.activityId);
  if (!a) return { ok: false, message: '活动不存在' };

  if (decision === '驳回') {
    await updateDoc('signups', signupId, { applyState: APPLY.REJECTED, updatedAt: new Date() });
    await syncRegistration({ ...s, applyState: APPLY.REJECTED }, '未录用', managerOpenid);
    return { ok: true, data: { signupId, applyState: APPLY.REJECTED, quotaChanged: false } };
  }

  // 录用：活动未结束/未关闭 + 名额未满（hired 数取自 signups，权威口径）
  const hiredCnt = (await db.collection('signups').where({ activityId: s.activityId, applyState: APPLY.HIRED }).count()).total;
  const status = statusOf(a, hiredCnt, Date.now());
  if (status === '已结束' || status === '已关闭') return { ok: false, message: '活动已结束或关闭，不可录用' };
  if (hiredCnt >= Number(a.capacity || 0)) return { ok: false, message: '名额已满' };

  const now = new Date();
  await updateDoc('signups', signupId, {
    applyState: APPLY.HIRED,
    acceptedAt: now,
    matchState: s.matchState === '待消歧' ? '待消歧' : '已匹配',
    updatedAt: now
  });
  const after = await syncActivityCount(s.activityId);
  await syncRegistration({ ...s, applyState: APPLY.HIRED }, '已录用', managerOpenid);
  return { ok: true, data: { signupId, applyState: APPLY.HIRED, signupCount: after, quotaChanged: true } };
}

async function registrationHire(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可录用/驳回', 'registration.hire', ms);
  const signupId = String(payload.signupId || '');
  if (!signupId) return fail('缺少 signupId', 'registration.hire', ms);
  const decision = String(payload.decision || '');
  if (decision !== '录用' && decision !== '驳回') return fail('decision 必须为 录用/驳回', 'registration.hire', ms);
  const r = await hireOne(signupId, decision, openid);
  if (!r.ok) return fail(r.message, 'registration.hire', ms);
  return ok(r.data, 'registration.hire', ms);
}

async function registrationCancelHire(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可取消录用', 'registration.cancelHire', ms);
  const signupId = String(payload.signupId || '');
  if (!signupId) return fail('缺少 signupId', 'registration.cancelHire', ms);
  const s = await getDoc('signups', signupId);
  if (!s) return fail('申请记录不存在', 'registration.cancelHire', ms);
  if (s.applyState !== APPLY.HIRED) return fail('仅已录用记录可取消录用', 'registration.cancelHire', ms);

  await updateDoc('signups', signupId, { applyState: APPLY.PENDING, acceptedAt: null, updatedAt: new Date() });
  const after = await syncActivityCount(s.activityId);
  await syncRegistration({ ...s, applyState: APPLY.PENDING, matchState: s.matchState }, '未录用', openid);
  const a = await getDoc('activities', s.activityId);
  return ok({
    signupId, applyState: APPLY.PENDING,
    signupCount: after,
    status: a ? statusOf(a, after, Date.now()) : '报名中',
    quotaChanged: true
  }, 'registration.cancelHire', ms);
}

async function registrationBatchConfirm(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可批量录用', 'registration.batchConfirm', ms);
  const ids = Array.isArray(payload.signupIds) ? payload.signupIds : [];
  const decision = String(payload.decision || '');
  if (!ids.length) return fail('请选择要处理的人员', 'registration.batchConfirm', ms);
  if (decision !== '录用' && decision !== '驳回') return fail('decision 必须为 录用/驳回', 'registration.batchConfirm', ms);
  let hired = 0; let rejected = 0;
  const failed = [];
  for (const id of ids) {
    const r = await hireOne(String(id), decision, openid);
    if (!r.ok) failed.push({ signupId: String(id), reason: r.message });
    else if (decision === '录用') hired += 1;
    else rejected += 1;
  }
  const data = { count: ids.length, hired, rejected, failed };
  if (failed.length) {
    // 部分失败：显式标注 fallback，禁止静默当作全部成功
    return { ...ok(data, 'registration.batchConfirm', ms), status: 'fallback', message: `${failed.length} 条未处理，请人工核对` };
  }
  return ok(data, 'registration.batchConfirm', ms);
}

async function registrationRevert(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可撤销', 'registration.revert', ms);
  const ids = Array.isArray(payload.signupIds) ? payload.signupIds : (payload.signupId ? [payload.signupId] : []);
  let reverted = 0;
  const touched = {};
  for (const id of ids) {
    const s = await getDoc('signups', String(id));
    if (!s) continue;
    if ([APPLY.HIRED, APPLY.REJECTED].indexOf(s.applyState) < 0) continue;
    await updateDoc('signups', String(id), { applyState: APPLY.PENDING, acceptedAt: null, updatedAt: new Date() });
    await syncRegistration({ ...s, applyState: APPLY.PENDING }, '未录用', openid);
    touched[s.activityId] = true;
    reverted += 1;
  }
  for (const activityId of Object.keys(touched)) await syncActivityCount(activityId);
  return ok({ reverted }, 'registration.revert', ms);
}

async function registrationCancellations(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可查看取消记录', 'registration.cancellations', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'registration.cancellations', ms);
  const rows = await getAll('signups', { activityId });
  return ok(rows
    .filter((s) => [APPLY.WITHDRAWN, APPLY.CANCELLED].indexOf(s.applyState) >= 0)
    .map((s) => ({
      signupId: s._id,
      name: s.name || '',
      phone: s.phone || '',
      cancelType: s.cancelType || '',
      updatedAt: toNum(s.updatedAt)
    })), 'registration.cancellations', ms);
}

async function registrationSearch(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可搜索名单', 'registration.search', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'registration.search', ms);
  // 只按手机号前缀匹配；name 入参一律忽略（spec §5.2）
  const prefix = String(payload.phone || '').trim();
  if (!prefix) return ok([], 'registration.search', ms);
  const rows = await getAll('signups', { activityId });
  return ok(rows
    .filter((s) => String(s.phone || '').indexOf(prefix) === 0)
    .map(withSignupId), 'registration.search', ms);
}

async function registrationScreen(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可筛选名单', 'registration.screen', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'registration.screen', ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', 'registration.screen', ms);
  const rows = await getAll('signups', { activityId });
  const map = {};
  rows.forEach((r) => { map[r._id] = screenOne(r, a.requirements || {}); });
  return ok(map, 'registration.screen', ms);
}

async function attendanceList(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可查看考勤', 'attendance.list', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'attendance.list', ms);

  // 考勤名单 = 已录用名单（逐条对应），再左连接考勤标记 —— 录用后无需另建记录
  const hired = await getAll('signups', { activityId, applyState: APPLY.HIRED });
  const marks = await getAll('attendance', { activityId });
  const markBy = {};
  marks.forEach((t) => {
    if (t.type === 'backfill' || !t.signupId) return; // 补录是时长记录，不进考勤看板
    markBy[t.signupId] = t;
  });
  const list = hired.map((s) => {
    const t = markBy[s._id] || null;
    const markedAt = t && t.markedAt ? toNum(t.markedAt) : 0;
    return {
      signupId: s._id,
      activityId,
      name: s.name || '',
      phone: s.phone || '',
      marked: !!(t && t.marked),
      markedBy: (t && t.markedBy) || '',
      markedAt: markedAt || null,
      tag: (Array.isArray(s.tags) && s.tags[0]) || '',
      time: (t && t.marked && markedAt) ? hhmmOf(markedAt) : '',
      avatar: s.avatar || '',
      notifyWanted: s.notifyWanted !== false
    };
  });
  return ok(list, 'attendance.list', ms);
}

async function attendanceMark(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可标记到场', 'attendance.mark', ms);
  const signupId = String(payload.signupId || '');
  if (!signupId) return fail('缺少 signupId', 'attendance.mark', ms);
  const marked = !!payload.marked;
  const s = await getDoc('signups', signupId);
  if (!s) return fail('考勤记录不存在', 'attendance.mark', ms);
  if (s.applyState !== APPLY.HIRED) return fail('仅已录用人员可标记到场', 'attendance.mark', ms);

  const now = new Date();
  const patch = {
    activityId: s.activityId,
    signupId,
    _openid: s._openid || '',  // 必须是被标记的志愿者本人，否则本人历史签到查不到
    name: s.name || '',
    phone: s.phone || '',
    marked,
    markedBy: openid,
    markedAt: marked ? now : null,
    type: 'mark',
    updatedAt: now
  };
  const exist = await db.collection('attendance').where({ signupId }).limit(5).get();
  const row = (exist.data || []).filter((t) => t.type !== 'backfill')[0];
  if (row) await updateDoc('attendance', row._id, patch);
  else await db.collection('attendance').add({ data: { ...patch, createdAt: now } });
  return ok({ signupId, marked }, 'attendance.mark', ms);
}

async function hoursList(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可查看补录记录', 'hours.list', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'hours.list', ms);
  const rows = await getAll('attendance', { activityId });
  const list = rows.filter((t) => t.type === 'backfill').map((t) => ({
    id: t._id,
    activityId: t.activityId,
    signupId: t.signupId || '',
    name: t.name || '',
    phone: t.phone || '',
    hours: Number(t.hours || 0),
    reason: t.reason || '',
    markedBy: t.markedBy || '',
    createdAt: toNum(t.createdAt || t.markedAt)
  }));
  list.sort((a, b) => b.createdAt - a.createdAt); // 最新补录在上
  return ok(list, 'hours.list', ms);
}

async function hoursBackfill(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可补录时长', 'hours.backfill', ms);
  const phone = String(payload.phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) return fail('请输入 11 位手机号', 'hours.backfill', ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', 'hours.backfill', ms);
  const hours = Number(payload.hours);
  if (!hours || hours <= 0 || hours > 24) return fail('补录时长需在 0–24 小时之间', 'hours.backfill', ms);

  // 手机号只是匹配键：必须精确命中唯一一条，撞号/查无此人一律拒绝（先转人工消歧）
  const rows = await getAll('signups', { activityId, phone });
  if (rows.length === 0) return fail('未找到该手机号的报名记录，无法补录', 'hours.backfill', ms);
  if (rows.length > 1) return fail('同手机号存在多条记录，请先消歧再补录', 'hours.backfill', ms);
  const row = rows[0];
  if (row.applyState !== APPLY.HIRED) return fail('仅已录用人员可补录志愿时长', 'hours.backfill', ms);

  const now = new Date();
  const reason = String(payload.reason || '签到失败，事后补录').slice(0, 100);
  const doc = {
    activityId,
    signupId: row._id,
    _openid: row._openid || '',
    name: row.name || '',
    phone,
    hours,
    reason,
    marked: false,       // 补录是「志愿时长」，不等于到场考勤；避免污染出勤统计
    markedBy: openid,
    markedAt: now,
    type: 'backfill',
    createdAt: now
  };
  const r = await db.collection('attendance').add({ data: doc });
  return ok({
    id: r._id, activityId, signupId: row._id, name: doc.name, phone,
    hours, reason, markedBy: openid, createdAt: now.getTime()
  }, 'hours.backfill', ms);
}

// =====================================================================
// E4 · Agent（agent.match / diff / review / copy）与 health.llm
// 外部依赖：仅 Node 内置 https（不引第三方 SDK）；Key 读环境变量 DEEPSEEK_API_KEY
// 硬约束：
//   · 每次请求独立，无跨请求状态；LLM 默认超时 8s，单次 agent 总预算 ≤15s（云函数 timeout 20s）
//   · LLM 超时 / 解析失败 / 缺 Key 一律走降级兜底，不静默成功、不打印 Key
//   · agent.* 仅管理委员可调（assertManager）；health.llm 仅做连通性自检，不依赖 openid
//   · agent.review 按开发基准「图表 + 模板总结，不做 LLM」；agent.copy 模板 + LLM 润色（失败降级模板）
// =====================================================================

const DEEPSEEK_CHAT_URL = 'https://api.deepseek.com/chat/completions';
const LLM_TIMEOUT_MS = 8000;          // 实现默认 8s（spec：默认 8s / 上限 15s）
const AGENT_TOTAL_BUDGET_MS = 15000;  // 多批 LLM 总预算，留 ≥5s 给 20s 云函数超时
const MATCH_BATCH_SIZE = 10;          // spec：人数 >30 时分批，每批 10 条
const MATCH_NODE = 'agent_match';
const DIFF_NODE = 'agent_diff';
const REVIEW_NODE = 'agent_review';
const COPY_NODE = 'agent_copy';
const HEALTH_NODE = 'health_llm';
const DEFAULT_AVATAR = '/assets/illu/avatar-default.png';

function deepseekConfig() {
  // 每次请求现场读环境变量：配置/测试可变更，不在模块级缓存任何请求状态
  const key = String(process.env.DEEPSEEK_API_KEY || '').trim();
  const model = String(process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim() || 'deepseek-chat';
  return { key, model };
}

// 最小 HTTP JSON POST：Node 内置 https，带硬超时（req.setTimeout + destroy）
function httpsPostJson(urlStr, headers, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, val) => { if (settled) return; settled = true; fn(val); };
    let u;
    try { u = new URL(urlStr); } catch (e) { finish(reject, e); return; }
    const body = JSON.stringify(payload);
    const req = https.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + (u.search || ''),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...headers
      }
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 200000) {
          const err = new Error('LLM 响应过大');
          try { req.destroy(err); } catch (e) {}
          finish(reject, err);
        }
      });
      res.on('end', () => finish(resolve, { statusCode: res.statusCode, body: raw }));
    });
    req.on('error', (err) => finish(reject, err));
    req.setTimeout(timeoutMs, () => {
      const err = new Error('LLM timeout');
      err.code = 'ETIMEDOUT';
      try { req.destroy(err); } catch (e) {}
      finish(reject, err);
    });
    req.end(body);
  });
}

// 统一 LLM 调用：返回 { ok, content, model, latency_ms } 或 { ok:false, reason, message, latency_ms }
// 任何失败信息都不包含 Key
async function callLLM({ messages, maxTokens = 600, temperature = 0.2, timeoutMs = LLM_TIMEOUT_MS }) {
  const cfg = deepseekConfig();
  if (!cfg.key) return { ok: false, reason: 'missing_key', message: '未配置 DEEPSEEK_API_KEY', latency_ms: 0 };
  const t0 = Date.now();
  try {
    const res = await httpsPostJson(DEEPSEEK_CHAT_URL, { Authorization: `Bearer ${cfg.key}` }, {
      model: cfg.model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: false
    }, timeoutMs);
    const latency = Date.now() - t0;
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return { ok: false, reason: `http_${res.statusCode}`, message: `LLM HTTP ${res.statusCode}`, latency_ms: latency };
    }
    let json;
    try { json = JSON.parse(res.body); } catch (e) {
      return { ok: false, reason: 'bad_response', message: 'LLM 返回非 JSON', latency_ms: latency };
    }
    const msg = json && json.choices && json.choices[0] && json.choices[0].message;
    const content = msg ? String(msg.content || '') : '';
    if (!content) return { ok: false, reason: 'empty_content', message: 'LLM 返回内容为空', latency_ms: latency };
    return { ok: true, content, model: json.model || cfg.model, latency_ms: latency };
  } catch (e) {
    const timeout = e && (e.code === 'ETIMEDOUT' || /timeout/i.test(String(e.message || '')));
    return {
      ok: false,
      reason: timeout ? 'timeout' : 'network',
      message: timeout ? `LLM 超时（${timeoutMs}ms）` : `LLM 请求失败：${e.message || 'unknown'}`,
      latency_ms: Date.now() - t0
    };
  }
}

// 宽松解析 JSON（兼容 markdown 代码块 / 前后夹带文字）；失败返回 null
function parseJsonLoose(text) {
  if (!text) return null;
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(t); } catch (e) {}
  const a = t.indexOf('['), b = t.lastIndexOf(']');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {} }
  const c = t.indexOf('{'), d = t.lastIndexOf('}');
  if (c >= 0 && d > c) { try { return JSON.parse(t.slice(c, d + 1)); } catch (e) {} }
  return null;
}

function cleanPlainText(s, maxLen = 200) {
  let t = String(s || '').trim();
  t = t.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  if (t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"') t = t.slice(1, -1).trim();
  t = t.replace(/\s+/g, ' ');
  return t.slice(0, maxLen);
}

// ---------- health.llm：连通性自检（不要求登录态，供控制台/人工手册自检）----------
async function healthLlm(ms) {
  const cfg = deepseekConfig();
  if (!cfg.key) return fail('未配置 DEEPSEEK_API_KEY 环境变量', HEALTH_NODE, ms);
  const r = await callLLM({ messages: [{ role: 'user', content: '只回复 ok' }], maxTokens: 16, temperature: 0, timeoutMs: LLM_TIMEOUT_MS });
  if (!r.ok) return fail(`LLM 不可达：${r.message}`, HEALTH_NODE, ms);
  return ok({ llm_reachable: true, model: r.model || cfg.model, llm_latency_ms: r.latency_ms }, HEALTH_NODE, ms);
}

// ---------- agent.match：录用辅助（可解释排序 + 引用 substring 校验）----------
// 结构化标签打分（降级 / 引用未通过时的唯一依据）：只依赖 signup.tags 与活动要求
function tagScoreOf(s, a) {
  const req = a.requirements || {};
  const needTags = Array.isArray(req.requiredTags) ? req.requiredTags.filter(Boolean) : [];
  const own = Array.isArray(s.tags) ? s.tags.filter(Boolean) : [];
  const text = `${a.title || ''} ${a.desc || ''}`;
  const matchedReq = own.filter((t) => needTags.indexOf(t) >= 0);
  const matchedText = own.filter((t) => needTags.indexOf(t) < 0 && text.indexOf(t) >= 0);
  let score = 60;
  score += Math.min(30, matchedReq.length * 15);
  score += Math.min(10, matchedText.length * 5);
  if (!own.length) score -= 10;
  if (needTags.length && matchedReq.length === 0) score = Math.min(score, 70);

  let reason;
  if (matchedReq.length) reason = `具备岗位优先标签：${matchedReq.join('、')}`;
  else if (matchedText.length) reason = `标签与岗位方向相关：${matchedText.join('、')}`;
  else if (own.length) reason = `具备标签：${own.join('、')}，与岗位优先标签暂无重合`;
  else reason = '未填写技能标签，按结构化信息展示';
  return { score: Math.max(0, Math.min(100, Math.round(score))), reason };
}

function matchRowOf(s, a) {
  const tag = tagScoreOf(s, a);
  return {
    signupId: s._id,
    phone: s.phone || '',
    name: s.name || '',
    score: tag.score,
    reason: tag.reason,
    selfIntro: s.selfIntro || '',
    quote: '',
    unverified: true,
    tags: Array.isArray(s.tags) ? s.tags.slice(0, 5) : [],
    avatar: s.avatar || DEFAULT_AVATAR
  };
}

function sortByScore(rows) {
  return rows.map((r, i) => ({ r, i }))
    .sort((x, y) => (Number(y.r.score) - Number(x.r.score)) || (x.i - y.i))
    .map((x) => x.r);
}

function buildMatchPrompt(a, batch) {
  const req = a.requirements || {};
  const activity = {
    title: a.title || '',
    desc: String(a.desc || '').slice(0, 300),
    requiredTags: Array.isArray(req.requiredTags) ? req.requiredTags : [],
    gender: req.gender || '不限',
    minAge: req.minAge == null ? '' : req.minAge,
    maxAge: req.maxAge == null ? '' : req.maxAge,
    other: String(req.other || '').slice(0, 200)
  };
  // 只发标签 + 自述 + 匿名 signupId，不发姓名/手机号（隐私最小化）
  const candidates = batch.map((s) => ({
    signupId: s._id,
    tags: Array.isArray(s.tags) ? s.tags : [],
    selfIntro: String(s.selfIntro || '').slice(0, 200)
  }));
  const sys = '你是校园志愿活动的录用辅助助手。只依据给定候选人的技能标签与自述进行匹配评估，不得编造候选人未提供的信息。只输出合法 JSON 数组，不要输出解释或 markdown。';
  const user = `活动信息：${JSON.stringify(activity)}\n候选人（共 ${candidates.length} 人）：${JSON.stringify(candidates)}\n请对每位候选人输出 JSON 对象，字段：signupId（原样返回）、score（0-100 整数）、reason（不超过 40 字的匹配理由，不出现手机号等隐私）、quote（必须逐字摘自该候选人 selfIntro 的连续原文片段，不超过 20 字；没有合适原文则填空字符串）。\n要求：\n1. 只输出 JSON 数组，人数与顺序与输入一致；\n2. quote 必须能在 selfIntro 中逐字匹配，不得改写、不得加省略号；\n3. 理由需综合岗位要求、技能标签与自述。`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

function normalizeMatchItems(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.results)) return parsed.results;
    if (Array.isArray(parsed.matches)) return parsed.matches;
    if (Array.isArray(parsed.data)) return parsed.data;
  }
  return null;
}

// 应用 LLM 结果：quote 必须在该志愿者 selfIntro 中 substring 命中；
// 未命中/缺失 → quote=''、unverified=true、reason 只保留标签理由（防 LLM 编造引用）
function applyMatchLLM(rows, items) {
  const map = {};
  (Array.isArray(items) ? items : []).forEach((it) => {
    if (it && it.signupId != null) map[String(it.signupId)] = it;
  });
  return rows.map((r) => {
    const it = map[String(r.signupId)];
    if (!it) return r;
    const rawScore = Number(it.score);
    const score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : r.score;
    const intro = String(r.selfIntro || '');
    const quote = String(it.quote || '').trim();
    const quoteOk = quote.length > 0 && intro.indexOf(quote) >= 0;
    if (!quoteOk) return { ...r, score, quote: '', unverified: true, reason: r.reason };
    const reason = String(it.reason || '').trim().slice(0, 80);
    return { ...r, score, quote, unverified: false, reason: reason || r.reason };
  });
}

async function agentMatch(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可使用录用建议', MATCH_NODE, ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', MATCH_NODE, ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', MATCH_NODE, ms);

  // 候选池 = 本活动「待录用」申请（已录用/未录用/撤回/取消不进入建议名单）
  const pending = await getAll('signups', { activityId, applyState: APPLY.PENDING });
  const base = pending.map((s) => matchRowOf(s, a));
  if (!base.length) return ok([], MATCH_NODE, ms);

  const batchSize = pending.length > 30 ? MATCH_BATCH_SIZE : pending.length;
  const deadline = Date.now() + AGENT_TOTAL_BUDGET_MS;
  const merged = [];
  let failed = false;

  for (let offset = 0; offset < pending.length; offset += batchSize) {
    const signupSlice = pending.slice(offset, offset + batchSize);
    const rowSlice = base.slice(offset, offset + batchSize);
    const remain = Math.min(LLM_TIMEOUT_MS, deadline - Date.now());
    if (remain < 300) { failed = true; break; }
    const resp = await callLLM({
      messages: buildMatchPrompt(a, signupSlice),
      maxTokens: Math.max(800, signupSlice.length * 150),
      temperature: 0.1,
      timeoutMs: remain
    });
    if (!resp.ok) { failed = true; break; }
    const items = normalizeMatchItems(parseJsonLoose(resp.content));
    if (!items || !items.length) { failed = true; break; }
    const known = {};
    signupSlice.forEach((s) => { known[String(s._id)] = true; });
    const hit = items.some((it) => it && it.signupId != null && known[String(it.signupId)]);
    if (!hit) { failed = true; break; }
    merged.push(...applyMatchLLM(rowSlice, items));
  }

  if (failed) return fallback(sortByScore(base), '自述语义解析不可用', MATCH_NODE, ms);
  return ok(sortByScore(merged), MATCH_NODE, ms);
}

// ---------- agent.diff：报名追踪（差异确定性计算 + LLM 话术草稿）----------
const diffItemOf = (s) => ({ signupId: s._id, name: s.name || '', phone: s.phone || '' });

function templateDiffScript(a, data) {
  const pieces = [];
  if (data.notRegistered.length) pieces.push(`有 ${data.notRegistered.length} 位同学尚未确认报名`);
  if (data.pendingPhone.length) pieces.push(`有 ${data.pendingPhone.length} 位同学手机号待补充`);
  if (data.ambiguous.length) pieces.push(`有 ${data.ambiguous.length} 位同学手机号待核对`);
  return `各位同学好，关于「${a.title || '志愿活动'}」报名：${pieces.join('，')}，请尽快联系管理员核对，谢谢！`;
}

function buildDiffPrompt(a, data) {
  const names = [];
  ['notRegistered', 'pendingPhone', 'ambiguous'].forEach((k) => data[k].forEach((r) => {
    if (r.name && names.indexOf(r.name) < 0) names.push(r.name);
  }));
  const sys = '你是校园志愿活动的报名追踪助手。只根据给定统计撰写一段群内催办/核对话术草稿，不得编造时间、地点或承诺，不出现手机号，不使用夸张营销语气。只输出话术正文，不要 markdown。';
  const user = `活动：${a.title || '志愿活动'}\n未录用/未确认人数：${data.notRegistered.length}\n手机号待补充人数：${data.pendingPhone.length}\n手机号待消歧/待核对人数：${data.ambiguous.length}\n相关同学姓名（仅用于称呼，可不用）：${names.slice(0, 10).join('、') || '无'}\n请输出不超过 80 字的中文催报名/核对话术草稿。`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

async function agentDiff(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可使用报名追踪', DIFF_NODE, ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', DIFF_NODE, ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', DIFF_NODE, ms);

  const rows = await getAll('signups', { activityId });
  const data = {
    notRegistered: rows.filter((s) => s.applyState === APPLY.REJECTED).map(diffItemOf),
    pendingPhone: rows.filter((s) => !/^1[3-9]\d{9}$/.test(String(s.phone || '').trim())).map(diffItemOf),
    ambiguous: rows.filter((s) => s.matchState === '待消歧').map(diffItemOf),
    script: ''
  };

  if (!data.notRegistered.length && !data.pendingPhone.length && !data.ambiguous.length) {
    return ok(data, DIFF_NODE, ms); // 无差异：无需催办，不调用 LLM
  }

  const resp = await callLLM({ messages: buildDiffPrompt(a, data), maxTokens: 200, temperature: 0.5, timeoutMs: LLM_TIMEOUT_MS });
  const script = resp.ok ? cleanPlainText(resp.content, 120) : '';
  if (script) {
    data.script = script;
    return ok(data, DIFF_NODE, ms);
  }
  data.script = templateDiffScript(a, data);
  return fallback(data, '话术生成降级为模板', DIFF_NODE, ms);
}

// ---------- agent.review：复盘 Agent（P1；按开发基准：图表 + 模板总结，不做 LLM）----------
async function agentReview(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可查看复盘', REVIEW_NODE, ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', REVIEW_NODE, ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', REVIEW_NODE, ms);

  const rows = await getAll('signups', { activityId });
  const att = await getAll('attendance', { activityId });
  const countState = (st) => rows.filter((s) => s.applyState === st).length;
  const pending = countState(APPLY.PENDING);
  const hired = countState(APPLY.HIRED);
  const rejected = countState(APPLY.REJECTED);
  const withdrawn = countState(APPLY.WITHDRAWN);
  const cancelled = countState(APPLY.CANCELLED);

  const hiredIds = {};
  rows.filter((s) => s.applyState === APPLY.HIRED).forEach((s) => { hiredIds[String(s._id)] = true; });
  // 到勤只算已录用人员的考勤标记（type=backfill 的补录时长不计入到勤）
  const attended = att.filter((t) => t.marked && t.type !== 'backfill' && hiredIds[String(t.signupId || '')]).length;
  const backfills = att.filter((t) => t.type === 'backfill');
  const backfillHours = Math.round(backfills.reduce((sum, t) => sum + Number(t.hours || 0), 0) * 100) / 100;
  const attendanceRate = hired > 0 ? Math.round((attended / hired) * 100) : 0;
  const capacity = Number(a.capacity || 0);

  let summary = `「${a.title || '志愿活动'}」共收到 ${rows.length} 份申请，录用 ${hired} 人${capacity ? `（名额 ${capacity}）` : ''}，实际到勤 ${attended} 人，到勤率 ${attendanceRate}%`;
  if (backfillHours > 0) summary += `，已补录志愿时长 ${backfillHours} 小时`;
  summary += '。';
  if (hired > 0 && attendanceRate < 60) summary += '到勤率偏低，建议下次提前提醒已录用同学。';
  else if (capacity > 0 && hired >= capacity) summary += '名额已满，招募完成度较好。';

  return ok({
    activityId,
    title: a.title || '',
    stats: {
      applied: rows.length, pending, hired, rejected, withdrawn, cancelled,
      capacity, attended, attendanceRate, backfillCount: backfills.length, backfillHours
    },
    chart: {
      funnel: [
        { name: '申请', value: rows.length },
        { name: '录用', value: hired },
        { name: '到勤', value: attended }
      ]
    },
    summary
  }, REVIEW_NODE, ms);
}

// ---------- agent.copy：招募文案生成（P1；模板 + LLM 润色，失败降级模板）----------
function templateCopyOf(a) {
  const startNum = toNum(a.startAt);
  const when = startNum ? timeLabelOf(startNum, a.duration) : '时间待定';
  const where = a.location || '地点待公布';
  const req = a.requirements || {};
  const tags = Array.isArray(req.requiredTags) && req.requiredTags.length
    ? `优先欢迎有「${req.requiredTags.join('、')}」经验的同学，` : '';
  const lines = [`【志愿者招募】${a.title || '志愿活动'}`, `时间：${when}`, `地点：${where}`];
  if (a.capacity) lines.push(`招募人数：${a.capacity} 人`);
  lines.push(`${tags}期待你的加入，一起把温暖带给需要的人！`);
  return lines.join('\n');
}

async function agentCopy(openid, payload, ms) {
  if (!(await assertManager(openid))) return fail('无权限：仅管理委员可生成招募文案', COPY_NODE, ms);
  const activityId = String(payload.activityId || '');
  if (!activityId) return fail('缺少活动 ID', COPY_NODE, ms);
  const a = await getDoc('activities', activityId);
  if (!a) return fail('活动不存在', COPY_NODE, ms);

  const tpl = templateCopyOf(a);
  const startNum = toNum(a.startAt);
  const sys = '你是校园志愿活动的招募文案助手。仅基于给定活动信息润色招募文案，不得编造时间、地点、名额或任何承诺；语气真诚亲切，不夸张。只输出文案正文，不要 markdown。';
  const user = `活动标题：${a.title || ''}\n活动说明：${String(a.desc || '').slice(0, 300)}\n活动时间：${startNum ? timeLabelOf(startNum, a.duration) : '待定'}\n活动地点：${a.location || '待公布'}\n招募人数：${a.capacity || '未定'}\n基础模板：\n${tpl}\n请润色为不超过 120 字的招募文案，保留时间、地点、人数等事实信息。`;
  const resp = await callLLM({
    messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
    maxTokens: 300, temperature: 0.4, timeoutMs: LLM_TIMEOUT_MS
  });
  const polished = resp.ok ? cleanPlainText(resp.content, 200) : '';
  if (polished) {
    return ok({ activityId, title: a.title || '', copy: polished, source: 'llm' }, COPY_NODE, ms);
  }
  return fallback({ activityId, title: a.title || '', copy: tpl, source: 'template' }, '文案生成降级为模板', COPY_NODE, ms);
}

exports.main = async (event, context) => {
  const start = Date.now();
  const action = event && event.action ? String(event.action) : '';
  const payload = event || {};
  try {
    let res;
    switch (action) {
      // ---- E1 只读 ----
      case 'activity.list': res = await activityList(getOpenid(), payload, start); break;
      case 'activity.get': res = await activityGet(getOpenid(), payload, start); break;
      case 'profile.get': res = await profileGet(getOpenid(), payload, start); break;
      case 'volunteer.stats': res = await volunteerStats(getOpenid(), payload, start); break;
      case 'signup.list': res = await signupList(getOpenid(), payload, start); break;
      case 'signup.mine': res = await signupMine(getOpenid(), payload, start); break;
      case 'signup.attended': res = await signupAttended(getOpenid(), payload, start); break;
      // ---- E2 写 ----
      case 'profile.save': res = await profileSave(getOpenid(), payload, start); break;
      case 'activity.create': res = await activityCreate(getOpenid(), payload, start); break;
      case 'activity.close': res = await activityClose(getOpenid(), payload, start); break;
      case 'signup.upsert': res = await signupUpsert(getOpenid(), payload, start); break;
      case 'signup.cancelApply': res = await signupCancelApply(getOpenid(), payload, start); break;
      case 'signup.cancelEnroll': res = await signupCancelEnroll(getOpenid(), payload, start); break;
      // ---- D 订阅 ----
      case 'subscription.grant': res = await subscriptionGrant(getOpenid(), payload, start); break;
      case 'reminder.preview': res = await reminderPreview(getOpenid(), payload, start); break;
      case 'reminder.send': res = await reminderSend(getOpenid(), payload, start); break;
      // ---- E3 录用 / 考勤 / 时长补录 ----
      case 'registration.list': res = await registrationList(getOpenid(), payload, start); break;
      case 'registration.hire': res = await registrationHire(getOpenid(), payload, start); break;
      case 'registration.cancelHire': res = await registrationCancelHire(getOpenid(), payload, start); break;
      case 'registration.batchConfirm': res = await registrationBatchConfirm(getOpenid(), payload, start); break;
      case 'registration.revert': res = await registrationRevert(getOpenid(), payload, start); break;
      case 'registration.cancellations': res = await registrationCancellations(getOpenid(), payload, start); break;
      case 'registration.search': res = await registrationSearch(getOpenid(), payload, start); break;
      case 'registration.screen': res = await registrationScreen(getOpenid(), payload, start); break;
      case 'attendance.list': res = await attendanceList(getOpenid(), payload, start); break;
      case 'attendance.mark': res = await attendanceMark(getOpenid(), payload, start); break;
      case 'hours.list': res = await hoursList(getOpenid(), payload, start); break;
      case 'hours.backfill': res = await hoursBackfill(getOpenid(), payload, start); break;
      // ---- E4 Agent / LLM 自检 ----
      case 'agent.match': res = await agentMatch(getOpenid(), payload, start); break;
      case 'agent.diff': res = await agentDiff(getOpenid(), payload, start); break;
      case 'agent.review': res = await agentReview(getOpenid(), payload, start); break;
      case 'agent.copy': res = await agentCopy(getOpenid(), payload, start); break;
      case 'health.llm': res = await healthLlm(start); break;
      case 'health.check':
        res = ok({ ok: true, templateIds: TEMPLATE_IDS }, 'health.check', start); break;
      default:
        res = fail(`未实现的 action: ${action}`, action || 'unknown', start);
    }
    log(action, res.status, start);
    return res;
  } catch (e) {
    const res = fail(e.message || '云函数内部错误', action || 'unknown', start);
    log(action, 'error', start, { err: e.message });
    return res;
  }
};
