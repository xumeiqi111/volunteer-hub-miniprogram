// cloudfunctions/seed-demo/index.js
// 演示数据生成器：一次性向云数据库写入两个活动 + 对应数量的「已录用」报名记录，
// 使管理端首页直接显示「满员」与「只剩 1 个名额」两种状态；
// 并给「剩 1 名额」活动补若干「待录用」申请，供「AI 录用建议」页演示排序与引用高亮。
//
// 使用：微信开发者工具 → 云开发 → 云函数 → seed-demo → 上传部署 → 测试调用。
// 参数：
//   {}                        默认：清理旧演示数据后重建两个活动（20 人满员 / 10 人剩 1，含待录用申请）
//   { "clean": true }         只清理本函数生成的演示数据，不重建
//   { "full": 20, "remain": 10, "pending": 5 }  自定义名额与待录用申请数
//   { "volunteer": true }            为指定手机号的真实志愿者账号造 待录用/已录用/已签到 数据
//   { "volunteer": true, "phone": "13000000000", "name": "demo-user" }  指定志愿者（默认即此账号）
//   { "volunteer": true, "clean": true }  只清理志愿者演示数据
// 注意：志愿者模式要求该手机号已在 users 集合建档（对方登录并保存过档案），否则返回明确提示。
//
// 安全：只操作带 demoTag:'seed-demo' 标记的文档，且活动创建者固定为当前调用者 openid，
//       清理时只删自己造的，绝不触碰真实活动数据。

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const DEMO_TAG = 'seed-demo';
const APPLY = { PENDING: '待录用', HIRED: '已录用', REJECTED: '未录用', WITHDRAWN: '已撤回申请', CANCELLED: '已取消报名' };
const HOUR = 60 * 60 * 1000;

// 演示志愿者姓名池（仅用于本机演示，非真实个人信息）
const NAMES = [
  '林晓', '陈雨', '王磊', '李娜', '张敏', '刘洋', '赵静', '黄鹏', '周婷', '吴昊',
  '徐莉', '孙浩', '马超', '朱琳', '胡杰', '郭强', '何燕', '高翔', '罗雪', '梁晨',
  '宋薇', '郑毅', '谢婷', '唐辉', '韩璐', '冯刚', '于洋', '董洁', '萧然', '程远'
];
const TAGS_POOL = ['耐心细致', '沟通能力好', '体力较好', '有经验', '熟悉摄影', '擅长组织', '责任心强', '时间灵活'];
const SELF_INTRO = [
  '希望参与校园志愿服务，为同学们出一份力。',
  '有相关志愿经历，做事认真负责，能按时到岗。',
  '性格开朗，善于沟通，愿意配合团队完成任务。',
  '时间比较充裕，可以全程参与并协助现场秩序。'
];

// 供「AI 录用建议」演示的「待录用」候选人：自述含可逐字命中的原文片段，便于展示引用高亮
const PENDING_CANDIDATES = [
  { name: '林晓', tags: ['耐心细致', '有经验', '责任心强'], selfIntro: '有两年图书馆志愿经历，熟悉图书分类与上架流程，做事耐心细致，能按时到岗。' },
  { name: '陈雨', tags: ['沟通能力好', '擅长组织'], selfIntro: '性格开朗善于沟通，曾在班级负责活动组织，愿意配合团队完成现场整理。' },
  { name: '王磊', tags: ['体力较好', '时间灵活'], selfIntro: '时间比较充裕，可以全程参与，愿意协助图书搬运与阅览区秩序维护。' },
  { name: '李娜', tags: ['耐心细致', '熟悉摄影'], selfIntro: '喜欢安静的整理工作，做事认真负责，也希望用镜头记录志愿活动。' },
  { name: '张敏', tags: ['有经验', '责任心强'], selfIntro: '之前在社区做过图书整理，熟悉归位流程，做事踏实有责任心。' },
  { name: '刘洋', tags: ['时间灵活'], selfIntro: '课余时间较多，希望参与志愿服务，为同学们出一份力。' }
];

const nowDate = () => new Date(Date.now());

// 生成一条「已录用」报名记录
// 注意：报名人数只统计 applyState='已录用' 的记录条数，与 _openid 是谁无关。
// 这里刻意用「假 openid」而非真人 openid，避免管理员/志愿者本人被判定成已报名，
// 从而污染「我的接龙」「我的申请状态」等本人视角。
function makeSignup(activityId, index, startAt) {
  const name = NAMES[index % NAMES.length];
  const phoneTail = String(10000000 + index).slice(-8);
  return {
    activityId,
    _openid: 'seed_demo_vol_' + String(index).padStart(3, '0'),
    name,
    phone: '138' + phoneTail,
    gender: index % 3 === 0 ? '女' : '男',
    age: 18 + (index % 6),
    tags: [TAGS_POOL[index % TAGS_POOL.length], TAGS_POOL[(index + 3) % TAGS_POOL.length]],
    selfIntro: SELF_INTRO[index % SELF_INTRO.length],
    source: 'seed-demo',
    applyState: APPLY.HIRED,
    seqNo: index + 1,
    appliedAt: new Date(startAt - (30 - index) * 3600 * 1000),
    acceptedAt: new Date(startAt - (20 - index) * 3600 * 1000),
    notifyWanted: false,
    cancelType: null,
    matchState: '已匹配',
    demoTag: DEMO_TAG,
    createdAt: nowDate(),
    updatedAt: nowDate()
  };
}

// 生成一条「待录用」申请，供 agent.match 作为候选池；不计入报名人数（只统计「已录用」）
function makePendingSignup(activityId, index, startAt) {
  const c = PENDING_CANDIDATES[index % PENDING_CANDIDATES.length];
  return {
    activityId,
    _openid: 'seed_demo_pend_' + String(index).padStart(3, '0'),
    name: c.name,
    phone: '139' + String(20000000 + index).slice(-8),
    gender: index % 2 === 0 ? '女' : '男',
    age: 18 + (index % 6),
    tags: c.tags,
    selfIntro: c.selfIntro,
    source: 'seed-demo',
    applyState: APPLY.PENDING,
    seqNo: 1000 + index,
    appliedAt: new Date(startAt - (12 - index) * 3600 * 1000),
    notifyWanted: false,
    cancelType: null,
    matchState: '待匹配',
    demoTag: DEMO_TAG,
    createdAt: nowDate(),
    updatedAt: nowDate()
  };
}

// =====================================================================
// 志愿者视角演示数据：为「指定手机号的真实志愿者账号」造 待录用 / 已录用 / 已签到
// 关键：报名与考勤的 _openid 必须是该志愿者本人的真实 openid，否则本人视角看不到；
//       因此先按 phone 在 users 集合反查 openid（前提是对方已登录并保存过档案）。
// 数据口径（与线上一致）：
//   我的接龙·待录用 = signups 中本人 applyState='待录用'
//   我的接龙·已录用 = signups 中本人 applyState='已录用'（含已签到的历史活动）
//   我的接龙·已签到 = attendance 中本人 marked=true 且 type!=='backfill'
//   首页志愿林数字  = volunteer.stats.attended，与「已签到」同源
// =====================================================================
const VOL_TAG = 'seed-demo-vol';

const VOL_ACTIVITIES = [
  { title: '社区敬老陪伴服务', state: 'pending', capacity: 6, others: 2, days: 5, duration: 120, location: '学校东门集合', skill: '耐心细致', desc: '前往社区养老服务中心陪伴老人聊天、读报，协助工作人员开展文娱活动。' },
  { title: '校园迎新引导志愿', state: 'pending', capacity: 8, others: 3, days: 6, duration: 180, location: '学校正门广场', skill: '沟通能力好', desc: '在迎新点为新生及家长提供路线引导、行李搬运与报到咨询协助。' },
  { title: '图书馆阅览区整理', state: 'hired', capacity: 5, others: 2, days: 4, duration: 90, location: '图书馆一楼服务台', skill: '耐心细致', desc: '协助图书馆完成图书上架、归位与阅览区整理，为同学们营造有序的阅览环境。' },
  { title: '校园绿植养护行动', state: 'hired', capacity: 4, others: 1, days: 7, duration: 120, location: '校园绿化区', skill: '责任心强', desc: '分组负责校园绿化带的浇水、除草与枯枝清理，共同维护校园绿化。' },
  { title: '社区环保宣传日', state: 'attended', capacity: 6, others: 3, days: -7, duration: 120, location: '社区活动中心', skill: '沟通能力好', desc: '在社区开展垃圾分类与节能宣传，向居民发放宣传资料并讲解分类要点。' },
  { title: '敬老院新春慰问', state: 'attended', capacity: 6, others: 2, days: -14, duration: 150, location: '夕阳红敬老院', skill: '耐心细致', desc: '组织新春慰问演出与陪伴服务，为敬老院老人送去节日问候。' }
];

async function cleanVolunteer() {
  const oldActs = await db.collection('activities').where({ demoTag: VOL_TAG }).get();
  const oldIds = (oldActs.data || []).map((a) => a._id);
  let removedSignups = 0, removedAttendance = 0, removedActs = 0;
  for (const id of oldIds) {
    const rs = await db.collection('signups').where({ activityId: id, demoTag: VOL_TAG }).remove();
    removedSignups += (rs && rs.stats && rs.stats.removed) || 0;
    const ra = await db.collection('attendance').where({ activityId: id, demoTag: VOL_TAG }).remove();
    removedAttendance += (ra && ra.stats && ra.stats.removed) || 0;
  }
  if (oldIds.length) {
    const r = await db.collection('activities').where({ demoTag: VOL_TAG }).remove();
    removedActs = (r && r.stats && r.stats.removed) || 0;
  }
  return { removedSignups, removedAttendance, removedActs };
}

async function seedVolunteer(callerOpenid, event, ms) {
  const phone = String(event.phone || '13800000000').trim();
  const name = String(event.name || 'demo-user').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    return { ok: false, action: 'seedVolunteer', message: 'phone 需为 11 位手机号', latency_ms: Date.now() - ms };
  }
  const ur = await db.collection('users').where({ phone }).limit(5).get();
  const u = (ur.data || [])[0];
  if (!u || !u._openid) {
    return {
      ok: false, action: 'seedVolunteer',
      message: '未找到手机号为 ' + phone + ' 的用户档案。请先用该志愿者账号登录小程序并保存一次档案（写入手机号），再重新运行本函数。',
      latency_ms: Date.now() - ms
    };
  }
  const volOpenid = u._openid;

  const cleaned = await cleanVolunteer();
  if (event.clean === true) {
    return { ok: true, action: 'cleanVolunteer', cleaned, latency_ms: Date.now() - ms };
  }

  const counts = { pending: 0, hired: 0, attended: 0 };
  const activities = [];
  for (let i = 0; i < VOL_ACTIVITIES.length; i++) {
    const cfg = VOL_ACTIVITIES[i];
    const startAt = Date.now() + cfg.days * 24 * HOUR;
    const ar = await db.collection('activities').add({
      data: {
        title: cfg.title,
        desc: cfg.desc,
        creatorOpenid: callerOpenid,
        capacity: cfg.capacity,
        signupCount: cfg.others + (cfg.state === 'pending' ? 0 : 1),
        status: '报名中',
        startAt: new Date(startAt),
        duration: cfg.duration,
        location: cfg.location,
        requirements: { gender: '不限', minAge: 18, maxAge: 25, skills: [cfg.skill] },
        createdAt: nowDate(),
        updatedAt: nowDate(),
        demoTag: VOL_TAG
      }
    });
    const activityId = ar._id;

    // 他人已录用（假 openid，不进本人视角），让活动报名进度自然、志愿者位次合法
    for (let j = 0; j < cfg.others; j++) {
      const other = makeSignup(activityId, i * 7 + j, startAt);
      other.demoTag = VOL_TAG;
      other.seqNo = j + 1;
      await db.collection('signups').add({ data: other });
    }

    const applyState = cfg.state === 'pending' ? APPLY.PENDING : APPLY.HIRED;
    const sr = await db.collection('signups').add({
      data: {
        activityId,
        _openid: volOpenid,
        name,
        phone,
        gender: '女',
        age: 20,
        tags: [cfg.skill, '责任心强'],
        selfIntro: '有志愿服务经历，做事认真负责，能按时到岗并配合团队安排。',
        source: 'signup',
        applyState,
        seqNo: cfg.others + 1,
        appliedAt: new Date(startAt - 5 * 24 * HOUR),
        acceptedAt: applyState === APPLY.HIRED ? new Date(startAt - 4 * 24 * HOUR) : null,
        notifyWanted: true,
        cancelType: null,
        matchState: '已匹配',
        demoTag: VOL_TAG,
        createdAt: nowDate(),
        updatedAt: nowDate()
      }
    });
    const signupId = sr._id;
    if (cfg.state === 'pending') counts.pending += 1;
    else counts.hired += 1; // 已签到活动的报名同样是「已录用」，计入已录用分组
    if (cfg.state === 'attended') {
      counts.attended += 1;
      await db.collection('attendance').add({
        data: {
          activityId,
          signupId,
          _openid: volOpenid,
          name,
          phone,
          marked: true,
          markedBy: callerOpenid,
          markedAt: new Date(startAt + 3600000),
          type: 'mark',
          demoTag: VOL_TAG,
          createdAt: nowDate(),
          updatedAt: nowDate()
        }
      });
    }
    activities.push({ activityId, title: cfg.title, state: cfg.state, signupId, seqNo: cfg.others + 1 });
  }

  return {
    ok: true,
    action: 'seedVolunteer',
    volunteer: { name, phone, openid: volOpenid, role: u.role || 'volunteer' },
    cleaned,
    counts,
    activities,
    expect: {
      mySignups: { '待录用': counts.pending, '已录用': counts.hired, '已签到': counts.attended },
      homeServiceCount: counts.attended
    },
    hint: '已写入。用该志愿者账号进入小程序：「我的接龙」待录用 ' + counts.pending +
      ' / 已录用 ' + counts.hired + '（含 ' + counts.attended + ' 场已签到）/ 已签到 ' + counts.attended +
      '；首页志愿林数字 = ' + counts.attended + '，与已签到同源。下拉刷新即可看到。',
    latency_ms: Date.now() - ms
  };
}

// 清理本函数生成的历史数据（只删带 demoTag 的报名 + 带 demoTag 的活动）
async function cleanDemo() {
  const oldActs = await db.collection('activities').where({ demoTag: DEMO_TAG }).get();
  const oldIds = (oldActs.data || []).map((a) => a._id);
  let removedSignups = 0;
  let removedActs = 0;
  for (const id of oldIds) {
    const r = await db.collection('signups').where({ activityId: id, demoTag: DEMO_TAG }).remove();
    removedSignups += (r && r.stats && r.stats.removed) || 0;
  }
  if (oldIds.length) {
    const r = await db.collection('activities').where({ demoTag: DEMO_TAG }).remove();
    removedActs = (r && r.stats && r.stats.removed) || 0;
  }
  return { removedSignups, removedActs };
}

// 创建一个活动并批量写入 hiredCount 条已录用报名记录
async function createActivityWithHires(creatorOpenid, cfg) {
  const startAt = Date.now() + cfg.startInDays * 24 * HOUR;
  const doc = {
    title: cfg.title,
    desc: cfg.desc,
    creatorOpenid,
    capacity: cfg.capacity,
    signupCount: cfg.hired, // 活动文档上的计数同步写入，前端实际以 signups 聚合为准
    status: '报名中',
    startAt: new Date(startAt),
    duration: cfg.duration,
    location: cfg.location,
    requirements: cfg.requirements || {},
    createdAt: nowDate(),
    updatedAt: nowDate(),
    demoTag: DEMO_TAG
  };
  const r = await db.collection('activities').add({ data: doc });
  const activityId = r._id;
  // 分批插入已录用记录，避免单次过多
  for (let i = 0; i < cfg.hired; i += 20) {
    const batch = [];
    for (let j = i; j < Math.min(i + 20, cfg.hired); j++) {
      batch.push(db.collection('signups').add({ data: makeSignup(activityId, j, startAt) }));
    }
    await Promise.all(batch);
  }
  // 待录用申请：作为 agent.match 候选池，不计入报名人数
  const pendingCount = Math.min(cfg.pending || 0, PENDING_CANDIDATES.length);
  if (pendingCount > 0) {
    const pBatch = [];
    for (let j = 0; j < pendingCount; j++) {
      pBatch.push(db.collection('signups').add({ data: makePendingSignup(activityId, j, startAt) }));
    }
    await Promise.all(pBatch);
  }
  return {
    activityId,
    title: cfg.title,
    capacity: cfg.capacity,
    hired: cfg.hired,
    pending: pendingCount,
    remaining: Math.max(0, cfg.capacity - cfg.hired),
    startAt,
    expectedStatus: cfg.hired >= cfg.capacity ? '已满' : '报名中'
  };
}

exports.main = async (event = {}) => {
  const ms = Date.now();
  try {
    let openid;
    try {
      const ctx = cloud.getWXContext();
      openid = ctx && ctx.OPENID;
    } catch (e) {
      openid = 'seed-demo-admin';
    }
    if (!openid) openid = 'seed-demo-admin';

    if (event.volunteer) {
      return await seedVolunteer(openid, event, ms);
    }

    const cleaned = await cleanDemo();
    if (event.clean === true) {
      return { ok: true, action: 'clean', cleaned, latency_ms: Date.now() - ms };
    }

    const full = Number(event.full) > 0 ? Math.floor(Number(event.full)) : 20;
    const remain = Number(event.remain) > 0 ? Math.floor(Number(event.remain)) : 10;
    const pending = event.pending === undefined ? 5 : Math.max(0, Math.floor(Number(event.pending)));
    const startInDays = Number(event.startInDays) > 0 ? Number(event.startInDays) : 3;

    const a = await createActivityWithHires(openid, {
      title: '校园环境清洁志愿行',
      desc: '组织同学对校园公共区域进行清洁整理，集合后统一分组行动，共同维护整洁的校园环境。',
      capacity: full,
      hired: full,
      pending: 0,
      duration: 120,
      location: '学校正门广场',
      startInDays,
      requirements: { gender: '不限', minAge: 18, maxAge: 25, skills: ['责任心强', '体力较好'] }
    });
    const b = await createActivityWithHires(openid, {
      title: '图书馆图书整理志愿',
      desc: '协助图书馆完成图书上架、归位与阅览区整理，为同学们营造有序的阅览环境。',
      capacity: remain,
      hired: Math.max(0, remain - 1),
      pending,
      duration: 90,
      location: '图书馆一楼服务台',
      startInDays: startInDays + 1,
      requirements: { gender: '不限', minAge: 18, maxAge: 25, skills: ['耐心细致'] }
    });

    return {
      ok: true,
      action: 'seed',
      creatorOpenid: openid,
      cleaned,
      activities: [a, b],
      hint: '两个活动已写入：满员活动报名人数=名额；剩 1 名额活动报名人数=名额-1，并含 ' + b.pending + ' 条「待录用」申请，进入该活动「录用建议」即可看到排序与引用高亮。回到小程序下拉刷新即可看到。',
      latency_ms: Date.now() - ms
    };
  } catch (e) {
    return { ok: false, message: (e && e.message) || String(e), latency_ms: Date.now() - ms };
  }
};
