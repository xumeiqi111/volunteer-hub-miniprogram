// pages/volunteer/my-signups/my-signups.js · 我的接龙（spec v1.7 §5.8 + 2026-12-04 修订）
// 三个分组口径：
//   待录用 = 已接龙、未撤回、仍在等管理者录用（applyState=待录用）
//   已录用 = 已被管理者录用（applyState=已录用）
//   已签到 = 历史签到到场的累计活动，数量与首页「已种下 N 颗善意树苗」同源（volunteer.stats.attended）
import { api } from '../../../services/api';
import { syncTabBar } from '../../../services/tabbar';

const FILTERS = ['待录用', '已录用', '已签到'];
const EMPTY_TEXT = {
  '待录用': { title: '还没有等待录用的接龙', desc: '报名后管理者会在 i 志愿后台核对录用，结果会显示在这里。' },
  '已录用': { title: '还没有已被录用的活动', desc: '录用成功且未撤回的活动会出现在这里，按活动时间参加即可。' },
  '已签到': { title: '还没有签到记录', desc: '活动现场签到成功后，这里会累计你参加过的志愿活动。' }
};

Page({
  data: {
    pageState: 'loading', // loading / error / normal
    filters: FILTERS,
    filter: '待录用',
    list: [],          // 待录用 + 已录用的报名记录
    attended: [],      // 已签到历史
    showList: [],
    counts: { '待录用': 0, '已录用': 0, '已签到': 0 },
    emptyText: EMPTY_TEXT['待录用']
  },

  onShow() {
    syncTabBar(this, 1);
    // tab 页每次可见都刷新，避免取消报名/录用/签到状态变化后仍展示旧记录
    this.fetch({ silent: true });
  },

  async fetch(options = {}) {
    const silent = options && options.silent === true && (this.data.list.length > 0 || this.data.attended.length > 0);
    if (!silent) this.setData({ pageState: 'loading' });
    try {
      const [mine, acts, attended] = await Promise.all([
        api.call('signup.mine'),
        api.call('activity.list'),
        api.call('signup.attended')
      ]);
      if (mine.status === 'error' || attended.status === 'error') {
        this.setData({ pageState: 'error' });
        return;
      }
      const activities = acts.data || [];
      const list = (mine.data || []).map((s) => {
        const a = activities.filter((x) => x.id === s.activityId)[0] || {};
        return {
          ...s,
          id: s.activityId,
          kind: 'signup',
          title: a.title || '志愿活动',
          // 录用前不展示集合时间/地点（spec S3b）
          time: s.applyState === '已录用' ? (a.timeLabel || '') : '录用后公布',
          location: s.applyState === '已录用' ? (a.locationLabel || '') : '',
          requirements: a.requirements || {},
          intro: s.selfIntro || '',
          authGranted: s.notifyWanted !== false,
          viewStatus: s.applyState,
          cardId: s.signupId
        };
      });
      const attendedList = (attended.data || []).map((r) => ({ ...r, kind: 'attended', cardId: r.signupId }));
      const counts = {
        '待录用': list.filter((x) => x.applyState === '待录用').length,
        '已录用': list.filter((x) => x.applyState === '已录用').length,
        '已签到': attendedList.length
      };
      this.setData({
        pageState: 'normal',
        list,
        attended: attendedList,
        counts
      }, () => this.applyFilter(this.data.filter));
    } catch (e) {
      this.setData({ pageState: 'error' });
    }
  },

  onRetry() { this.fetch(); },
  onFilterTap(e) {
    const filter = e.currentTarget.dataset.filter;
    wx.vibrateShort({ type: 'light', fail() {} });
    this.applyFilter(filter); // 非法值由 applyFilter 统一回退到第一组
  },
  applyFilter(filter) {
    const f = FILTERS.indexOf(filter) >= 0 ? filter : FILTERS[0];
    const showList = f === '已签到'
      ? this.data.attended
      : this.data.list.filter((a) => a.viewStatus === f);
    this.setData({
      filter: f,
      showList,
      emptyText: EMPTY_TEXT[f]
    });
  },

  goDetail(e) {
    const row = this.data.showList.filter((x) => x.cardId === e.currentTarget.dataset.cardid)[0];
    if (!row) return;
    if (row.kind === 'attended') {
      wx.showToast({ title: `${row.title} · 已签到`, icon: 'none' });
      return;
    }
    if (row.applyState === '已录用') {
      wx.navigateTo({ url: `/pages/volunteer/enroll-detail/enroll-detail?id=${row.id}` });
    } else {
      // 待录用：回成功页查看位次 / 通知意愿 / 撤回申请
      wx.navigateTo({ url: `/pages/volunteer/apply-success/apply-success?id=${row.id}&signupId=${row.signupId}&seqNo=${row.seqNo || ''}` });
    }
  },
  goHome() { wx.switchTab({ url: '/pages/manager/activity-list/activity-list' }); }
});
