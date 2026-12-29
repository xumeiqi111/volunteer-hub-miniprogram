// pages/manager/activity-create/activity-create.js
// 创建活动：名称即时校验、名额stepper长按连续加减(200ms)、描述字数计数、AI润色置灰说明、提交防重、返回拦截
// v1.4：新增志愿要求（性别 / 年龄区间 / 技能标签 / 其他说明），供报名后筛选
import { api } from '../../../services/api';
import { guardManager } from '../../../services/config';
import { syncTabBar } from '../../../services/tabbar';

const SKILL_TAGS = ['辅导', '摄影', '文案', '体力', '沟通', '组织', '设计'];

Page({
  onLoad() {
    guardManager();
    // 自定义导航栏：适配状态栏高度，让返回与标题同处一行
    const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    // v1.7：集合时间默认明天 09:00，创建后据此计算 endAt 与 3h 取消窗口
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
    this.setData({
      statusBarHeight: sys.statusBarHeight || 20,
      startDate: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      startTime: '09:00'
    });
  },
  onShow() { syncTabBar(this, 1); },
  data: {
    statusBarHeight: 20,
    title: '',
    titleError: '',
    capacity: 20,
    desc: '',
    // v1.7：集合时间 / 时长 / 地点（B18 必填，48h 缓冲后自动结束）
    startDate: '',
    startTime: '09:00',
    duration: 120,
    location: '',
    submitting: false,
    dirty: false,
    _holdTimer: null,
    // v1.4 活动要求
    genderOptions: ['不限', '男', '女'],
    genderRequirement: '不限',
    minAge: '',
    maxAge: '',
    skillTags: SKILL_TAGS.map((name) => ({ name, on: false })),
    requiredTags: [],
    otherRequirement: ''
  },

  onTitleInput(e) {
    const title = e.detail.value;
    let titleError = '';
    if (title && title.length > 20) titleError = '活动名不超过 20 字';
    this.setData({ title, titleError, dirty: true });
  },
  onDescInput(e) {
    this.setData({ desc: e.detail.value, dirty: true });
  },
  onDateChange(e) { this.setData({ startDate: e.detail.value, dirty: true }); },
  onTimeChange(e) { this.setData({ startTime: e.detail.value, dirty: true }); },
  onDurationInput(e) { this.setData({ duration: e.detail.value, dirty: true }); },
  onLocationInput(e) { this.setData({ location: e.detail.value, dirty: true }); },

  // 名额 stepper：短按 ±1，长按连续（200ms 步进），1-200 边界抖动
  stepOnce(delta) {
    const next = Math.min(200, Math.max(1, this.data.capacity + delta));
    if (next === this.data.capacity) this.bump();
    this.setData({ capacity: next, dirty: true });
  },
  onStepTap(e) { this.stepOnce(Number(e.currentTarget.dataset.delta)); },
  onStepLongPress(e) {
    const delta = Number(e.currentTarget.dataset.delta);
    this._holdTimer = setInterval(() => this.stepOnce(delta), 200);
  },
  onStepTouchEnd() {
    if (this._holdTimer) { clearInterval(this._holdTimer); this._holdTimer = null; }
  },
  bump() {
    wx.vibrateShort({ type: 'light', fail() {} });
  },

  // 志愿要求
  onGenderTap(e) {
    this.setData({ genderRequirement: e.currentTarget.dataset.gender, dirty: true });
  },
  onMinAgeInput(e) { this.setData({ minAge: e.detail.value, dirty: true }); },
  onMaxAgeInput(e) { this.setData({ maxAge: e.detail.value, dirty: true }); },
  onOtherInput(e) { this.setData({ otherRequirement: e.detail.value, dirty: true }); },
  toggleTag(e) {
    const name = e.currentTarget.dataset.name;
    const tags = this.data.requiredTags.slice();
    const idx = tags.indexOf(name);
    if (idx >= 0) tags.splice(idx, 1);
    else {
      if (tags.length >= 3) {
        wx.showToast({ title: '技能要求最多 3 个', icon: 'none' });
        return;
      }
      tags.push(name);
    }
    // WXML 不支持方法调用，选中态在 JS 层预计算到 skillTags.on
    const skillTags = this.data.skillTags.map((t) => ({ ...t, on: tags.indexOf(t.name) >= 0 }));
    this.setData({ requiredTags: tags, skillTags, dirty: true });
  },

  // P1 AI 润色未接入：置灰并说明原因，不静默禁用
  onPolish() {
    wx.showToast({ title: 'AI 润色未接入后端', icon: 'none' });
  },

  async onSubmit() {
    if (!this.data.title.trim()) {
      this.setData({ titleError: '请填写活动名' });
      return;
    }
    if (this.data.title.length > 20) {
      this.setData({ titleError: '活动名不超过 20 字' });
      return;
    }
    const minAge = this.data.minAge === '' ? '' : Number(this.data.minAge);
    const maxAge = this.data.maxAge === '' ? '' : Number(this.data.maxAge);
    if (minAge !== '' && (Number.isNaN(minAge) || minAge < 10 || minAge > 100)) {
      wx.showToast({ title: '最小年龄填 10–100', icon: 'none' });
      return;
    }
    if (maxAge !== '' && (Number.isNaN(maxAge) || maxAge < 10 || maxAge > 100)) {
      wx.showToast({ title: '最大年龄填 10–100', icon: 'none' });
      return;
    }
    if (minAge !== '' && maxAge !== '' && minAge > maxAge) {
      wx.showToast({ title: '最小年龄不能大于最大年龄', icon: 'none' });
      return;
    }
    // v1.7 B18：集合时间 / 时长 / 地点必填，endAt = startAt + duration + 48h
    const { startDate, startTime } = this.data;
    const startAt = new Date(`${String(startDate).replace(/-/g, '/')} ${startTime}:00`).getTime();
    if (!startDate || !startTime || Number.isNaN(startAt)) {
      wx.showToast({ title: '请选择集合时间', icon: 'none' });
      return;
    }
    const duration = Number(this.data.duration);
    if (Number.isNaN(duration) || duration < 10 || duration > 1440) {
      wx.showToast({ title: '活动时长填 10–1440 分钟', icon: 'none' });
      return;
    }
    const location = this.data.location.trim();
    if (!location || location.length > 50) {
      wx.showToast({ title: '请填写集合地点（≤50 字）', icon: 'none' });
      return;
    }
    if (this.data.submitting) return; // 防重复点击
    this.setData({ submitting: true, dirty: false });
    const res = await api.call('activity.create', {
      title: this.data.title.trim(),
      desc: this.data.desc.trim(),
      capacity: this.data.capacity,
      startAt,
      duration,
      location,
      time: `${startDate} ${startTime}`,
      requirements: {
        gender: this.data.genderRequirement,
        minAge,
        maxAge,
        requiredTags: this.data.requiredTags,
        other: this.data.otherRequirement.trim()
      }
    });
    this.setData({ submitting: false });
    if (res.status === 'success') {
      wx.showToast({ title: '创建成功', icon: 'success' });
      setTimeout(() => this.doBack(), 1500);
    } else {
      wx.showToast({ title: res.message || '创建失败', icon: 'error' });
    }
  },

  // 返回拦截：有未保存内容时二次确认
  // 创建页是 tabBar 页，navigateBack 无上一页可退，失败时回首页
  doBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/manager/activity-list/activity-list' }) });
  },
  onBack() {
    if (this.data.dirty) {
      wx.showModal({
        title: '放弃编辑？',
        content: '你有未保存的内容，确定返回吗？',
        success: (m) => { if (m.confirm) this.doBack(); }
      });
    } else {
      this.doBack();
    }
  },
  onUnload() {
    if (this._holdTimer) clearInterval(this._holdTimer);
  },
  noop() {}
});
