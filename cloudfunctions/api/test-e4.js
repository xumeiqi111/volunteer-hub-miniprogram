// 批次 E4 云函数桩测试：内存假 wx-server-sdk + 假 https（拦截 LLM 请求）
// 测「规则」不测「死值」：引用 substring 校验 / 超时与解析失败降级 / 缺 Key 降级 /
// 分批上限 / 权限 / 隐私最小化（prompt 不含姓名手机号）/ 返回不含 Key
// 运行：node test-e4.js（无需安装 wx-server-sdk、不访问真实网络）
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

// ---------- 假 HTTPS：拦截 LLM 请求 ----------
let llmHandler = null;   // (parsedBody, options, req) => { statusCode, body } | { __timeout:true } | { __error:'...' }
let llmCalls = [];
https.request = function (options, cb) {
  const req = new EventEmitter();
  let raw = '';
  req._timeout = null;
  req.setTimeout = function (ms) { req._timeout = ms; return req; };
  req.destroy = function (err) { if (err) req.emit('error', err); return req; };
  req.end = function (chunk) {
    raw += chunk || '';
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) {}
    llmCalls.push({ options, body: parsed, timeout: req._timeout });
    let outcome;
    try { outcome = llmHandler ? llmHandler(parsed, options, req) : { statusCode: 500, body: '{}' }; }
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
        process.nextTick(() => {
          res.emit('data', (outcome && outcome.body) || '');
          res.emit('end');
        });
      }
    });
  };
  return req;
};
const llmContent = (content) => ({
  statusCode: 200,
  body: JSON.stringify({ model: 'deepseek-chat', choices: [{ message: { role: 'assistant', content } }] })
});
const llmJson = (obj) => llmContent(typeof obj === 'string' ? obj : JSON.stringify(obj));

process.env.TEMPLATE_IDS = 'T1,T2,T3';
process.env.DEEPSEEK_API_KEY = 'test-key-e4-secret';
const handler = require('./index').main;

// ---------- 断言 ----------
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
    { _id: 'u-vol', _openid: 'v1', role: 'volunteer' }
  ];
  store.activities = [
    {
      _id: 'a1', title: '社区环保清洁', desc: '清理园区垃圾，宣传环保理念', capacity: 3, signupCount: 1, status: '报名中',
      startAt: new Date(now + 72 * H), duration: 120, location: '南门', creatorOpenid: 'mgr',
      requirements: { gender: '不限', minAge: 18, maxAge: 60, requiredTags: ['环保', '沟通'], other: '需耐心' },
      createdAt: new Date(now)
    },
    {
      _id: 'a2', title: '敬老院陪伴', desc: '陪伴老人聊天', capacity: 5, signupCount: 0, status: '报名中',
      startAt: new Date(now + 48 * H), duration: 120, location: '敬老院', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    },
    {
      _id: 'a3', title: '图书馆整理', desc: '整理书架', capacity: 1, signupCount: 1, status: '报名中',
      startAt: new Date(now + 24 * H), duration: 90, location: '图书馆', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    },
    {
      _id: 'a4', title: '大型招募', desc: '', capacity: 50, signupCount: 0, status: '报名中',
      startAt: new Date(now + 96 * H), duration: 120, location: '操场', creatorOpenid: 'mgr',
      requirements: {}, createdAt: new Date(now)
    }
  ];
  const S = (id, aid, oid, state, name, phone, extra = {}) => ({
    _id: id, activityId: aid, _openid: oid, applyState: state, name, phone,
    gender: '女', age: 20, tags: extra.tags === undefined ? [] : extra.tags,
    selfIntro: extra.selfIntro === undefined ? '' : extra.selfIntro,
    source: 'signup', notifyWanted: true, matchState: extra.matchState || '已匹配', seqNo: 1,
    appliedAt: new Date(now - 10 * H), acceptedAt: null, updatedAt: new Date(now - 10 * H)
  });
  const rows = [
    S('m1', 'a1', 'u1', '待录用', '林小满', '13800000021', { tags: ['环保'], selfIntro: '参加过校园绿化活动，熟悉园区路线。' }),
    S('m2', 'a1', 'u2', '待录用', '李四', '13800000022', { tags: ['沟通'], selfIntro: '喜欢和人交流，愿意陪伴老人和孩子。' }),
    S('m3', 'a1', 'u3', '待录用', '周禾', '13800000023', { tags: ['陪伴'], selfIntro: '对环保有兴趣，愿意在周末参加志愿活动。' }),
    S('m4', 'a1', 'u4', '已录用', '甲', '13800000024', { tags: ['环保'], selfIntro: '已录用的不进入建议名单' }),
    S('m5', 'a1', 'u5', '未录用', '乙', '12345', { selfIntro: '' }),
    S('m6', 'a1', 'u6', '未录用', '丙', '13800000026', { matchState: '待消歧' }),
    // a3：只有已录用、无差异
    S('h1', 'a3', 'u7', '已录用', '丁', '13800000027', { selfIntro: '' })
  ];
  for (let i = 1; i <= 31; i += 1) {
    rows.push(S(`b${i}`, 'a4', `ub${i}`, '待录用', `候选${i}`, `138000001${String(i).padStart(2, '0')}`, { tags: ['通用'], selfIntro: `自述${i}` }));
  }
  store.signups = rows;
  store.attendance = [
    { _id: 'att1', activityId: 'a1', signupId: 'm4', _openid: 'u4', marked: true, type: 'mark', markedBy: 'mgr', markedAt: new Date(now) },
    { _id: 'att2', activityId: 'a1', signupId: 'm4', _openid: 'u4', marked: false, type: 'backfill', hours: 2, reason: '签到失败', markedBy: 'mgr', createdAt: new Date(now) },
    { _id: 'att3', activityId: 'a1', signupId: 'm1', _openid: 'u1', marked: true, type: 'mark', markedBy: 'mgr', markedAt: new Date(now) } // 非已录用，不计到勤
  ];
  store.subscriptions = [];
}

async function run() {
  await seed();

  // ===== 1. 权限 / 入参 =====
  for (const action of ['agent.match', 'agent.diff', 'agent.review', 'agent.copy']) {
    llmHandler = () => llmJson([]);
    const r = await call(action, { activityId: 'a1' }, 'v1');
    assert(r.status === 'error' && r.message.indexOf('无权限') >= 0, `${action} 志愿者调用被拒`);
  }
  let r = await call('agent.match', {}, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('缺少活动 ID') >= 0, 'match 缺 activityId 报错');
  r = await call('agent.match', { activityId: 'nope' }, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('活动不存在') >= 0, 'match 活动不存在报错');

  // ===== 2. agent.match 正常路径（引用 substring 校验通过 + 分数排序 + 字段齐全）=====
  llmCalls = [];
  llmHandler = () => llmJson([
    { signupId: 'm2', score: 88, reason: '沟通标签与岗位匹配，自述体现交流意愿', quote: '喜欢和人交流' },
    { signupId: 'm1', score: 94, reason: '环保标签与优先技能一致，有绿化经验', quote: '参加过校园绿化活动' },
    { signupId: 'm3', score: 70, reason: '自述提及对环保有兴趣', quote: '对环保有兴趣' }
  ]);
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.node_name === 'agent_match', 'match 成功 + 节点名 agent_match');
  assert(Array.isArray(r.data) && r.data.length === 3, '只返回待录用候选（3 条）');
  assert(r.data.map((x) => x.signupId).join(',') === 'm1,m2,m3', '按 score 降序排序');
  assert(r.data.every((x) => x.unverified === false && x.quote && x.selfIntro.indexOf(x.quote) >= 0), '引用均在该志愿者 selfIntro 中 substring 命中');
  assert(r.data.every((x) => ['signupId', 'phone', 'name', 'score', 'reason', 'selfIntro', 'quote', 'unverified'].every((k) => k in x)), '契约字段齐全');
  assert(r.data.every((x) => Array.isArray(x.tags) && !!x.avatar), '前端渲染字段 tags/avatar 齐备');
  assert(llmCalls.length === 1, '≤30 人单次调用');
  const promptStr = JSON.stringify(llmCalls[0].body);
  assert(promptStr.indexOf('13800000021') < 0 && promptStr.indexOf('林小满') < 0, '★ 发给 LLM 的 prompt 不含手机号/姓名（隐私最小化）');
  assert(llmCalls[0].timeout > 0 && llmCalls[0].timeout <= 8000, '★ LLM 超时参数 ≤ 8s');
  assert(llmCalls[0].body.model === 'deepseek-chat' && llmCalls[0].body.stream === false, '请求 DeepSeek chat/completions 格式正确');

  // ===== 3. 引用伪造（quote 不在 selfIntro 中）→ 清空 quote + unverified=true + 只保留标签理由 =====
  llmHandler = () => llmJson([
    { signupId: 'm1', score: 95, reason: 'LLM 编造的理由：国际峰会经验', quote: '我参与过国际环保峰会' },
    { signupId: 'm2', score: 80, reason: '正常理由', quote: '喜欢和人交流' },
    { signupId: 'm3', score: 75, reason: '正常理由3', quote: '对环保有兴趣' }
  ]);
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  const m1 = r.data.filter((x) => x.signupId === 'm1')[0];
  assert(r.status === 'success', '部分引用未通过仍为 success（带未校验角标）');
  assert(m1 && m1.unverified === true && m1.quote === '', '★ 编造引用不通过：quote 清空 + unverified=true');
  assert(m1 && m1.reason.indexOf('LLM 编造的理由') < 0 && m1.reason.indexOf('标签') >= 0, '★ 引用未通过时 reason 只保留标签理由');

  // ===== 4. 超时 → fallback（仅标签匹配、全部 quote 空、message 固定）=====
  llmHandler = () => ({ __timeout: true });
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' && r.message === '自述语义解析不可用', '超时 → fallback + 固定文案');
  assert(Array.isArray(r.data) && r.data.length === 3, 'fallback 仍返回候选数组（非 null）');
  assert(r.data.every((x) => x.unverified === true && x.quote === ''), 'fallback 全部未校验、无引用');
  assert(r.data[0].signupId === 'm1' && r.data[2].signupId === 'm3', 'fallback 按结构化标签分排序');

  // ===== 5. 缺 Key：不发起网络请求，直接 fallback =====
  process.env.DEEPSEEK_API_KEY = '';
  llmCalls = [];
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' && r.message === '自述语义解析不可用', '缺 Key → fallback');
  assert(llmCalls.length === 0 && Array.isArray(r.data) && r.data.length === 3, '缺 Key 不发网络请求且返回兜底名单');
  process.env.DEEPSEEK_API_KEY = 'test-key-e4-secret';

  // ===== 6. 解析失败 / 空结果 / HTTP 错误 / 网络错误 → fallback =====
  llmHandler = () => llmJson('这不是 JSON');
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' && r.message === '自述语义解析不可用', 'LLM 非 JSON → fallback');
  llmHandler = () => llmJson([]);
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback', 'LLM 空数组 → fallback');
  llmHandler = () => ({ statusCode: 500, body: '{}' });
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' && r.message === '自述语义解析不可用', 'LLM HTTP 500 → fallback');
  llmHandler = () => ({ __error: 'ECONNEREFUSED' });
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback', 'LLM 网络错误 → fallback');

  // ===== 7. markdown 代码块包裹 JSON 可解析；LLM 漏返回的候选保留标签兜底 =====
  llmHandler = () => llmJson('```json\n[{"signupId":"m1","score":90,"reason":"有绿化经验","quote":"参加过校园绿化活动"}]\n```');
  r = await call('agent.match', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success', '代码块包裹的 JSON 可解析');
  const mm1 = r.data.filter((x) => x.signupId === 'm1')[0];
  assert(mm1 && mm1.unverified === false && mm1.quote === '参加过校园绿化活动', '单条命中生效');
  assert(r.data.filter((x) => x.unverified).length === 2, 'LLM 漏返回的候选保留标签兜底（不丢弃）');

  // ===== 8. 人数 > 30 分批（每批 10 条）=====
  llmCalls = [];
  llmHandler = (body) => {
    const content = body.messages[1].content;
    const ids = [];
    const re = /"signupId":"([a-zA-Z0-9_-]+)"/g;
    let m;
    while ((m = re.exec(content))) ids.push(m[1]);
    return llmJson(ids.map((id) => ({ signupId: id, score: 80, reason: '批处理', quote: '' })));
  };
  r = await call('agent.match', { activityId: 'a4' }, 'mgr');
  assert(r.status === 'success', '>30 人分批调用成功');
  assert(llmCalls.length === 4, '★ 31 人分 4 批（10/10/10/1）');
  assert(llmCalls.every((c) => (c.body.messages[1].content.match(/"signupId":"[a-zA-Z0-9_-]+"/g) || []).length <= 10), '每批 ≤ 10 人');
  assert(r.data.length === 31, '31 人结果全部返回');

  // ===== 9. agent.diff：差异确定性计算 + LLM 话术 =====
  llmCalls = [];
  llmHandler = () => llmJson('各位同学好，请未确认的同学尽快联系管理员核对手机号。');
  r = await call('agent.diff', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.node_name === 'agent_diff', 'diff 成功 + 节点名');
  assert(r.data.notRegistered.length === 2 && r.data.notRegistered.every((x) => x.name && 'phone' in x), 'notRegistered 列出未录用');
  assert(r.data.ambiguous.length === 1 && r.data.ambiguous[0].signupId === 'm6', 'ambiguous 列出待消歧');
  assert(r.data.pendingPhone.length === 1 && r.data.pendingPhone[0].signupId === 'm5', 'pendingPhone 列出手机号缺失/非法');
  assert(r.data.script === '各位同学好，请未确认的同学尽快联系管理员核对手机号。', 'script 使用 LLM 话术');
  const diffPrompt = JSON.stringify(llmCalls[0].body);
  assert(diffPrompt.indexOf('13800000026') < 0, '★ diff prompt 不含手机号');

  // ===== 10. agent.diff 超时 → template 兜底 + fallback =====
  llmHandler = () => ({ __timeout: true });
  r = await call('agent.diff', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' && r.message === '话术生成降级为模板', 'diff 超时 → fallback + 固定文案');
  assert(r.data.script.indexOf('社区环保清洁') >= 0 && r.data.script.indexOf('尚未确认报名') >= 0, '模板话术含活动名与差异数');
  assert(r.data.notRegistered.length === 2 && r.data.ambiguous.length === 1, '降级仍返回完整差异数据');

  // ===== 11. agent.diff 无差异：不调用 LLM =====
  llmCalls = [];
  llmHandler = () => { throw new Error('不应调用 LLM'); };
  r = await call('agent.diff', { activityId: 'a3' }, 'mgr');
  assert(r.status === 'success' && r.data.script === '' && llmCalls.length === 0, '无差异不调用 LLM');

  // ===== 12. agent.review：确定性统计，不调 LLM =====
  llmCalls = [];
  llmHandler = () => { throw new Error('review 不应调用 LLM'); };
  r = await call('agent.review', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.node_name === 'agent_review', 'review 成功 + 节点名');
  assert(r.data.stats.applied === 6 && r.data.stats.hired === 1 && r.data.stats.attended === 1, '★ 复盘口径：申请 6 / 录用 1 / 到勤 1（非已录用签到不计）');
  assert(r.data.stats.attendanceRate === 100, '到勤率 = 到勤 / 录用');
  assert(r.data.stats.backfillHours === 2 && r.data.stats.backfillCount === 1, '补录时长单独统计');
  assert(r.data.chart.funnel.length === 3 && r.data.chart.funnel[0].value === 6 && r.data.chart.funnel[2].value === 1, '漏斗图数据正确');
  assert(r.data.summary.indexOf('社区环保清洁') >= 0 && r.data.summary.indexOf('补录志愿时长 2 小时') >= 0, '模板总结含关键数与活动名');
  assert(llmCalls.length === 0, '★ review 不调用 LLM（图表 + 模板总结）');

  // ===== 13. agent.copy：LLM 润色成功 / 超时降级模板 =====
  llmCalls = [];
  llmHandler = () => llmJson('【招募】一起参与社区环保清洁，周末南门集合，期待你的加入！');
  r = await call('agent.copy', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'success' && r.data.source === 'llm' && r.data.copy.indexOf('环保清洁') >= 0, 'copy LLM 润色成功');
  llmHandler = () => ({ __timeout: true });
  r = await call('agent.copy', { activityId: 'a1' }, 'mgr');
  assert(r.status === 'fallback' && r.data.source === 'template' && r.message === '文案生成降级为模板', 'copy 超时 → 模板兜底');
  assert(r.data.copy.indexOf('社区环保清洁') >= 0 && r.data.copy.indexOf('南门') >= 0, '模板含活动名与地点');

  // ===== 14. health.llm：不依赖 openid；缺 Key / 超时 → error =====
  llmCalls = [];
  llmHandler = () => llmJson('ok');
  currentOpenid = '';
  r = await handler({ action: 'health.llm' });
  seenResponses.push(JSON.stringify(r));
  assert(r.status === 'success' && r.data.llm_reachable === true && typeof r.latency_ms === 'number', 'health.llm 可达（无需 openid）');
  assert(r.node_name === 'health_llm', 'health.llm 节点名');
  process.env.DEEPSEEK_API_KEY = '';
  r = await call('health.llm', {}, '');
  assert(r.status === 'error' && r.message.indexOf('DEEPSEEK_API_KEY') >= 0, 'health.llm 缺 Key → error 且点明变量名');
  process.env.DEEPSEEK_API_KEY = 'test-key-e4-secret';
  llmHandler = () => ({ __timeout: true });
  r = await call('health.llm', {}, '');
  assert(r.status === 'error' && /不可达|超时/.test(r.message), 'health.llm 超时 → error');

  // ===== 15. 未知 action 报错（占位已清零）=====
  r = await call('not.exist', {}, 'mgr');
  assert(r.status === 'error' && r.message.indexOf('未实现') >= 0, '未知 action 明确报错');

  // ===== 16. Key 不泄露 =====
  assert(seenResponses.every((s) => s.indexOf('test-key-e4-secret') < 0 && s.indexOf('sk-') < 0), '★ 所有返回/错误消息均不含 API Key');

  console.log(`\n结果：${pass} PASS / ${failN} FAIL`);
  Module._load = origLoad;
  process.exit(failN ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
