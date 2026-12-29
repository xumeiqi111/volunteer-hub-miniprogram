// pages/common/profile-home/profile-home.js
// 个人中心门户页（spec v1.7 §5.5.1 / 代码改动提示词-v1.7 §五.9）
// 同一页按 getRole() 页内分流：管理者概览 created，志愿者概览 attended + 我的接龙入口。
// 身份只从登录态取；本页所有数字来自 profile.get / volunteer.stats，禁止写死。
import { api } from '../../../services/api';
import { getRole, THEME } from '../../../services/config';
import { syncTabBar } from '../../../services/tabbar';

const win = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync());

// 默认头像：设计稿指定的嫩芽小人透明底 PNG，未上传时显示
const DEFAULT_AVATAR = '/assets/illu/avatar-default.png';
const AVATAR_KEY = 'profile_avatar';

Page({
  data: {
    statusBarHeight: win.statusBarHeight || 20,
    avatarUrl: DEFAULT_AVATAR,
    pageState: 'loading', // loading / error / normal（无列表，empty 不适用；stats 失败按 0 降级）
    isManager: true,
    roleText: '管理委员',
    profileName: '',
    maskedPhone: '',
    completion: 0,
    statsNum: 0,
    statsLabel: '我创建的活动（场）'
  },

  onLoad() {
    const isManager = getRole() === 'manager';
    this.setData({
      isManager,
      roleText: isManager ? '管理委员' : '志愿者',
      statsLabel: isManager ? '我创建的活动（场）' : '已参与志愿次数',
      avatarUrl: wx.getStorageSync(AVATAR_KEY) || DEFAULT_AVATAR
    });
  },

  // 头像上传：选图 → canvas 压到 240×240 → base64 存本地（重启仍在；云存储就绪后改走 api）
  onChangeAvatar() {
    wx.showActionSheet({
      itemList: ['拍照', '从相册选择', '恢复默认头像'],
      success: (r) => {
        if (r.tapIndex === 2) {
          wx.removeStorageSync(AVATAR_KEY);
          this.setData({ avatarUrl: DEFAULT_AVATAR });
          wx.showToast({ title: '已恢复默认', icon: 'success' });
          return;
        }
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: [r.tapIndex === 0 ? 'camera' : 'album'],
          sizeType: ['compressed'],
          success: (res) => {
            const file = res.tempFiles && res.tempFiles[0];
            if (file) this.compressAndSave(file.tempFilePath);
          },
          fail: (e) => {
            if (e.errMsg && e.errMsg.indexOf('cancel') === -1) {
              wx.showToast({ title: '选择失败', icon: 'none' });
            }
          }
        });
      },
      fail: () => {}
    });
  },

  compressAndSave(filePath) {
    wx.showLoading({ title: '处理中…' });
    wx.createSelectorQuery().in(this).select('#avatarCanvas').fields({ node: true, size: true }).exec((res) => {
      const canvas = res && res[0] && res[0].node;
      if (!canvas) {
        wx.hideLoading();
        // 无 canvas 时退化为直接保存本地路径（当前会话有效）
        wx.setStorageSync(AVATAR_KEY, filePath);
        this.setData({ avatarUrl: filePath });
        return;
      }
      canvas.width = 240;
      canvas.height = 240;
      const ctx = canvas.getContext('2d');
      const img = canvas.createImage();
      img.onload = () => {
        ctx.clearRect(0, 0, 240, 240);
        ctx.drawImage(img, 0, 0, 240, 240);
        wx.canvasToTempFilePath({
          canvas,
          fileType: 'jpg',
          quality: 0.8,
          success: (r) => {
            const fs = wx.getFileSystemManager();
            try {
              const base64 = fs.readFileSync(r.tempFilePath, 'base64');
              const dataUrl = `data:image/jpeg;base64,${base64}`;
              wx.setStorageSync(AVATAR_KEY, dataUrl);
              this.setData({ avatarUrl: dataUrl });
              wx.showToast({ title: '头像已更新', icon: 'success' });
            } catch (e) {
              wx.showToast({ title: '保存失败', icon: 'none' });
            }
            wx.hideLoading();
          },
          fail: () => { wx.hideLoading(); wx.showToast({ title: '压缩失败', icon: 'none' }); }
        });
      };
      img.onerror = () => { wx.hideLoading(); wx.showToast({ title: '图片读取失败', icon: 'none' }); };
      img.src = filePath;
    });
  },

  onShow() {
    syncTabBar(this, 2);
    this.load();
  },

  async load() {
    this.setData({ pageState: 'loading' });
    try {
      const [profileRes, statsRes] = await Promise.all([
        api.call('profile.get'),
        api.call('volunteer.stats')
      ]);
      if (profileRes.status === 'error') {
        this.setData({ pageState: 'error' });
        return;
      }
      const p = profileRes.data || {};
      const phone = String(p.phone || '');
      const maskedPhone = /^1[3-9]\d{9}$/.test(phone)
        ? `${phone.slice(0, 3)}****${phone.slice(7)}`
        : (phone || '未绑定手机号');

      // 完整度口径与「我的档案」二级页一致：姓名/手机号/性别/年龄/自述/技能标签 六项
      const items = [
        !!String(p.name || '').trim(),
        /^1[3-9]\d{9}$/.test(phone),
        !!p.gender,
        !!p.age,
        !!String(p.selfIntro || '').trim(),
        (p.tags || []).length > 0
      ];
      const completion = Math.round((items.filter(Boolean).length / items.length) * 100);

      // 统计失败按 0 降级，不阻塞门户；数字全部来自 volunteer.stats，不写死
      const s = (statsRes && statsRes.status === 'success' && statsRes.data) || {};
      const statsNum = this.data.isManager ? Number(s.created || 0) : Number(s.attended || 0);

      this.setData({
        pageState: 'normal',
        profileName: String(p.name || '').trim() || '未填写姓名',
        maskedPhone,
        completion,
        statsNum
      });
    } catch (e) {
      this.setData({ pageState: 'error' });
    }
  },

  retry() { this.load(); },

  goProfile() {
    wx.navigateTo({ url: '/pages/volunteer/profile/profile' });
  },

  goActivityManage() {
    wx.switchTab({ url: '/pages/manager/activity-list/activity-list' });
  },

  goSignups() {
    wx.switchTab({ url: '/pages/volunteer/my-signups/my-signups' });
  },

  goPrivacy() {
    wx.showModal({
      title: '隐私协议',
      content: '手机号仅用于与 i 志愿报名名单对账，不会公开展示；姓名、性别、年龄用于活动要求筛选。演示数据保存在本地，不上传云端。',
      confirmText: '我知道了',
      showCancel: false
    });
  },

  goRoleSwitch() {
    wx.navigateTo({ url: '/pages/common/role-switch/role-switch' });
  },

  goAbout() {
    wx.showModal({
      title: '关于与版本',
      content: '志愿智枢 v1.7 · 前端演示版（mock 数据）。当前展示的数据为本地演示种子，不代表真实报名记录。',
      confirmText: '好的',
      showCancel: false
    });
  },

  // 退出登录：二次确认 → 清本地演示登录态 → 回登录页；不删云端业务数据（本期 mock）
  onLogout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需重新填写信息并选择角色，确定退出吗？',
      confirmText: '确定退出',
      confirmColor: THEME.danger,
      success: (m) => {
        if (!m.confirm) return;
        ['demo_role', 'demo_openid', 'reg_draft', AVATAR_KEY].forEach((k) => wx.removeStorageSync(k));
        wx.vibrateShort({ type: 'light', fail() {} });
        wx.reLaunch({ url: '/pages/common/login/login' });
      }
    });
  }
});
