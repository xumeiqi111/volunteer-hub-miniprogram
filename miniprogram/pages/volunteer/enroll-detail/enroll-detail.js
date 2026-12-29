// pages/volunteer/enroll-detail/enroll-detail.js · 已录用报名详情（spec v1.7 §五.4 / B17）
// 录用后才展示集合时间/地点；取消报名仅在距开场 >3h 可用，临近开场置灰；二次确认写明活动名/时间/地点。
import { api } from '../../../services/api';
import { THEME } from '../../../services/config';
import { homeUrl } from '../../../services/tabbar';

function fmtTime(ts) {
  if (!ts) return '时间待定';
  const d = new Date(Number(ts));
  const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

Page({
  data: {
    pageState: 'loading', // loading / empty / error / degraded / normal
    activityId: '1',
    signupId: '',
    activity: {},
    signup: {},
    timeText: '',
    locationText: '',
    canCancel: false,
    cancelTip: '',
    cancelling: false,
    errorMsg: ''
  },

  async onLoad(options) {
    this.setData({ activityId: options.id || '1' });
    await this.load();
  },

  async load() {
    this.setData({ pageState: 'loading' });
    try {
      const res = await api.call('activity.get', { activityId: this.data.activityId });
      if (res.status === 'error' || !res.data) {
        this.setData({ pageState: 'error', errorMsg: (res && res.message) || '加载失败' });
        return;
      }
      const a = res.data;
      const s = a.mySignup;
      if (!s || s.applyState !== '已录用') {
        this.setData({ pageState: 'empty', errorMsg: '仅已录用报名可查看本页' });
        return;
      }
      const hoursLeft = (Number(a.startAt) - Date.now()) / (60 * 60 * 1000);
      const canCancel = hoursLeft > 3 && a.status !== '已结束' && a.status !== '已关闭';
      const cancelTip = hoursLeft <= 3 ? '临近开场不可取消'
        : (a.status === '已结束' || a.status === '已关闭' ? '活动已结束，不可取消' : '');
      this.setData({
        pageState: s.notifyWanted === false ? 'degraded' : 'normal',
        activity: a,
        signup: s,
        signupId: s.signupId,
        timeText: fmtTime(a.startAt),
        locationText: a.location || '地点待定',
        canCancel,
        cancelTip
      });
    } catch (e) {
      this.setData({ pageState: 'error', errorMsg: '网络异常，请重试' });
    }
  },

  onRetry() { this.load(); },

  // 开场前 30 分钟到场提醒说明（录用后可见）
  onReminderTip() {
    wx.showModal({
      title: '开场前提醒',
      content: '你已选择接收通知，管理员将在开场前 30 分钟手动下发到场提醒。若未开启通知，请自行留意集合时间。',
      showCancel: false,
      confirmText: '知道了'
    });
  },

  onCancelEnroll() {
    if (!this.data.canCancel || this.data.cancelling) {
      wx.vibrateShort({ type: 'light', fail() {} });
      wx.showToast({ title: this.data.cancelTip || '当前不可取消', icon: 'none' });
      return;
    }
    wx.vibrateShort({ type: 'light', fail() {} });
    wx.showModal({
      title: '取消报名（二次确认）',
      content: `活动：${this.data.activity.title}\n时间：${this.data.timeText}\n地点：${this.data.locationText}\n\n取消后名额将释放，活动仍报名中可重新申请。`,
      confirmText: '确认取消',
      cancelText: '再想想',
      confirmColor: THEME.danger,
      success: async (m) => {
        if (!m.confirm) return;
        this.setData({ cancelling: true });
        const res = await api.call('signup.cancelEnroll', {
          activityId: this.data.activityId,
          signupId: this.data.signupId
        });
        this.setData({ cancelling: false });
        if (res.status !== 'success') {
          wx.showToast({ title: res.message || '取消失败', icon: 'none' });
          return;
        }
        wx.showToast({ title: '已取消报名，名额已释放', icon: 'success' });
        setTimeout(() => wx.switchTab({ url: homeUrl('volunteer') }), 1200);
      }
    });
  },

  noop() {}
});
