// pages/manager/activity-detail/activity-detail.js · 接龙管理 v3
// 2026-12-03：标题/副标题/名额/名单全部按 activityId 取真实数据，切图已去烧字。
// 动作与路由不变：activity.get / signup.list / activity.close / 报名确认 / 录用建议 / 预览 / 排序 / 分享 / 刷新。
import { api } from '../../../services/api';
import { guardManager } from '../../../services/config';

const STATE_TEXT = {
  '待录用': '待录用',
  '已录用': '已录用',
  '未录用': '未录用',
  '已撤回申请': '已撤回',
  '已取消报名': '已取消'
};

Page({
  data: {
    activityId: '1',
    pageState: 'loading',
    activity: {},
    signups: [],
    sortBy: 'time',
    showDetail: false,
    detailRow: null,
    progress: 0,
    remaining: 0,
    isFull: false,
    appliedCount: 0,
    hiredCount: 0
  },

  onLoad(options) {
    this._firstShow = true;
    this._authorized = !!guardManager();
    if (!this._authorized) return;
    this.setData({ activityId: options.id || '1' });
    this.fetchData();
  },
  onShow() {
    if (!this._authorized) return;
    // 首次 onShow 紧跟 onLoad，避免重复请求；之后每次返回都拉取最新名额/名单。
    if (this._firstShow) { this._firstShow = false; return; }
    if (this.data.activityId) this.fetchData({ silent: true });
  },
  onPullDownRefresh() {
    this.fetchData().then(() => wx.stopPullDownRefresh());
  },

  async fetchData(options = {}) {
    const silent = options && options.silent === true && this.data.signups.length > 0;
    if (!silent) this.setData({ pageState: 'loading' });
    try {
      const [res, res2] = await Promise.all([
        api.call('activity.get', { activityId: this.data.activityId }),
        api.call('signup.list', { activityId: this.data.activityId })
      ]);
      if (res.status === 'error') {
        this.setData({ pageState: 'error' });
        return;
      }
      const activity = res.data || {};
      // 名额只由「已录用」占用；已接龙 = 待录用 + 已录用，全部由后端返回，前端不写死
      const capacity = Number(activity.capacity) || 0;
      const hired = Number(activity.signupCount) || 0;
      const applied = Number(activity.appliedCount) != null
        ? Number(activity.appliedCount)
        : (res2.data || []).filter((s) => s.applyState === '待录用' || s.applyState === '已录用').length;
      const signups = this.sortList((res2.data || []).map((s) => ({
        ...s,
        stateText: STATE_TEXT[s.applyState] || s.applyState || '待录用'
      })), this.data.sortBy);
      this.setData({
        pageState: 'normal',
        activity,
        signups,
        progress: capacity > 0 ? Math.min(100, Math.max(0, Math.round(hired * 100 / capacity))) : 0,
        remaining: Math.max(0, capacity - hired),
        isFull: capacity > 0 && hired >= capacity,
        appliedCount: applied,
        hiredCount: hired
      });
    } catch (e) {
      this.setData({ pageState: 'error' });
    }
  },

  sortList(list, sortBy) {
    const copy = list.slice();
    if (sortBy === 'tag') {
      copy.sort((a, b) => (a.tags && a.tags[0] || '').localeCompare((b.tags && b.tags[0] || '')));
    }
    return copy;
  },
  onSortChange(e) {
    const sortBy = e.currentTarget.dataset.sort;
    this.setData({ sortBy, signups: this.sortList(this.data.signups, sortBy) });
  },

  onMoreTap() {
    const sortText = this.data.sortBy === 'time' ? '时间序' : '标签序';
    wx.showActionSheet({
      itemList: ['报名确认', '录用建议', '以志愿者身份预览报名', `切换排序（当前：${sortText}）`],
      success: (res) => {
        if (res.tapIndex === 0) this.goConfirm();
        else if (res.tapIndex === 1) this.goToMatch();
        else if (res.tapIndex === 2) this.goToVolunteerSignup();
        else if (res.tapIndex === 3) {
          this.onSortChange({ currentTarget: { dataset: { sort: this.data.sortBy === 'time' ? 'tag' : 'time' } } });
          wx.showToast({ title: `已切到${this.data.sortBy}`, icon: 'none' });
        }
      }
    });
  },

  onRowTap(e) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ showDetail: true, detailRow: this.data.signups[index] });
  },
  closeDetail() { this.setData({ showDetail: false }); },

  cancelHire(e) {
    const id = String(e.currentTarget.dataset.id || '');
    const row = this.data.signups.filter((s) => String(s.signupId) === id)[0];
    if (!row || row.applyState !== '已录用') return;
    wx.showModal({
      title: '确认取消录用？',
      content: `将取消 ${row.name} 的录用资格，释放 1 个名额，并移回待录用。已产生的考勤与时长补录记录保留。`,
      confirmText: '取消录用',
      cancelText: '返回',
      confirmColor: '#C9483F',
      success: async (m) => {
        if (!m.confirm) return;
        const res = await api.call('registration.cancelHire', { signupId: row.signupId });
        if (res.status !== 'success') {
          wx.showToast({ title: res.message || '取消失败', icon: 'none' });
          return;
        }
        this.setData({ showDetail: false, detailRow: null });
        wx.showToast({ title: '已取消录用，名额已释放', icon: 'success' });
        this.fetchData();
      }
    });
  },

  closeActivity() {
    wx.showModal({
      title: '关闭接龙',
      content: '关闭后志愿者将无法继续报名，且不可恢复。确定关闭？',
      confirmText: '确认关闭',
      confirmColor: '#C9483F',
      success: (m) => {
        if (m.confirm) {
          api.call('activity.close', { activityId: this.data.activityId }).then(() => {
            wx.showToast({ title: '已关闭接龙', icon: 'success' });
            this.fetchData();
          });
        }
      }
    });
  },

  goToMatch() {
    wx.navigateTo({ url: `/pages/manager/match/match?id=${this.data.activityId}` });
  },
  goConfirm() {
    wx.navigateTo({ url: `/pages/manager/confirm/confirm?id=${this.data.activityId}` });
  },
  onShareAppMessage() {
    return {
      title: `【志愿招募】${this.data.activity.title}`,
      path: `/pages/volunteer/signup/signup?id=${this.data.activityId}`
    };
  },
  goToVolunteerSignup() {
    wx.navigateTo({ url: `/pages/volunteer/signup/signup?id=${this.data.activityId}` });
  },
  noop() {}
});
