// pages/volunteer/signup/signup.js
// 志愿者接龙页：三步表单（身份→能力→确认）、手机号匹配键、标签上限5、授权四态、三态拦截
// 修正点（对齐 spec v1.4 + 个人主体硬限制）：
//   ① 收手机号（个人主体无法自动获取，由志愿者手输，须与 i 志愿报名手机号一致）
//   ② 标签上限 5（原写死 3）
//   ③ 订阅授权四态 accept/reject/ban/filter 全部处理，后三类转人工提示
//   ④ 新增性别 + 年龄；智「我的信息」档案可一键填入并直接报名
//   ⑤ 活动要求（性别/年龄/技能）只做软提示，权威筛选在管理者端
import { api } from '../../../services/api';

// 订阅授权已按 v1.7 方案 B 迁至申请成功页（S3b）：本页提交后不弹窗、不请求额度
const GENDERS = ['男', '女', '未说明'];

Page({
  data: {
    activityId: '1',
    step: 0,                  // 0身份 1能力 2确认
    name: '',
    phone: '',
    skipPhone: false,
    gender: '',
    age: '',
    genders: GENDERS,
    selfIntro: '',
    tags: [
      { id: 1, name: '摄影', selected: false },
      { id: 2, name: '文案', selected: false },
      { id: 3, name: '体力', selected: false },
      { id: 4, name: '辅导', selected: false },
      { id: 5, name: '沟通', selected: false },
      { id: 6, name: '组织', selected: false },
      { id: 7, name: '设计', selected: false }
    ],
    isShaking: false,
    submitting: false,
    pageState: 'loading',     // loading / normal / full / closed / error；由活动真实状态派生，提交成功 redirect 至 S3b 成功页
    // v1.4：活动要求 + 我的信息复用
    activity: {},
    requirementText: '',
    profile: null,
    profileReady: false,
    mismatchText: ''
  },

  onLoad(options) {
    this.setData({ activityId: options.id || '1' });
    this.loadActivity();
    this.loadProfile();
  },

  onShow() {
    // 从「我的信息」页返回时刷新档案，保证一键填入拿到的最新值
    if (this.data.activityId) this.loadProfile();
  },

  async loadActivity() {
    const res = await api.call('activity.get', { activityId: this.data.activityId });
    if (res.status === 'error' || !res.data) {
      this.setData({ pageState: 'error' });
      return;
    }
    const r = res.data.requirements || {};
    const parts = [];
    if (r.gender && r.gender !== '不限') parts.push(`性别：${r.gender}`);
    if (r.minAge || r.maxAge) parts.push(`年龄：${r.minAge || '不限'}–${r.maxAge || '不限'} 岁`);
    if (r.requiredTags && r.requiredTags.length) parts.push(`优先技能：${r.requiredTags.join('、')}`);
    if (r.other) parts.push(r.other);
    // 名额/关闭状态一律从活动真实数据派生，不再按 activityId 硬编码
    const status = res.data.status;
    const pageState = status === '已满'
      ? 'full'
      : (status === '已关闭' || status === '已结束' ? 'closed' : 'normal');
    this.setData({ activity: res.data, requirementText: parts.join(' · '), pageState });
  },

  onRetry() {
    this.setData({ pageState: 'loading' });
    this.loadActivity();
  },

  goOtherActivities() {
    wx.switchTab({ url: '/pages/manager/activity-list/activity-list' });
  },

  async loadProfile() {
    const res = await api.call('profile.get');
    if (res.status === 'error' || !res.data) return;
    const p = res.data;
    const ready = !!(p.name && p.phone && p.gender && p.age);
    this.setData({ profile: p, profileReady: ready });
    // 从「我的信息」页带 from=profile 过来，或首次进入且档案完整 → 自动填入
    if (ready) this.applyProfile();
  },

  applyProfile() {
    const p = this.data.profile;
    if (!p) return;
    const tags = this.data.tags.map((t) => ({ ...t, selected: (p.tags || []).indexOf(t.name) >= 0 }));
    this.setData({
      name: p.name || '',
      phone: p.phone || '',
      skipPhone: !p.phone,
      gender: p.gender || '',
      age: p.age || '',
      selfIntro: p.selfIntro || '',
      tags
    });
    this.checkMismatch();
  },

  // 报名端只提示不硬拦；报名确认页的筛选才是权威
  checkMismatch() {
    const r = (this.data.activity && this.data.activity.requirements) || {};
    const bad = [];
    if (r.gender && r.gender !== '不限' && this.data.gender && this.data.gender !== '未说明' && this.data.gender !== r.gender) {
      bad.push(`性别要求 ${r.gender}`);
    }
    const age = Number(this.data.age);
    if (!Number.isNaN(age)) {
      if (r.minAge && age < Number(r.minAge)) bad.push(`年龄需 ≥${r.minAge}`);
      if (r.maxAge && age > Number(r.maxAge)) bad.push(`年龄需 ≤${r.maxAge}`);
    }
    this.setData({ mismatchText: bad.join('；') });
  },

  onStepChange(e) {
    const step = Number(e.currentTarget.dataset.step);
    this.validateStep(step) && this.setData({ step });
  },
  nextStep() {
    if (!this.validateStep(this.data.step + 1)) return;
    this.setData({ step: Math.min(this.data.step + 1, 2) });
  },
  prevStep() {
    this.setData({ step: Math.max(this.data.step - 1, 0) });
  },
  // swiper 滑动切步
  onSwiperChange(e) {
    this.setData({ step: e.detail.current });
  },

  validateStep(target) {
    if (target >= 1 && !this.data.name.trim()) {
      this.failTip('请填写真实姓名');
      return false;
    }
    if (target >= 1 && !this.data.gender) {
      this.failTip('请选择性别');
      return false;
    }
    if (target >= 1) {
      const age = Number(this.data.age);
      if (!this.data.age || Number.isNaN(age) || age < 10 || age > 100) {
        this.failTip('请填写 10–100 岁年龄');
        return false;
      }
    }
    return true;
  },

  onNameInput(e) { this.setData({ name: e.detail.value }); },
  onPhoneInput(e) { this.setData({ phone: e.detail.value, skipPhone: false }); },
  onSkipPhone() { this.setData({ skipPhone: !this.data.skipPhone, phone: '' }); },
  onGenderTap(e) {
    const gender = e.currentTarget.dataset.gender;
    this.setData({ gender });
    this.checkMismatch();
  },
  onAgeInput(e) {
    this.setData({ age: e.detail.value });
    this.checkMismatch();
  },
  onIntroInput(e) { this.setData({ selfIntro: e.detail.value }); },

  // 标签上限 5
  toggleTag(e) {
    const index = Number(e.currentTarget.dataset.index);
    const tags = this.data.tags.slice();
    if (!tags[index].selected) {
      const count = tags.filter((t) => t.selected).length;
      if (count >= 5) {
        wx.vibrateShort({ type: 'heavy', fail() {} });
        this.setData({ isShaking: true });
        setTimeout(() => this.setData({ isShaking: false }), 400);
        wx.showToast({ title: '最多选 5 个标签', icon: 'none' });
        return;
      }
    }
    tags[index] = { ...tags[index], selected: !tags[index].selected };
    this.setData({ tags });
  },

  // 「我的信息」一键报名：档案完整时跳过三步表单，直接进入合规授权流程
  quickSignup() {
    if (this.data.pageState !== 'normal') return;
    if (!this.data.profileReady) {
      wx.switchTab({ url: '/pages/common/profile-home/profile-home' });
      return;
    }
    this.applyProfile();
    wx.vibrateShort({ type: 'light', fail() {} });
    // 一键报名同样不绕过申请成功页：提交后由成功页处理通知意愿（S18 / B5）
    this.doSubmit();
  },

  // 提交申请：不占名额，授权在 S3b 成功页按意愿处理
  onSubmit() {
    if (!this.data.name.trim()) return this.failTip('请填写真实姓名');
    if (!this.data.gender) return this.failTip('请选择性别');
    const age = Number(this.data.age);
    if (!this.data.age || Number.isNaN(age) || age < 10 || age > 100) {
      return this.failTip('请填写 10–100 岁年龄');
    }
    // 手机号必填（v1.6）：未填手机号无法报名成功，故不存在空手机号档案回填
    if (this.data.skipPhone || !this.data.phone) return this.failTip('请填写手机号后才能报名');
    if (!/^1[3-9]\d{9}$/.test(this.data.phone)) return this.failTip('请输入正确的 11 位手机号');
    this.doSubmit();
  },

  // 校验失败必有可见反馈（震动 + toast），避免真机上 toast 被遮罩吞掉误以为"没反应"
  failTip(title) {
    wx.vibrateShort({ type: 'light', fail() {} });
    wx.showToast({ title, icon: 'none', duration: 2000 });
  },

  async doSubmit() {
    const tags = this.data.tags.filter((t) => t.selected).map((t) => t.name);
    const res = await api.call('signup.upsert', {
      activityId: this.data.activityId,
      name: this.data.name,
      phone: this.data.skipPhone ? '' : this.data.phone,
      gender: this.data.gender,
      age: Number(this.data.age),
      tags,
      selfIntro: this.data.selfIntro,
      source: this.data.profileReady ? 'profile' : 'manual'
    });
    if (res.status !== 'success') {
      this.setData({ submitting: false });
      this.failTip(res.message || '提交失败');
      return;
    }
    // v1.6：申请提交回填档案，仅写本人 openid，档案已完整不覆盖
    if (!this.data.profileReady) {
      await api.call('profile.save', {
        name: this.data.name.trim(),
        phone: this.data.phone,
        gender: this.data.gender,
        age: Number(this.data.age),
        tags: tags,
        selfIntro: this.data.selfIntro
      });
    }
    wx.vibrateShort({ type: 'medium', fail() {} });
    // S3b：提交后进入申请成功页（位次 / 通知意愿 / 撤回），本页不弹订阅授权
    wx.redirectTo({
      url: `/pages/volunteer/apply-success/apply-success?id=${this.data.activityId}&signupId=${res.data.signupId}&seqNo=${res.data.seqNo || 1}`
    });
  },

  goEdit() {
    this.setData({ pageState: 'normal', step: 0 });
  },
  noop() {}
});
