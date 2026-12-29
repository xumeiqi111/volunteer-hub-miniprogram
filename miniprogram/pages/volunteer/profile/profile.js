// pages/volunteer/profile/profile.js
// 我的信息（v1.4）：一次填写，后续报名一键填入 / 直接报名
// 存储位置：users 文档的 profile 子对象（不新增集合）；手机号属敏感信息，用途仅「与 i 志愿报名名单匹配」
import { api } from '../../../services/api';
import { getRole } from '../../../services/config';

const GENDERS = ['男', '女', '未说明'];
const TAG_OPTIONS = [
  { id: 1, name: '摄影', selected: false },
  { id: 2, name: '文案', selected: false },
  { id: 3, name: '体力', selected: false },
  { id: 4, name: '辅导', selected: false },
  { id: 5, name: '沟通', selected: false },
  { id: 6, name: '组织', selected: false },
  { id: 7, name: '设计', selected: false }
];

Page({
  data: {
    pageState: 'loading', // loading / error / normal
    name: '',
    phone: '',
    gender: '',
    age: '',
    selfIntro: '',
    genders: GENDERS,
    tagOptions: TAG_OPTIONS,
    completion: 0,
    complete: false,
    saving: false,
    isManager: getRole() === 'manager'
  },

  onLoad() { this.load(); },
  onShow() { this.load(); },

  async load() {
    this.setData({ pageState: 'loading' });
    try {
      const res = await api.call('profile.get');
      if (res.status === 'error') {
        this.setData({ pageState: 'error' });
        return;
      }
      const p = res.data || {};
      const tagOptions = TAG_OPTIONS.map((t) => ({
        ...t,
        selected: (p.tags || []).indexOf(t.name) >= 0
      }));
      this.setData({
        pageState: 'normal',
        name: p.name || '',
        phone: p.phone || '',
        gender: p.gender || '',
        age: p.age || '',
        selfIntro: p.selfIntro || '',
        tagOptions
      }, () => this.calcCompletion());
    } catch (e) {
      this.setData({ pageState: 'error' });
    }
  },

  calcCompletion() {
    const items = [
      !!this.data.name.trim(),
      /^1[3-9]\d{9}$/.test(this.data.phone),
      !!this.data.gender,
      !!this.data.age,
      !!this.data.selfIntro.trim(),
      this.data.tagOptions.some((t) => t.selected)
    ];
    const done = items.filter(Boolean).length;
    this.setData({
      completion: Math.round((done / items.length) * 100),
      // 报名一键填入的最低要求：姓名、手机号、性别、年龄
      complete: items[0] && items[1] && items[2] && items[3]
    });
  },

  onNameInput(e) { this.setData({ name: e.detail.value }, () => this.calcCompletion()); },
  onPhoneInput(e) { this.setData({ phone: e.detail.value }, () => this.calcCompletion()); },
  onGenderTap(e) { this.setData({ gender: e.currentTarget.dataset.gender }, () => this.calcCompletion()); },
  onAgeInput(e) { this.setData({ age: e.detail.value }, () => this.calcCompletion()); },
  onIntroInput(e) { this.setData({ selfIntro: e.detail.value }, () => this.calcCompletion()); },
  onTagChange(e) {
    this.setData({ tagOptions: e.detail.options }, () => this.calcCompletion());
  },

  async save() {
    if (!this.data.name.trim()) return wx.showToast({ title: '请填写真实姓名', icon: 'none' });
    if (!/^1[3-9]\d{9}$/.test(this.data.phone)) {
      return wx.showToast({ title: '请填写 11 位手机号', icon: 'none' });
    }
    if (!this.data.gender) return wx.showToast({ title: '请选择性别', icon: 'none' });
    const age = Number(this.data.age);
    if (!this.data.age || Number.isNaN(age) || age < 10 || age > 100) {
      return wx.showToast({ title: '请填写 10–100 岁年龄', icon: 'none' });
    }
    if (this.data.saving) return;
    this.setData({ saving: true });
    const tags = this.data.tagOptions.filter((t) => t.selected).map((t) => t.name);
    const res = await api.call('profile.save', {
      name: this.data.name.trim(),
      phone: this.data.phone.trim(),
      gender: this.data.gender,
      age,
      tags,
      selfIntro: this.data.selfIntro.trim()
    });
    this.setData({ saving: false });
    if (res.status === 'success') {
      wx.vibrateShort({ type: 'light', fail() {} });
      wx.showToast({ title: '已保存，下次报名可一键填入', icon: 'success', duration: 2000 });
      this.calcCompletion();
    } else {
      wx.showToast({ title: res.message || '保存失败', icon: 'error' });
    }
  },

  goSignup() {
    if (!this.data.complete) {
      wx.showToast({ title: '请先补全姓名/手机号/性别/年龄并保存', icon: 'none', duration: 2000 });
      return;
    }
    wx.navigateTo({ url: '/pages/volunteer/signup/signup?id=1&from=profile' });
  }
});
