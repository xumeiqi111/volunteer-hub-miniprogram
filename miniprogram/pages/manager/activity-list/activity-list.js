// pages/manager/activity-list/activity-list.js
import { api } from '../../../services/api';
import { getRole, getOpenid, THEME } from '../../../services/config';
import { syncTabBar } from '../../../services/tabbar';

const FILTERS = ['全部', '报名中', '已满', '已结束'];

// 问候语随时间变化：上午好/下午好/晚上好，深夜归「你好」（对齐本地真实时间）
function currentGreeting() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return '上午好';
  if (h >= 12 && h < 18) return '下午好';
  if (h >= 18 && h < 23) return '晚上好';
  return '你好';
}

// v1.7 方案 C：描边 + 状态胶囊 + 轻投影，全部由 applyState 自动驱动；长按不改样式。
function decorate(a, role) {
  const state = a.myApplyState || '待接龙';
  let cardClass = '';
  let statusClass = a.status === '已满' ? 'status-full' : 'status-ing';
  let stateLabel = a.status;
  if (role === 'volunteer') {
    if (state === '已录用') {
      cardClass = 'card-hired';
      statusClass = 'status-hired';
      stateLabel = '已录用·待到场';
    } else if (state === '待录用') {
      cardClass = 'card-pending';
      statusClass = 'status-pending';
      stateLabel = '已申请·待录用';
    } else if (state === '待接龙') {
      stateLabel = '待接龙';
    } else {
      stateLabel = state; // 未录用 / 已撤回 / 已取消报名回到普通卡片态
    }
  }
  if (a.ended) {
    cardClass += ' card-ended';
    statusClass = 'status-end';
    stateLabel = a.status === '已关闭' ? '已关闭' : '已结束';
  }
  return {
    ...a,
    displayState: state,
    cardClass: cardClass.trim(),
    statusClass,
    stateLabel,
    progress: a.capacity > 0 ? Math.min(100, Math.max(0, Math.round(a.signupCount * 100 / a.capacity))) : 0
  };
}

// 进行中按 startAt 升序在前；已结束/已关闭降透明沉底，同组内按 startAt 倒序（spec §1.3）
function sortActivities(list) {
  return list.slice().sort((x, y) => {
    const xe = x.ended ? 1 : 0;
    const ye = y.ended ? 1 : 0;
    if (xe !== ye) return xe - ye;
    return xe ? y.startAt - x.startAt : x.startAt - y.startAt;
  });
}

Page({
  data: {
    pageState: 'loading', // loading / empty / error / degraded / normal
    list: [],             // 全部活动（原始）
    showList: [],         // 当前筛选后的活动
    filters: FILTERS,
    activeFilter: '全部',
    filterCounts: {},     // 各状态数量角标
    degradedCount: 0,     // 待办计数（满员/将满），表现为空状态提示条
    serviceCount: 0,      // 首页动态数字：签到到场的累计活动数（每人不同）
    greeting: '你好',     // 顶部问候语，onShow 按真实时间刷新
    role: 'manager',
    errorMsg: ''
  },

  onLoad() {
    this.setData({ role: getRole() });
  },
  onShow() {
    syncTabBar(this, 0);
    // 每次进入页面按真实时间刷新问候语（跨时段停留在后台再回来也能更新）
    this.setData({ greeting: currentGreeting() });
    // 角色可能改变；无论角色是否变化都必须重拉活动列表，
    // 否则从接龙管理/录用确认返回后，名额与「已满」状态会停留在旧数据。
    const role = getRole();
    if (role !== this.data.role) this.setData({ role });
    this.fetchList({ silent: true });
  },

  onPullDownRefresh() {
    this.fetchList().then(() => wx.stopPullDownRefresh());
  },

  async fetchServiceCount() {
    try {
      const res = await api.call('volunteer.stats', { openid: getOpenid() });
      if (res && res.status === 'success') {
        // 管理者=本人创建活动数；志愿者=签到到场次数（spec §5.3）
        const field = getRole() === 'manager' ? 'created' : 'attended';
        this.setData({ serviceCount: res.data[field] || 0 });
      }
    } catch (e) {
      // 统计失败不阻塞列表，数字保留原值
    }
  },

  async fetchList(options = {}) {
    // silent：onShow 静默刷新，已有列表时不闪骨架；下拉/错误重试仍显示完整加载态。
    const silent = options && options.silent === true && this.data.list.length > 0;
    if (!silent) this.setData({ pageState: 'loading' });
    try {
      const [res, statsRes] = await Promise.all([
        api.call('activity.list'),
        api.call('volunteer.stats', { openid: getOpenid() })
      ]);
      if (res.status === 'error') {
        this.setData({ pageState: 'error', errorMsg: res.message });
        return;
      }
      // 纯展示字段在 JS 层算好：进度条宽度、状态胶囊、C 组合卡片样式、结束态沉底
      const role = getRole();
      const list = sortActivities((res.data || []).map((a) => decorate(a, role)));
      if (list.length === 0) {
        this.setData({ pageState: 'empty', list: [], showList: [] });
        return;
      }
      // 统计各状态数量（角标）
      const filterCounts = { '全部': list.length };
      FILTERS.slice(1).forEach((f) => {
        filterCounts[f] = list.filter((a) => a.status === f).length;
      });
      // degraded：报名中且接近满员（≥90%）视为"待关注"
      const degradedCount = list.filter((a) =>
        a.status === '报名中' && a.signupCount / a.capacity >= 0.9
      ).length;
      const countField = role === 'manager' ? 'created' : 'attended';
      const serviceCount = statsRes && statsRes.status === 'success'
        ? (statsRes.data[countField] || 0) : 0;
      this.setData({
        pageState: degradedCount > 0 ? 'degraded' : 'normal',
        list,
        filterCounts,
        degradedCount,
        serviceCount
      }, () => this.applyFilter(this.data.activeFilter));
    } catch (e) {
      this.setData({ pageState: 'error', errorMsg: '网络异常' });
    }
  },

  // 状态筛选 chip
  onFilterTap(e) {
    this.applyFilter(e.currentTarget.dataset.filter);
  },
  applyFilter(filter) {
    const showList = filter === '全部'
      ? this.data.list
      : this.data.list.filter((a) => a.status === filter);
    this.setData({ activeFilter: filter, showList });
  },

  onCardTap(e) {
    const { id, state, ended, signupId } = e.currentTarget.dataset;
    // 管理者：全部共管活动进活动详情（录用/考勤入口）
    if (getRole() === 'manager') {
      wx.navigateTo({ url: `/pages/manager/activity-detail/activity-detail?id=${id}` });
      return;
    }
    // 结束态：志愿者只读提示，不可再申请/取消
    if (ended || state === '已结束' || state === '已关闭') {
      wx.vibrateShort({ type: 'light', fail() {} });
      wx.showToast({ title: '该志愿已结束', icon: 'none' });
      return;
    }
    // 已录用看报名详情（时间/地点/到场提醒/限时取消）；待录用回成功页（位次/撤回）
    if (state === '已录用') {
      wx.navigateTo({ url: `/pages/volunteer/enroll-detail/enroll-detail?id=${id}` });
      return;
    }
    if (state === '待录用') {
      wx.navigateTo({ url: `/pages/volunteer/apply-success/apply-success?id=${id}&signupId=${signupId || ''}` });
      return;
    }
    // 待接龙 / 未录用 / 已撤回 / 已取消报名 → 申请页（活动报名中才允许重申）
    wx.navigateTo({ url: `/pages/volunteer/signup/signup?id=${id}` });
  },

  onLongPress(e) {
    const { id, title } = e.currentTarget.dataset;
    // 长按只给震动反馈 + 菜单，绝不改变卡片样式；志愿者菜单不含「关闭接龙/取消接龙」
    wx.vibrateShort({ type: 'light', fail() {} });
    const isManager = getRole() === 'manager';
    const items = isManager ? ['分享活动', '关闭接龙', '复制活动名'] : ['分享活动', '复制活动名'];
    wx.showActionSheet({
      itemList: items,
      success: (res) => {
        const label = items[res.tapIndex];
        if (label === '分享活动') {
          wx.showToast({ title: '点右上角…分享', icon: 'none' });
        } else if (label === '关闭接龙') {
          wx.showModal({
            title: '关闭接龙',
            content: '关闭后志愿者将无法继续报名，确定关闭？',
            confirmColor: THEME.danger,
            success: (m) => {
              if (m.confirm) api.call('activity.close', { activityId: id }).then(() => this.fetchList());
            }
          });
        } else if (label === '复制活动名') {
          wx.setClipboardData({ data: title, success: () => wx.showToast({ title: '已复制' }) });
        }
      }
    });
  },

  // 从卡片按钮直达报名确认/考勤（管理者）
  goConfirm(e) {
    wx.navigateTo({ url: `/pages/manager/confirm/confirm?id=${e.currentTarget.dataset.id}` });
  },
  goAttendance(e) {
    wx.navigateTo({ url: `/pages/manager/attendance/attendance?id=${e.currentTarget.dataset.id}` });
  },

  goRoleSwitch() {
    wx.navigateTo({ url: '/pages/common/role-switch/role-switch' });
  },
  goProfile() {
    wx.switchTab({ url: '/pages/common/profile-home/profile-home' });
  },
  onCreate() {
    // 创建志愿在管理者自定义 tabBar 中是独立 tab 项，必须 switchTab（spec §5.5）
    if (getRole() !== 'manager') {
      wx.showToast({ title: '仅管理委员可创建活动', icon: 'none' });
      return;
    }
    wx.switchTab({ url: '/pages/manager/activity-create/activity-create' });
  },
  goBrowse() {
    // 志愿者空态：切回管理者演示视角浏览全部活动（演示模式，见交互规格 §6）
    wx.navigateTo({ url: '/pages/common/role-switch/role-switch' });
  },
  noop() {} // catchtap：阻止卡片内按钮冒泡到 onCardTap
});
