// pages/common/login/login.js · 定稿-登录页（启动页）
// 角色选择仅 mock 演示生效（spec §5.4 / 交互规格 §6）：真实后端以云函数按 openid 查 users.role 为准
import { api } from '../../../services/api';
import { config, getRole, setRole } from '../../../services/config';
import { homeUrl } from '../../../services/tabbar';

Page({
  data: {
    phone: '',
    name: '',
    agreed: false,
    loading: false,
    role: 'volunteer', // volunteer / manager，演示用
    isMock: config.USE_MOCK
  },
  onLoad() {
    // 演示设置页切过角色时，登录页沿用当前角色（仅 mock）
    this.setData({ role: getRole() === 'manager' ? 'manager' : 'volunteer', isMock: config.USE_MOCK });
  },
  onPhoneInput(e) { this.setData({ phone: e.detail.value }); },
  onNameInput(e) { this.setData({ name: e.detail.value }); },
  onAgreeTap() { this.setData({ agreed: !this.data.agreed }); },
  onRoleTap(e) {
    // 演示角色切换：仅写 demo_role，不参与任何权限判定（真实后端忽略）
    const role = e.currentTarget.dataset.role;
    this.setData({ role });
    wx.showToast({
      title: role === 'manager' ? '演示：管理员视角' : '演示：志愿者视角',
      icon: 'none'
    });
  },
  async enter() {
    if (!/^1[3-9]\d{9}$/.test(this.data.phone)) {
      wx.showToast({ title: '请填写正确的手机号', icon: 'none' }); return;
    }
    if (!this.data.name.trim()) {
      wx.showToast({ title: '请填写你的姓名', icon: 'none' }); return;
    }
    if (!this.data.agreed) {
      wx.showToast({ title: '请先阅读并同意《隐私协议》', icon: 'none' }); return;
    }
    this.setData({ loading: true });
    await api.call('profile.save', { phone: this.data.phone, name: this.data.name.trim() });
    // 演示：把登录页选的角色写入 demo_role；真实后端忽略前端角色
    setRole(this.data.role);
    this.setData({ loading: false });
    // 按登录角色分流到对应首页（两角色当前共用 activity-list 页，按 role 渲染双视图）
    wx.reLaunch({ url: homeUrl(this.data.role) });
  }
});
