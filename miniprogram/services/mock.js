// services/mock.js —— 演示数据层（USE_MOCK=true 时生效）
// 契约对齐 spec.md v1.7 + 2026-12-03 修订：
// ① 系统主键是 openid；phone 只是与 i 志愿后台对账的业务匹配键，不是数据库唯一索引
// ② 允许同名同手机号（家人共用/填监护人号/录入错误）→ 同活动内撞号置「待消歧」
// ③ 申请—录用两层状态：提交不占名额，录用才占；取消报名释放名额并支持满员回程
// ④ 2026-12-03 修订：取消「未绑手机号补录」「i 志愿未匹配人员补录」；
//    唯一补录语义是「i 志愿志愿时长签到失败 → 管理员事后补录时长」，走 hours.backfill
// ⑤ 每个活动独立名单/名额/统计，所有展示数字由数据派生，禁止写死
import { config, getRole, getOpenid, TEMPLATE_IDS } from './config';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = () => Date.now();

const APPLY = {
  PENDING: '待录用',
  HIRED: '已录用',
  REJECTED: '未录用',
  WITHDRAWN: '已撤回申请',
  CANCELLED: '已取消报名'
};
const ACTIVE_STATES = [APPLY.PENDING, APPLY.HIRED];
const APPLY_TEXT = (s) => (s === APPLY.PENDING ? '待录用' : (s === APPLY.HIRED ? '已录用' : s));

// ---------- 活动：每个活动独立 startAt / duration / location / 名单 ----------
const ACTIVITIES = [
  {
    id: '1', title: '校园环保清洁日', desc: '校园主干道落叶清扫，需自备手套。',
    creatorOpenid: 'demo-openid-linxiao', capacity: 20, status: '报名中',
    startAt: now() + 72 * HOUR, duration: 120, location: '学校南门广场',
    requirements: { gender: '不限', minAge: 18, maxAge: 60, requiredTags: ['辅导'], other: '需耐心，能连续服务 2 小时；未成年人须由家长陪同。' }
  },
  {
    id: '2', title: '图书馆整理志愿', desc: '整理图书并辅导小学生做作业。',
    creatorOpenid: 'demo-openid-linxiao', capacity: 10, status: '报名中',
    startAt: now() + 48 * HOUR, duration: 180, location: '图书馆一楼服务台',
    requirements: { gender: '不限', minAge: 16, maxAge: 65, requiredTags: ['体力'], other: '需自备手套。' }
  },
  {
    id: '3', title: '迎新引导志愿岗', desc: '为新生指路、介绍校园。',
    creatorOpenid: 'demo-openid-chenyi', capacity: 30, status: '报名中',
    startAt: now() + 2 * HOUR, duration: 120, location: '校门迎新点',
    requirements: { gender: '不限', minAge: '', maxAge: '', requiredTags: ['沟通'], other: '' }
  },
  {
    // 结束态：48h 缓冲已过 → 已结束，前端降透明并沉底
    id: '4', title: '社区敬老院陪伴', desc: '陪伴老人聊天、协助户外活动。',
    creatorOpenid: 'demo-openid-linxiao', capacity: 30, status: '报名中',
    startAt: now() - 80 * HOUR, duration: 120, location: '社区敬老院',
    requirements: { gender: '不限', minAge: '', maxAge: '', requiredTags: ['陪伴'], other: '' }
  }
];

// ---------- 申请记录 ----------
const signup = (id, activityId, openid, name, phone, gender, age, tags, intro, applyState, seqNo, hoursAgo, extra = {}) => ({
  signupId: id,
  activityId,
  _openid: openid,
  phone, name, gender, age,
  tags, selfIntro: intro,
  source: extra.source || 'signup',
  applyState,
  seqNo,
  appliedAt: now() - hoursAgo * HOUR,
  acceptedAt: applyState === APPLY.HIRED ? now() - Math.max(0, hoursAgo - 1) * HOUR : null,
  notifyWanted: extra.notifyWanted !== false,
  cancelType: extra.cancelType || null,
  updatedAt: now() - Math.max(0, hoursAgo - 1) * HOUR,
  avatar: extra.avatar || '',
  matchState: extra.matchState || (applyState === APPLY.HIRED || applyState === APPLY.REJECTED ? '已匹配' : '已匹配')
});

const SIGNUPS = [
  // 活动 1：两条本人/异常演示记录 + 撞号 + 撤回/取消 + 未录用
  signup('201', '1', 'demo-openid-linxiao', '林晓', '13800138009', '女', 21, ['摄影', '沟通'], '经常拍照，也做过班级活动策划。', APPLY.HIRED, 1, 96, { source: 'profile', avatar: '/assets/illu/avatar-lin.jpg' }),
  signup('202', '1', 'openid-linmanman', '林小满', '13800138021', '女', 20, ['环保', '引导'], '参加过校园绿化活动，熟悉园区路线。', APPLY.PENDING, 2, 90, { avatar: '/assets/illu/avatar-lin.jpg' }),
  signup('203', '1', 'openid-chenyi', '陈一', '13800138022', '男', 21, ['整理'], '做事细心，愿意负责图书整理。', APPLY.HIRED, 3, 84, { notifyWanted: false, avatar: '/assets/illu/avatar-chen.jpg' }),
  signup('204', '1', 'openid-zhouhe', '周禾', '13800138023', '女', 19, ['陪伴'], '喜欢和人交流，愿意陪伴老人和孩子。', APPLY.REJECTED, 4, 72, { avatar: '/assets/illu/avatar-zhou.jpg' }),
  signup('205', '1', 'openid-wangwu', '王五', '13800138005', '女', 22, ['摄影'], '会一点点摄影。', APPLY.PENDING, 5, 60),
  signup('206', '1', 'openid-zhaoliu', '赵六', '13800138005', '男', 22, ['体力'], '可以搬重物，周末都有空。', APPLY.PENDING, 6, 48, { matchState: '待消歧' }),
  signup('207', '1', 'openid-lisi', '李四', '13800138008', '男', 20, ['体力'], '力气大，愿意搬东西。', APPLY.PENDING, 7, 36),
  signup('208', '1', 'openid-zhangwei-a', '张伟', '13800138007', '男', 24, ['辅导'], '有家教经验，辅导过初中数学。', APPLY.WITHDRAWN, 8, 30, { cancelType: '撤回申请' }),
  signup('209', '1', 'openid-zhangwei-b', '张伟', '13800138007', '男', 24, ['沟通'], '擅长沟通，做过班委。', APPLY.CANCELLED, 9, 24, { cancelType: '取消报名' })
];

// 生成 filler，让每个活动的名额/名单自洽（19/20、10/10、5/30、18/30）
const FILLER_NAMES = ['李木子', '王青', '赵阳', '孙悦', '吴桐', '郑雨', '何苗', '高远', '林溪', '黄禾', '徐诺', '马可', '朱茵', '胡杨', '郭靖', '唐果', '罗兰', '枝叶', '程一', '许可', '宋佳', '水利', '邱明', '田野', '罗静', '秦朗', '江月', '沈书', '韩青', '梁晨'];
const FILLER_TAGS = ['环保', '整理', '陪伴', '沟通', '摄影'];
let fillerSeq = 10;
function addFiller(activityId, count, prefix) {
  for (let i = 0; i < count; i++) {
    const name = FILLER_NAMES[i % FILLER_NAMES.length];
    const fullPhone = `139${String(prefix).padStart(2, '0')}${String(i + 100000).slice(-6)}`; // 3+2+6 = 11 位
    SIGNUPS.push(signup(`f${activityId}-${i}`, activityId, `openid-f${activityId}-${i}`, name, fullPhone,
      i % 2 ? '男' : '女', 19 + (i % 8), [FILLER_TAGS[i % FILLER_TAGS.length]],
      '愿意参与本次志愿服务，服从现场安排。', APPLY.HIRED, fillerSeq++, 20 + i,
      { notifyWanted: i % 5 !== 0, avatar: '' }));
  }
}
addFiller('1', 17, '10');   // 活动 1：已录用 2 + 17 = 19 / 20
addFiller('2', 10, '20');   // 活动 2：10 / 10 已满
addFiller('3', 5, '30');    // 活动 3：5 / 30
addFiller('4', 18, '40');   // 活动 4：18 / 30（已结束）

// 本人（林晓）在活动 3 的待录用申请：演示首页「已申请·待录用」与「我的接龙」
SIGNUPS.push(signup('210', '3', 'demo-openid-linxiao', '林晓', '13800138009', '女', 21,
  ['摄影', '沟通'], '经常拍照，也做过班级活动策划。', APPLY.PENDING, 1, 12, { source: 'profile' }));

// E4 RegistrationConfirm：保留 volunteerStatus / matchState 独立字段（spec §1.1 E4）
const REGISTRATIONS = SIGNUPS.filter((s) => s.activityId === '1').map((s) => ({
  signupId: s.signupId,
  activityId: s.activityId,
  phone: s.phone,
  name: s.name,
  volunteerStatus: s.applyState === APPLY.HIRED ? '已录用' : '未录用',
  matchState: s.matchState || '已匹配',
  source: s.source
}));

// 「我的信息」演示档案
const PROFILE = {
  name: '林晓', phone: '13800138009', gender: '女', age: 21,
  tags: ['摄影', '沟通'], selfIntro: '经常拍照，也做过班级活动策划。',
  updatedAt: '2026-11-24'
};

const DEMO_ATTENDED = {
  'demo-openid-linxiao': 12,
  'demo-openid-zhangsan': 7,
  'demo-openid-lisi': 3
};

// 本人历史签到记录：与首页「已种下 N 颗善意树苗」同一个数据源（长度即 attended）。
// 由 DEMO_ATTENDED 派生，避免首页数字与「已签到」分组各写一份导致对不上（2026-12-04）。
const ATTENDED_TITLES = [
  ['校园环保清洁日', '学校南门广场'], ['图书馆整理志愿', '图书馆一楼服务台'],
  ['迎新引导志愿岗', '校门迎新点'], ['社区敬老院陪伴', '社区敬老院'],
  ['校园绿地养护', '中心绿地'], ['旧书捐赠整理', '图书馆大厅'],
  ['食堂文明劝导', '第一食堂'], ['实验室安全引导', '实验楼 A 栋'],
  ['运动会服务岗', '田径场'], ['心理健康宣传', '学生活动中心'],
  ['校园垃圾分类', '宿舍区'], ['新生财物指引', '迎新服务台']
];
const ATTENDED_LIST = {};
Object.keys(DEMO_ATTENDED).forEach((oid) => {
  const n = DEMO_ATTENDED[oid];
  ATTENDED_LIST[oid] = ATTENDED_TITLES.slice(0, n).map((row, i) => ({
    signupId: `att-${oid}-${i}`,
    activityId: `hist-${i}`,
    title: row[0],
    location: row[1],
    dateLabel: `2026年${pad2(11 - Math.floor(i / 5))}月${pad2(6 + (i % 5) * 4)}日`,
    hours: 2 + (i % 3),
    state: '已签到'
  }));
});
const attendedOf = (openid) => ATTENDED_LIST[openid] || [];

// 订阅额度：按 (openid, templateId) 分格，禁止跨模板顶用
// key 用 TEMPLATE_IDS 动态构造，与 config.js 单一数据源对齐：
// 换真实模板 ID 后 mock 演示额度不会归零（禁止再写死占位 ID）
const SUBSCRIPTIONS = {
  [`demo-openid-linxiao|${TEMPLATE_IDS[0]}`]: 1,
  [`openid-linmanman|${TEMPLATE_IDS[0]}`]: 1,
  [`openid-linmanman|${TEMPLATE_IDS[1]}`]: 1,
  [`openid-linmanman|${TEMPLATE_IDS[2]}`]: 1,
  [`openid-chenyi|${TEMPLATE_IDS[0]}`]: 0
};
const quotaOf = (openid, templateId) => SUBSCRIPTIONS[`${openid}|${templateId}`] || 0;

// 考勤：与已录用名单逐条对应（纯到场标记，与通知意愿脱钩，spec §1.1 E5）
const ATTENDANCE = SIGNUPS.filter((s) => s.applyState === APPLY.HIRED).map((s, idx) => ({
  signupId: s.signupId,
  activityId: s.activityId,
  name: s.name,
  phone: s.phone,
  marked: idx % 4 !== 3,
  markedBy: idx % 4 !== 3 ? 'demo-openid-linxiao' : '',
  markedAt: idx % 4 !== 3 ? now() - 2 * HOUR : null,
  tag: (s.tags || [])[0] || '',
  time: idx % 4 !== 3 ? `13:${String(50 + (idx % 9)).padStart(2, '0')}` : '',
  avatar: s.avatar || '',
  notifyWanted: s.notifyWanted
}));

// 2026-12-03 新增：志愿时长补录（i 志愿签到失败，管理员事后补录时长）
const SERVICE_HOURS = [
  { id: 'h1', activityId: '1', signupId: '203', name: '陈一', phone: '13800138022', hours: 2, reason: 'i 志愿签到失败，现场实际到场，事后补录', markedBy: 'demo-openid-linxiao', createdAt: now() - 6 * HOUR }
];

// 录用建议：quote 必须是 selfIntro 中真实存在的子串（spec S10）
const MATCH_RESULT = [
  { signupId: '202', name: '林小满', phone: '13800138021', score: 92, avatar: '/assets/illu/avatar-lin.jpg', tags: ['环保志愿', '生态意识'], reason: '有两次环保志愿经历，标签与岗位高度匹配', quote: '参加过校园绿化活动', selfIntro: '参加过校园绿化活动，熟悉园区路线。', unverified: false },
  { signupId: '207', name: '李四', phone: '13800138008', score: 85, avatar: '/assets/illu/avatar-chen.jpg', tags: ['活动组织', '团队协作'], reason: '有多次校园活动组织经验，与岗位综合匹配度较高', quote: '力气大，愿意搬东西', selfIntro: '力气大，愿意搬东西。', unverified: false },
  { signupId: '204', name: '周禾', phone: '13800138023', score: 78, avatar: '/assets/illu/avatar-zhou.jpg', tags: ['陪伴沟通', '亲和力'], reason: '有陪伴类志愿经验，与岗位方向一致', quote: '喜欢和人交流', selfIntro: '喜欢和人交流，愿意陪伴老人和孩子。', unverified: false }
];

// 筛选：信息缺失=待补充，明确不符=不符合；管理者可人工覆盖（spec S19）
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

// ---------- 派生统计：全部从名单实时算，不再写死 ----------
const endAtOf = (a) => a.startAt + a.duration * 60 * 1000 + 48 * HOUR;
function hiredCountOf(activityId) {
  return SIGNUPS.filter((s) => s.activityId === activityId && s.applyState === APPLY.HIRED).length;
}
function appliedCountOf(activityId) {
  return SIGNUPS.filter((s) => s.activityId === activityId && ACTIVE_STATES.indexOf(s.applyState) >= 0).length;
}
function attendedCountOf(activityId) {
  return ATTENDANCE.filter((a) => a.activityId === activityId && a.marked).length;
}
function recalc(a) {
  a.signupCount = hiredCountOf(a.id);          // 只有录用占名额
  a.appliedCount = appliedCountOf(a.id);       // 已接龙 = 待录用 + 已录用
  a.attendedCount = attendedCountOf(a.id);     // 已签到
  a.endAt = endAtOf(a);
  if (a.status !== '已关闭') {
    a.status = now() >= a.endAt ? '已结束' : (a.signupCount >= a.capacity ? '已满' : '报名中');
  }
  return a;
}
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function pad2(n) { return String(n).padStart(2, '0'); }
function timeRangeOf(a) {
  const start = new Date(a.startAt);
  const end = new Date(Number(a.startAt) + Number(a.duration || 0) * 60 * 1000);
  return `${pad2(start.getHours())}:${pad2(start.getMinutes())}–${pad2(end.getHours())}:${pad2(end.getMinutes())}`;
}
function dateLabelOf(a) {
  const d = new Date(a.startAt);
  return `${d.getFullYear()}年${pad2(d.getMonth() + 1)}月${pad2(d.getDate())}日 ${WEEK[d.getDay()]}`;
}
function timeLabelOf(a) {
  return `${dateLabelOf(a)} ${timeRangeOf(a)}`;
}
function viewOf(a, openid) {
  recalc(a);
  const mine = SIGNUPS.filter((s) => s.activityId === a.id && s._openid === openid)[0];
  return {
    ...a,
    timeLabel: timeLabelOf(a),
    dateLabel: dateLabelOf(a),
    timeRangeLabel: timeRangeOf(a),
    locationLabel: a.location || '地点待公布',
    myApplyState: displayStateOf(a, openid),
    mySignupId: mine ? mine.signupId : '',
    ended: a.status === '已结束' || a.status === '已关闭'
  };
}
ACTIVITIES.forEach(recalc);

function displayStateOf(activity, openid) {
  const mine = SIGNUPS.filter((s) => s.activityId === activity.id && s._openid === openid)[0];
  if (mine && ACTIVE_STATES.indexOf(mine.applyState) >= 0) return mine.applyState;
  if (mine && mine.applyState === APPLY.CANCELLED && activity.status === '报名中') return '待接龙';
  if (mine && [APPLY.REJECTED, APPLY.WITHDRAWN].indexOf(mine.applyState) >= 0) return mine.applyState;
  if (activity.status !== '报名中') return activity.status;
  return '待接龙';
}

const MANAGER_ACTIONS = ['activity.create', 'activity.close', 'registration.list', 'registration.hire', 'registration.cancelHire',
  'registration.batchConfirm', 'registration.revert', 'registration.cancellations', 'registration.search',
  'registration.screen', 'attendance.list', 'attendance.mark', 'hours.backfill', 'hours.list',
  'reminder.preview', 'reminder.send', 'agent.match', 'agent.diff', 'agent.review', 'agent.copy'];

export const mockHandler = async (action, payload = {}) => {
  const delay = Math.floor(Math.random() * 500) + 300;
  await new Promise((resolve) => setTimeout(resolve, delay));
  const success = (data, extra = {}) => ({ status: 'success', data, message: '', node_name: action, latency_ms: delay, ...extra });
  const error = (msg) => ({ status: 'error', data: null, message: msg, node_name: action, latency_ms: delay });
  console.log('【Mock 接收到请求】:', action, payload);

  // 真实后端一律忽略 role/openid 入参，从登录态取（spec §5.4）
  const openid = String(payload.openid || getOpenid());
  const forceFallback = config.SIMULATE_LLM_TIMEOUT === true;

  if (MANAGER_ACTIONS.indexOf(action) >= 0 && getRole() !== 'manager') {
    return error('无权限：当前为志愿者视角，管理操作仅委员可访问');
  }

  switch (action) {
    case 'activity.list': {
      if (payload.simulateEmpty === true) return success([]);
      const list = ACTIVITIES.map((a) => viewOf({ ...a }, openid));
      const visible = getRole() === 'manager' ? list : list.filter((a) => a.status !== '已关闭');
      // 结束态沉底
      visible.sort((a, b) => (a.ended ? 1 : 0) - (b.ended ? 1 : 0));
      return success(visible);
    }
    case 'activity.get': {
      const id = String(payload.id || payload.activityId || '1');
      const a = ACTIVITIES.filter((x) => x.id === id)[0] || ACTIVITIES[0];
      const mine = SIGNUPS.filter((s) => s.activityId === a.id && s._openid === openid)[0];
      const view = viewOf(a, openid);
      return success({ ...view, mySignup: mine || null, displayState: displayStateOf(a, openid) });
    }
    case 'activity.create': {
      const start = Number(payload.startAt) || now() + 24 * HOUR;
      const duration = Number(payload.duration) || 120;
      const a = {
        id: String(ACTIVITIES.length + 100), title: payload.title || '新志愿活动',
        desc: payload.desc || '', creatorOpenid: getOpenid(),
        capacity: Number(payload.capacity) || 20, status: '报名中',
        startAt: start, duration, location: payload.location || '',
        requirements: payload.requirements || {}, createdAt: now()
      };
      recalc(a);
      ACTIVITIES.push(a);
      return success({ ...viewOf(a, openid) });
    }
    case 'activity.close': {
      const a = ACTIVITIES.filter((x) => x.id === String(payload.activityId))[0];
      if (!a) return error('活动不存在');
      a.status = '已关闭';
      return success({ activityId: a.id, status: a.status });
    }
    case 'profile.get':
      return success({ ...PROFILE });
    case 'profile.save': {
      Object.assign(PROFILE, payload, { updatedAt: '2026-11-24' });
      return success({ saved: true, profile: { ...PROFILE } });
    }
    case 'volunteer.stats': {
      // attended 直接取历史签到列表长度，保证与「我的接龙·已签到」分组数量一致
      const attended = attendedOf(openid).length;
      const created = ACTIVITIES.filter((a) => a.creatorOpenid === openid).length;
      return success({ openid, attended, created });
    }
    case 'signup.attended': {
      // 本人已签到活动列表：数量必须与 volunteer.stats.attended 一致
      return success(attendedOf(openid).map((r) => ({ ...r })));
    }
    case 'signup.list': {
      const id = String(payload.activityId || '1');
      return success(SIGNUPS.filter((s) => s.activityId === id).map((s) => ({
        ...s, status: APPLY_TEXT(s.applyState)
      })));
    }
    case 'signup.mine': {
      return success(SIGNUPS.filter((s) => s._openid === openid && ACTIVE_STATES.indexOf(s.applyState) >= 0)
        .map((s) => ({ ...s, status: APPLY_TEXT(s.applyState) })));
    }
    case 'signup.upsert': {
      if (payload.onlyNotify === true && payload.signupId) {
        const own = SIGNUPS.filter((s) => s.signupId === String(payload.signupId) && s._openid === openid)[0];
        if (!own) return error('申请记录不存在或非本人');
        own.notifyWanted = !!payload.notifyWanted;
        own.updatedAt = now();
        return success({ signupId: own.signupId, notifyWanted: own.notifyWanted });
      }
      const activityId = String(payload.activityId || '1');
      const a = ACTIVITIES.filter((x) => x.id === activityId)[0] || ACTIVITIES[0];
      recalc(a);
      // 2026-12-03：手机号必填，已不存在「未绑手机号补录」分支
      if (!payload.phone || !/^1[3-9]\d{9}$/.test(String(payload.phone))) return error('请填写正确的 11 位手机号');
      const exist = SIGNUPS.filter((s) => s.activityId === activityId && s._openid === openid)[0];
      if (exist) {
        const terminal = [APPLY.REJECTED, APPLY.WITHDRAWN, APPLY.CANCELLED].indexOf(exist.applyState) >= 0;
        if (terminal && a.status !== '报名中') return error('当前活动不可再申请');
        Object.assign(exist, {
          name: payload.name, phone: payload.phone, gender: payload.gender, age: Number(payload.age),
          tags: payload.tags || [], selfIntro: payload.selfIntro || '', source: payload.source || 'signup',
          updatedAt: now()
        });
        if (terminal || exist.applyState === APPLY.PENDING) {
          exist.applyState = APPLY.PENDING;
          exist.cancelType = null;
          exist.acceptedAt = null;
        }
        recalc(a); // 覆盖重申后刷新 appliedCount，确保列表/详情拿到派生数据
        return success({ signupId: exist.signupId, seqNo: exist.seqNo, overwritten: true });
      }
      if (a.status !== '报名中') return error('当前活动不可申请');
      const seqNo = appliedCountOf(activityId) + 1;
      const created = signup(`s${Date.now()}`, activityId, openid, payload.name, payload.phone, payload.gender,
        Number(payload.age), payload.tags || [], payload.selfIntro || '', APPLY.PENDING, seqNo, 0,
        { source: payload.source || 'signup', notifyWanted: payload.notifyWanted !== false });
      SIGNUPS.push(created);
      recalc(a); // 新申请进入待录用，刷新 appliedCount
      return success({ signupId: created.signupId, seqNo, overwritten: false });
    }
    case 'signup.cancelApply': {
      const s = SIGNUPS.filter((x) => x.signupId === String(payload.signupId) && x._openid === openid)[0];
      if (!s) return error('申请记录不存在或非本人');
      if (s.applyState !== APPLY.PENDING) return error('仅待录用申请可撤回');
      s.applyState = APPLY.WITHDRAWN;
      s.cancelType = '撤回申请';
      s.updatedAt = now();
      recalc(ACTIVITIES.filter((a) => a.id === s.activityId)[0] || ACTIVITIES[0]);
      return success({ signupId: s.signupId, applyState: s.applyState, quotaChanged: false });
    }
    case 'signup.cancelEnroll': {
      const s = SIGNUPS.filter((x) => x.signupId === String(payload.signupId) && x._openid === openid)[0];
      if (!s) return error('报名记录不存在或非本人');
      if (s.applyState !== APPLY.HIRED) return error('仅已录用报名可取消');
      const a = ACTIVITIES.filter((x) => x.id === s.activityId)[0] || ACTIVITIES[0];
      recalc(a);
      if (a.status === '已结束' || a.status === '已关闭') return error('活动已结束，不可取消');
      if (a.startAt - now() <= 3 * HOUR) return error('临近开场不可取消');
      if (ATTENDANCE.some((t) => t.signupId === s.signupId && t.marked)) return error('已签到不可取消');
      s.applyState = APPLY.CANCELLED;
      s.cancelType = '取消报名';
      s.updatedAt = now();
      recalc(a); // 名额 -1，满员自动回程
      return success({ signupId: s.signupId, applyState: s.applyState, signupCount: a.signupCount, status: a.status, quotaChanged: true });
    }
    case 'registration.list': {
      const activityId = String(payload.activityId || '1');
      const rows = SIGNUPS.filter((s) => s.activityId === activityId);
      const activity = ACTIVITIES.filter((a) => a.id === activityId)[0] || ACTIVITIES[0];
      const screen = {};
      rows.forEach((r) => { screen[r.signupId] = screenOne(r, activity.requirements || {}); });
      return success({
        pending: rows.filter((s) => s.applyState === APPLY.PENDING),
        hired: rows.filter((s) => s.applyState === APPLY.HIRED),
        remindable: rows.filter((s) => s.applyState === APPLY.HIRED && s.notifyWanted && TEMPLATE_IDS.some((t) => quotaOf(s._openid, t) > 0)),
        screen
      });
    }
    case 'registration.hire': {
      const s = SIGNUPS.filter((x) => x.signupId === String(payload.signupId))[0];
      if (!s) return error('申请记录不存在');
      if (s.applyState !== APPLY.PENDING) return error('仅待录用申请可录用/驳回');
      const a = ACTIVITIES.filter((x) => x.id === s.activityId)[0] || ACTIVITIES[0];
      recalc(a);
      if (payload.decision === '驳回') {
        s.applyState = APPLY.REJECTED;
        s.updatedAt = now();
        const row = REGISTRATIONS.filter((r) => r.signupId === s.signupId)[0];
        if (row) row.volunteerStatus = '未录用';
        return success({ signupId: s.signupId, applyState: s.applyState, quotaChanged: false });
      }
      if (payload.decision !== '录用') return error('decision 必须为 录用/驳回');
      if (a.status === '已结束' || a.status === '已关闭') return error('活动已结束或关闭，不可录用');
      if (a.signupCount >= a.capacity) return error('名额已满');
      s.applyState = APPLY.HIRED;
      s.acceptedAt = now();
      s.updatedAt = now();
      recalc(a);
      const row = REGISTRATIONS.filter((r) => r.signupId === s.signupId)[0];
      if (row) { row.volunteerStatus = '已录用'; row.matchState = s.matchState === '待消歧' ? '待消歧' : '已匹配'; }
      return success({ signupId: s.signupId, applyState: s.applyState, signupCount: a.signupCount, quotaChanged: true });
    }
    case 'registration.cancelHire': {
      const s = SIGNUPS.filter((x) => x.signupId === String(payload.signupId))[0];
      if (!s) return error('申请记录不存在');
      if (s.applyState !== APPLY.HIRED) return error('仅已录用记录可取消录用');
      const a = ACTIVITIES.filter((x) => x.id === s.activityId)[0] || ACTIVITIES[0];
      s.applyState = APPLY.PENDING;
      s.acceptedAt = null;
      s.updatedAt = now();
      const row = REGISTRATIONS.filter((r) => r.signupId === s.signupId)[0];
      if (row) row.volunteerStatus = '未录用';
      recalc(a);
      return success({ signupId: s.signupId, applyState: s.applyState, signupCount: a.signupCount, status: a.status, quotaChanged: true });
    }
    case 'registration.batchConfirm': {
      const ids = payload.signupIds || [];
      let hired = 0; let rejected = 0; const failed = [];
      for (const id of ids) {
        const r = await mockHandler('registration.hire', { signupId: id, decision: payload.decision });
        if (r.status !== 'success') failed.push({ signupId: id, reason: r.message });
        else if (payload.decision === '录用') hired += 1; else rejected += 1;
      }
      return success({ count: ids.length, hired, rejected, failed }, failed.length ? { status: 'fallback', message: `${failed.length} 条未处理，请人工核对` } : {});
    }
    case 'registration.revert': {
      const ids = payload.signupIds || (payload.signupId ? [payload.signupId] : []);
      let reverted = 0;
      ids.forEach((id) => {
        const s = SIGNUPS.filter((x) => x.signupId === String(id))[0];
        if (!s || [APPLY.HIRED, APPLY.REJECTED].indexOf(s.applyState) < 0) return;
        s.applyState = APPLY.PENDING;
        s.acceptedAt = null;
        s.updatedAt = now();
        reverted += 1;
      });
      ids.forEach((id) => {
        const s = SIGNUPS.filter((x) => x.signupId === String(id))[0];
        if (s) recalc(ACTIVITIES.filter((a) => a.id === s.activityId)[0] || ACTIVITIES[0]);
      });
      return success({ reverted });
    }
    case 'registration.cancellations': {
      const activityId = String(payload.activityId || '1');
      return success(SIGNUPS.filter((s) => s.activityId === activityId && [APPLY.WITHDRAWN, APPLY.CANCELLED].indexOf(s.applyState) >= 0).map((s) => ({
        signupId: s.signupId, name: s.name, phone: s.phone, cancelType: s.cancelType, updatedAt: s.updatedAt
      })));
    }
    case 'registration.search': {
      // 只按手机号前缀匹配；name 入参一律忽略（spec §5.2）
      const prefix = String(payload.phone || '').trim();
      if (!prefix) return success([]);
      const activityId = String(payload.activityId || '1');
      return success(SIGNUPS.filter((s) => s.activityId === activityId && String(s.phone || '').indexOf(prefix) === 0)
        .map((s) => ({ ...s, status: APPLY_TEXT(s.applyState) })));
    }
    case 'registration.screen': {
      const activity = ACTIVITIES.filter((a) => a.id === String(payload.activityId || '1'))[0] || ACTIVITIES[0];
      const map = {};
      SIGNUPS.filter((s) => s.activityId === activity.id).forEach((r) => { map[r.signupId] = screenOne(r, activity.requirements || {}); });
      return success(map);
    }
    case 'agent.match': {
      if (forceFallback) {
        return {
          status: 'fallback',
          data: MATCH_RESULT.map(({ quote, ...r }) => ({ ...r, quote: '', unverified: true })),
          message: '自述语义解析不可用', node_name: 'agent_match', latency_ms: 15000
        };
      }
      return success(MATCH_RESULT);
    }
    case 'agent.diff': {
      const rows = SIGNUPS.filter((s) => s.activityId === String(payload.activityId || '1'));
      const data = {
        notRegistered: rows.filter((s) => s.applyState === APPLY.REJECTED).map((s) => ({ name: s.name, phone: s.phone })),
        ambiguous: rows.filter((s) => s.matchState === '待消歧').map((s) => ({ name: s.name, phone: s.phone, signupId: s.signupId })),
        script: forceFallback ? '请未确认的同学尽快与管理员核对手机号与到场时间。' : '各位同学好，请还未确认报名的同学核对手机号并回复，谢谢！'
      };
      return success(data, forceFallback ? { status: 'fallback', message: '话术生成降级为模板' } : {});
    }
    case 'attendance.list': {
      const id = String(payload.activityId || '1');
      return success(ATTENDANCE.filter((a) => a.activityId === id).map((a) => ({ ...a })));
    }
    case 'attendance.mark': {
      const row = ATTENDANCE.filter((r) => r.signupId === String(payload.signupId))[0];
      if (!row) return error('考勤记录不存在');
      row.marked = !!payload.marked;
      row.markedBy = getOpenid();
      row.markedAt = row.marked ? now() : null;
      recalc(ACTIVITIES.filter((a) => a.id === row.activityId)[0] || ACTIVITIES[0]);
      return success({ signupId: row.signupId, marked: row.marked });
    }
    case 'hours.list': {
      const id = String(payload.activityId || '1');
      return success(SERVICE_HOURS.filter((h) => h.activityId === id).map((h) => ({ ...h })));
    }
    case 'hours.backfill': {
      // 2026-12-03 新增：i 志愿签到失败 → 管理员事后补录志愿时长
      const phone = String(payload.phone || '').trim();
      if (!/^1[3-9]\d{9}$/.test(phone)) return error('请输入 11 位手机号');
      const activityId = String(payload.activityId || '1');
      const hours = Number(payload.hours);
      if (!hours || hours <= 0 || hours > 24) return error('补录时长需在 0–24 小时之间');
      const rows = SIGNUPS.filter((s) => s.activityId === activityId && s.phone === phone);
      if (rows.length === 0) return error('未找到该手机号的报名记录，无法补录');
      if (rows.length > 1) return error('同手机号存在多条记录，请先消歧再补录');
      const row = rows[0];
      if (row.applyState !== APPLY.HIRED) return error('仅已录用人员可补录志愿时长');
      const rec = {
        id: `h${Date.now()}`, activityId, signupId: row.signupId, name: row.name, phone,
        hours, reason: String(payload.reason || '签到失败，事后补录').slice(0, 100),
        markedBy: getOpenid(), createdAt: now()
      };
      SERVICE_HOURS.push(rec);
      return success({ ...rec });
    }
    case 'reminder.preview': {
      const templateId = payload.templateId || TEMPLATE_IDS[0];
      const pool = SIGNUPS.filter((s) => s.activityId === String(payload.activityId || '1') && s.applyState === APPLY.HIRED);
      const sendable = pool.filter((s) => s.notifyWanted && quotaOf(s._openid, templateId) > 0);
      const manual = pool.filter((s) => !(s.notifyWanted && quotaOf(s._openid, templateId) > 0));
      return success({
        sendable: sendable.length, manual: manual.length,
        sendableList: sendable.map((s) => ({ name: s.name, phone: s.phone })),
        manualList: manual.map((s) => ({ name: s.name, phone: s.phone, reason: s.notifyWanted ? '额度不足' : '未选择接收通知' }))
      });
    }
    case 'reminder.send': {
      const templateId = payload.templateId || TEMPLATE_IDS[0];
      const pool = SIGNUPS.filter((s) => s.activityId === String(payload.activityId || '1') && s.applyState === APPLY.HIRED && s.notifyWanted && quotaOf(s._openid, templateId) > 0);
      let sent = 0;
      pool.forEach((s) => {
        const key = `${s._openid}|${templateId}`;
        if ((SUBSCRIPTIONS[key] || 0) > 0) { SUBSCRIPTIONS[key] -= 1; sent += 1; }
      });
      return success({ sent, failed: 0, manual: 0 });
    }
    case 'subscription.grant': {
      const state = String(payload.state || 'reject');
      const templateId = String(payload.templateId || TEMPLATE_IDS[0]);
      const key = `${openid}|${templateId}`;
      if (state === 'accept') SUBSCRIPTIONS[key] = (SUBSCRIPTIONS[key] || 0) + 1;
      else SUBSCRIPTIONS[key] = 0;
      return success({ granted: state === 'accept', quota: SUBSCRIPTIONS[key], templateId, state });
    }
    case 'health.llm':
      return success({ ok: !forceFallback, model: 'deepseek-chat' });
    default:
      return error(`未实现的action: ${action}`);
  }
};
