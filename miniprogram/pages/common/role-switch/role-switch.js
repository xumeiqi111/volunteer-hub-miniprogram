// pages/common/role-switch/role-switch.js
// 演示专用：切换 mock 角色（管理者/志愿者）、演示身份与 LLM 超时开关，重载首页
// 注意：仅 USE_MOCK=true 时生效；真实后端以云函数查库的 role/openid 为准，前端无法提权
import { config, getRole, setRole, getOpenid, setOpenid } from '../../../services/config';
import { homeUrl } from '../../../services/tabbar';

const DEMO_USERS = [
  { openid: 'demo-openid-linxiao', name: '林晓', attended: 12 },
  { openid: 'demo-openid-zhangsan', name: '张三', attended: 7 },
  { openid: 'demo-openid-lisi', name: '李四', attended: 3 }
];

Page({
  data: {
    role: 'manager',
    simulateTimeout: false,
    demoUsers: DEMO_USERS,
    openid: 'demo-openid-linxiao'
  },
  onLoad() {
    this.setData({
      role: getRole(),
      simulateTimeout: config.SIMULATE_LLM_TIMEOUT,
      openid: getOpenid()
    });
  },
  onRoleChange(e) {
    const role = e.currentTarget.dataset.role;
    setRole(role);
    this.setData({ role });
    // 角色切换后按角色 reLaunch 到对应首页，自定义 tabBar 同步重渲染（spec §5.5）
    wx.reLaunch({ url: homeUrl(role) });
  },
  onUserTap(e) {
    const openid = e.currentTarget.dataset.openid;
    const user = DEMO_USERS.find((u) => u.openid === openid);
    setOpenid(openid);
    this.setData({ openid });
    wx.showToast({ title: `已切到 ${user.name} · ${user.attended} 次`, icon: 'none' });
  },
  onTimeoutToggle() {
    const next = !this.data.simulateTimeout;
    config.SIMULATE_LLM_TIMEOUT = next;
    this.setData({ simulateTimeout: next });
    wx.showToast({ title: next ? '已开启：录用建议将走降级' : '已关闭：录用建议走正常态', icon: 'none' });
  },
  // 重置演示数据：回到初始角色 + 初始身份 + 关闭降级开关，并清掉本地编辑痕迹
  resetDemo() {
    setRole('manager');
    setOpenid('demo-openid-linxiao');
    config.SIMULATE_LLM_TIMEOUT = false;
    wx.removeStorageSync('reg_draft');
    this.setData({ role: 'manager', simulateTimeout: false, openid: 'demo-openid-linxiao' });
    wx.showToast({ title: '演示数据已重置', icon: 'success' });
  }
});
