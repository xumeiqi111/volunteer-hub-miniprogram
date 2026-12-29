// services/config.js
// 演示配置：mock 开关 + 演示专用角色/降级开关（生产环境后端接入后关闭）
export const config = {
  // false = 走真实云函数 api；2026-12-15 真链路已就绪（集合/环境变量/role 均确认）
  USE_MOCK: false,
  // 演示用：强制让 agent.match / agent.diff 走 fallback 分支，现场展示降级横幅
  SIMULATE_LLM_TIMEOUT: false
};

// 三类后续通知模板（spec v1.7 §5.3 / B6：单次授权 ≤3，本项目用 3）
// 部署前请替换为自己的模板 ID，并与云函数 api 环境变量 TEMPLATE_IDS 同序同步；云函数 api 环境变量 TEMPLATE_IDS 必须与此三值同序同步。
export const TEMPLATE_IDS = [
  'YOUR_TEMPLATE_ID_1', // 录用结果通知
  'YOUR_TEMPLATE_ID_2', // 开场前 30 分钟提醒
  'YOUR_TEMPLATE_ID_3'  // 活动变更通知
];
export const TEMPLATE_LABELS = ['录用结果通知', '开场前 30 分钟提醒', '活动变更通知'];

// wx.showModal / wx.showActionSheet 的 confirmColor 是 API 参数，不接受 CSS 变量（平台限制）。
// 集中在此与 tokens.wxss 的 --color-danger 保持一致，避免色值散落在页面里。
export const THEME = { danger: '#C2594E' };

// 演示角色：仅 mock 层生效。真实后端一律以云函数按 openid 查到的 role 为准，
// 前端切 role 无法提权（见 spec §5.4）。
const ROLE_KEY = 'demo_role';
export function getRole() {
  return wx.getStorageSync(ROLE_KEY) || 'manager';
}
export function setRole(role) {
  wx.setStorageSync(ROLE_KEY, role);
}

// 演示层守卫：志愿者视角访问管理页时提示并返回首页（前端演示，真实权限由云函数 assertManager 判定）
export function guardManager() {
  if (getRole() === 'manager') return true;
  wx.showModal({
    title: '演示权限提示',
    content: '当前为志愿者视角，管理页仅管理员可访问。可在「演示设置」切回管理员。',
    confirmText: '返回首页',
    showCancel: false,
    success() { wx.switchTab({ url: '/pages/manager/activity-list/activity-list' }); }
  });
  return false;
}

// 演示用户 openid：仅 mock 层用于展示「每人不同的参与数」。
// 真实后端一律从登录态取 openid，禁止信任前端传入值。
const OPENID_KEY = 'demo_openid';
export function getOpenid() {
  return wx.getStorageSync(OPENID_KEY) || 'demo-openid-linxiao';
}
export function setOpenid(openid) {
  wx.setStorageSync(OPENID_KEY, openid);
}
