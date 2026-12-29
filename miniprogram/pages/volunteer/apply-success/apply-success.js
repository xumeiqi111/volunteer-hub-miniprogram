// pages/volunteer/apply-success/apply-success.js · S3b 申请成功页（spec v1.7）
// 位次 + 通知意愿 + 撤回申请；录用前不展示集合时间/地点。
// 订阅授权只在本页用户主动点击回调内触发，页面加载绝不弹窗（spec S16 / B5 方案 B）。
import { api } from '../../../services/api';
import { TEMPLATE_IDS, TEMPLATE_LABELS } from '../../../services/config';
import { homeUrl } from '../../../services/tabbar';

const STATE_TEXT = {
  accept: '已开启后续通知',
  reject: '未开启通知，相关提醒将转人工',
  ban: '模板被封禁，相关提醒将转人工',
  filter: '部分模板未授权，相关提醒将转人工'
};

Page({
  data: {
    pageState: 'loading', // loading / empty / error / degraded / normal
    activityId: '1',
    signupId: '',
    seqNo: 0,
    activity: {},
    notifyWanted: true,   // 默认勾选，但进页不请求额度
    authorized: false,
    authState: '',
    authText: '',
    templateLabels: TEMPLATE_LABELS,
    withdrawing: false,
    errorMsg: ''
  },

  async onLoad(options) {
    this.setData({
      activityId: options.id || '1',
      signupId: options.signupId || '',
      seqNo: Number(options.seqNo || 0)
    });
    await this.load();
  },

  async load() {
    this.setData({ pageState: 'loading' });
    try {
      // seqNo / notifyWanted 的权威来源是 signup.mine。不能因为 URL 带了 signupId 就跳过，
      // 否则从「我的接龙」「首页快捷入口」进来时会落到默认值 0（2026-12-23 修复）。
      const tasks = [
        api.call('activity.get', { activityId: this.data.activityId }),
        api.call('signup.mine')
      ];
      const res = await Promise.all(tasks);
      if (res[0].status === 'error') {
        this.setData({ pageState: 'error', errorMsg: res[0].message || '加载失败' });
        return;
      }
      let signupId = this.data.signupId;
      let seqNo = this.data.seqNo;
      let notifyWanted = true;
      if (res[1] && res[1].status !== 'error') {
        const mine = (res[1].data || []).filter((s) => s.activityId === this.data.activityId)[0];
        if (mine) {
          // URL 参数优先，signup.mine 作权威兜底；mine 查询失败不阻塞页面
          signupId = signupId || mine.signupId;
          seqNo = seqNo || Number(mine.seqNo || 0);
          notifyWanted = mine.notifyWanted !== false;
        } else if (!signupId) {
          this.setData({ pageState: 'empty', errorMsg: '未找到本次申请记录' });
          return;
        }
      }
      this.setData({
        pageState: notifyWanted ? 'normal' : 'degraded',
        activity: res[0].data || {},
        signupId, seqNo, notifyWanted,
        authState: notifyWanted ? '' : 'reject',
        authText: notifyWanted ? '' : STATE_TEXT.reject
      });
    } catch (e) {
      this.setData({ pageState: 'error', errorMsg: '网络异常，请重试' });
    }
  },

  onRetry() { this.load(); },

  onToggleNotify() {
    const next = !this.data.notifyWanted;
    this.setData({ notifyWanted: next, pageState: next ? 'normal' : 'degraded' });
    if (!next) {
      // 关闭通知：只记录意愿，不请求任何额度
      this.setData({ authState: 'reject', authText: STATE_TEXT.reject });
      return;
    }
    // 用户主动打开开关 → 在该点击回调内请求三类模板
    this.requestSubscribe();
  },

  requestSubscribe() {
    return new Promise((resolve) => {
      wx.requestSubscribeMessage({
        tmplIds: TEMPLATE_IDS, // B6：单次 ≤3，本项目三类各一
        success: (res) => {
          const accepted = TEMPLATE_IDS.filter((id) => res[id] === 'accept');
          let state = 'reject';
          if (accepted.length === TEMPLATE_IDS.length) state = 'accept';
          else if (TEMPLATE_IDS.some((id) => res[id] === 'ban')) state = 'ban';
          else if (accepted.length > 0) state = 'filter';
          // 逐模板登记四态；非 accept 由 mock/后端置 quota=0，不跨模板顶用
          TEMPLATE_IDS.forEach((id) => {
            api.call('subscription.grant', { templateId: id, state: res[id] || 'reject' });
          });
          this.setData({
            authState: state,
            authText: STATE_TEXT[state],
            authorized: true,
            pageState: state === 'accept' ? 'normal' : 'degraded'
          });
          resolve(state);
        },
        fail: () => {
          this.setData({ authState: 'reject', authText: STATE_TEXT.reject, authorized: true, pageState: 'degraded' });
          resolve('reject');
        }
      });
    });
  },

  async onDone() {
    if (this.data.withdrawing) return;
    this.setData({ withdrawing: true });
    // 先写通知意愿；真实后端由 signup.upsert 同记录更新，仅 mock 用 onlyNotify 演示
    await api.call('signup.upsert', {
      onlyNotify: true,
      signupId: this.data.signupId,
      notifyWanted: this.data.notifyWanted
    });
    if (this.data.notifyWanted && !this.data.authorized) await this.requestSubscribe();
    wx.vibrateShort({ type: 'light', fail() {} });
    this.setData({ withdrawing: false });
    wx.switchTab({ url: homeUrl('volunteer') });
  },

  onWithdraw() {
    wx.vibrateShort({ type: 'light', fail() {} });
    wx.showModal({
      title: '撤回申请',
      content: `确定撤回「${this.data.activity.title || '该活动'}」的申请吗？撤回后名额不变，活动仍报名中可重新申请。`,
      confirmText: '确认撤回',
      cancelText: '再想想',
      success: async (m) => {
        if (!m.confirm) return;
        this.setData({ withdrawing: true });
        const res = await api.call('signup.cancelApply', {
          activityId: this.data.activityId,
          signupId: this.data.signupId
        });
        this.setData({ withdrawing: false });
        if (res.status !== 'success') {
          wx.showToast({ title: res.message || '撤回失败', icon: 'none' });
          return;
        }
        wx.showToast({ title: '已撤回申请', icon: 'success' });
        setTimeout(() => wx.switchTab({ url: homeUrl('volunteer') }), 1200);
      }
    });
  },

  goHome() { wx.switchTab({ url: homeUrl('volunteer') }); },
  noop() {}
});
