// pages/manager/confirm/confirm.js · 录用确认 v4
// 2026-12-03 修订：
// ① 四分组 → 三组（待录用 / 已录用 / 待提醒），签到名单已由考勤看板承担
// ② 删除 S8「未绑手机号补录」与 S9b「i志愿未匹配人员补录」——业务上不存在这两种情况
// ③ 唯一补录语义：i 志愿志愿时长签到失败，管理员事后从顶部搜索框按手机号精确匹配补录时长
// 交互点：①搜索防抖（只按手机号）②逐行录用/驳回 ③长按多选 ④全选反选 ⑤批量二次确认
//         ⑥撤销回退 ⑦时长补录 ⑧撞号消歧 ⑨符合要求筛选 ⑩退出多选 ⑪左滑快标
import { api } from '../../../services/api';
import { guardManager, THEME } from '../../../services/config';

const SCREEN_FILTERS = ['全部', '符合', '不符合', '待补充'];
const SCREEN_CLASS = { '符合': 'ok', '不符合': 'bad', '待补充': 'pending' };
const GROUPS = [
  { key: 'pending', label: '待录用' },
  { key: 'hired', label: '已录用' },
  { key: 'remindable', label: '待提醒' }
];

const stateText = (applyState) => (applyState === '已录用' ? '已录用' : (applyState === '未录用' ? '未录用' : '待录用'));

function decorateRows(rows, screenMap) {
  return (rows || []).map((item) => {
    const s = screenMap[item.signupId] || { state: '待补充', reason: '要求信息未同步', eligible: false };
    const dup = (rows || []).filter((r) => r.signupId !== item.signupId && r.phone && r.phone === item.phone)[0];
    return {
      ...item,
      volunteerStatus: stateText(item.applyState),
      screenState: s.state,
      screenClass: SCREEN_CLASS[s.state] || 'pending',
      screenReason: s.reason,
      conflictDrop: dup ? dup.signupId : '',
      _selected: false
    };
  });
}

Page({
  data: {
    activityId: '1',
    pageState: 'loading',
    groups: GROUPS,
    activeGroup: 'pending',
    groupCounts: { pending: 0, hired: 0, remindable: 0 },
    groupData: {},
    list: [],
    allList: [],
    keyword: '',
    multiMode: false,
    selectedCount: 0,
    showBatchConfirm: false,
    batchTargetStatus: '已录用',
    ambiguousCount: 0,
    activity: {},
    requirementText: '',
    screenFilters: SCREEN_FILTERS,
    screenFilter: '全部',
    screenCounts: { '全部': 0, '符合': 0, '不符合': 0, '待补充': 0 },
    lastBatch: null,
    showDetail: false,
    detailItem: null,
    // 时长补录
    searchRows: [],
    backfillTarget: null,
    canBackfill: false,
    showBackfill: false,
    backfillHours: '',
    backfillReason: 'i 志愿签到失败，现场实际到场，事后补录',
    hoursList: []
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
    // 首次 onShow 与 onLoad 重合；后续从报名详情/接龙管理返回时刷新三分组与补录列表。
    if (this._firstShow) { this._firstShow = false; return; }
    if (this.data.activityId) this.fetchData({ silent: true });
  },

  async fetchData(options = {}) {
    const silent = options && options.silent === true && this.data.allList.length > 0;
    if (!silent) this.setData({ pageState: 'loading' });
    try {
      const [res, actRes, hoursRes] = await Promise.all([
        api.call('registration.list', { activityId: this.data.activityId }),
        api.call('activity.get', { activityId: this.data.activityId }),
        api.call('hours.list', { activityId: this.data.activityId })
      ]);
      if (res.status === 'error') {
        this.setData({ pageState: 'error' });
        return;
      }
      const data = res.data || {};
      const activity = actRes.data || {};
      const r = activity.requirements || {};
      const reqParts = [];
      if (r.gender && r.gender !== '不限') reqParts.push(`性别 ${r.gender}`);
      if (r.minAge || r.maxAge) reqParts.push(`年龄 ${r.minAge || '不限'}–${r.maxAge || '不限'} 岁`);
      if (r.requiredTags && r.requiredTags.length) reqParts.push(`技能 ${r.requiredTags.join('/')}`);
      if (r.other) reqParts.push(r.other);
      const groupCounts = {};
      GROUPS.forEach((g) => { groupCounts[g.key] = (data[g.key] || []).length; });
      const allRows = [].concat(data.pending || [], data.hired || []);
      const list = decorateRows(data[this.data.activeGroup] || [], data.screen || {});
      const defaultHours = activity.duration ? String(Math.round(activity.duration / 60 * 10) / 10) : '2';
      this.setData({
        pageState: list.length === 0 ? 'empty' : 'normal',
        groupData: data,
        groupCounts,
        list,
        allList: list,
        activity,
        requirementText: reqParts.join(' · '),
        screenCounts: this.countScreen(decorateRows(allRows, data.screen || {})),
        ambiguousCount: allRows.filter((x) => x.matchState === '待消歧').length,
        hoursList: hoursRes.data || [],
        backfillHours: this.data.backfillHours || defaultHours
      }, () => this.applyFilters());
    } catch (e) {
      this.setData({ pageState: 'error' });
    }
  },

  countScreen(rows) {
    const counts = { '全部': rows.length };
    SCREEN_FILTERS.slice(1).forEach((f) => { counts[f] = rows.filter((x) => x.screenState === f).length; });
    return counts;
  },

  onGroupTap(e) {
    const key = e.currentTarget.dataset.key;
    const list = decorateRows(this.data.groupData[key] || [], this.data.groupData.screen || {});
    this.setData({
      activeGroup: key,
      list,
      allList: list,
      multiMode: false,
      selectedCount: 0,
      pageState: list.length === 0 ? 'empty' : 'normal'
    }, () => this.applyFilters());
  },

  onRetry() { this.fetchData(); },

  // ① 搜索：只按手机号前缀；补录要求精确 11 位命中唯一已录用记录
  onSearchInput(e) {
    const keyword = e.detail.value;
    this.setData({ keyword });
    clearTimeout(this._searchTimer);
    this._searchTimer = setTimeout(() => this.applySearch(keyword), 300);
  },
  async applySearch(keyword) {
    this.setData({ keyword });
    this.applyFilters();
    if (!/^1[3-9]\d{9}$/.test(keyword)) {
      this.setData({ searchRows: [], backfillTarget: null, canBackfill: false });
      return;
    }
    try {
      const res = await api.call('registration.search', { activityId: this.data.activityId, phone: keyword });
      const exact = (res.data || []).filter((r) => r.phone === keyword);
      this.setData({
        searchRows: (res.data || []).map((r) => ({ ...r, stateText: stateText(r.applyState) })),
        backfillTarget: exact.length === 1 && exact[0].applyState === '已录用' ? exact[0] : null,
        canBackfill: exact.length === 1 && exact[0].applyState === '已录用'
      });
    } catch (e) {
      this.setData({ searchRows: [], backfillTarget: null, canBackfill: false });
    }
  },

  onScreenFilterTap(e) {
    this.setData({ screenFilter: e.currentTarget.dataset.filter });
    this.applyFilters();
  },
  applyFilters() {
    const kw = this.data.keyword.trim();
    const filter = this.data.screenFilter;
    const list = this.data.allList.filter((r) => {
      const passKw = !kw || (r.phone && r.phone.indexOf(kw) === 0);
      const passScreen = filter === '全部' || r.screenState === filter;
      return passKw && passScreen;
    }).map((r) => {
      const hit = kw && r.phone ? r.phone.indexOf(kw) : -1;
      return {
        ...r,
        _hlHit: hit >= 0,
        _hlBefore: hit >= 0 ? r.phone.slice(0, hit) : '',
        _hlAfter: hit >= 0 ? r.phone.slice(hit + kw.length) : ''
      };
    });
    this.setData({ list, selectedCount: list.filter((x) => x._selected).length });
  },

  // ② 逐行录用 / 驳回
  markRow(e) {
    const { index, status } = e.currentTarget.dataset;
    const row = this.data.list[Number(index)];
    if (!row) return;
    if (row.applyState !== '待录用') {
      wx.showToast({ title: '仅待录用可操作，撤销后再改', icon: 'none' });
      return;
    }
    const commit = async () => {
      wx.vibrateShort({ type: 'light', fail() {} });
      const decision = status === '已录用' ? '录用' : '驳回';
      const res = await api.call('registration.hire', { signupId: row.signupId, decision });
      if (res.status !== 'success') {
        wx.showToast({ title: res.message || '操作失败', icon: 'none' });
        return;
      }
      this.patchRow(row.signupId, res.data.applyState);
      wx.showToast({ title: decision === '录用' ? '已录用，占用 1 个名额' : '已标记未录用', icon: 'none' });
    };
    if (row.screenState === '不符合') {
      wx.showModal({
        title: '与活动要求不符',
        content: `${row.name}：${row.screenReason}。仍要标记为「${status}」吗？`,
        confirmText: '仍然标记',
        cancelText: '返回',
        confirmColor: THEME.danger,
        success: (m) => { if (m.confirm) commit(); }
      });
      return;
    }
    commit();
  },

  // 取消录用：独立于“撤销上一步”，任何已录用记录都可回退到待录用并释放名额
  cancelHire(e) {
    const row = this.data.list[Number(e.currentTarget.dataset.index)];
    if (row) this.confirmCancelHire(row);
  },
  cancelHireById(e) {
    const id = String(e.currentTarget.dataset.id || '');
    const rows = [].concat(this.data.groupData.pending || [], this.data.groupData.hired || [], this.data.groupData.remindable || []);
    const row = rows.filter((r) => String(r.signupId) === id)[0] || this.data.detailItem;
    if (row) this.confirmCancelHire(row);
  },
  confirmCancelHire(row) {
    if (!row || row.applyState !== '已录用') return;
    wx.showModal({
      title: '确认取消录用？',
      content: `将取消 ${row.name} 的录用资格，释放 1 个名额，并移回待录用。已产生的考勤与时长补录记录保留。`,
      confirmText: '取消录用',
      cancelText: '返回',
      confirmColor: THEME.danger,
      success: async (m) => {
        if (!m.confirm) return;
        const res = await api.call('registration.cancelHire', { signupId: row.signupId });
        if (res.status !== 'success') {
          wx.showToast({ title: res.message || '取消失败', icon: 'none' });
          return;
        }
        this.setData({ showDetail: false, detailItem: null, lastBatch: null });
        wx.showToast({ title: '已取消录用，名额已释放', icon: 'success' });
        await this.fetchData();
      }
    });
  },

  patchRow(signupId, applyState) {
    const patch = {};
    this.data.list.forEach((r, i) => {
      if (r.signupId === signupId) patch[`list[${i}].applyState`] = applyState;
    });
    this.data.allList.forEach((r, i) => {
      if (r.signupId === signupId) {
        patch[`allList[${i}].applyState`] = applyState;
        patch[`allList[${i}].volunteerStatus`] = stateText(applyState);
      }
    });
    this.setData(patch);
    const gdata = { ...this.data.groupData };
    GROUPS.forEach((g) => {
      gdata[g.key] = (gdata[g.key] || []).map((r) =>
        r.signupId === signupId ? { ...r, applyState, volunteerStatus: stateText(applyState) } : r
      );
    });
    const counts = { ...this.data.groupCounts };
    counts.pending = gdata.pending.filter((r) => r.applyState === '待录用').length;
    counts.hired = gdata.hired.filter((r) => r.applyState === '已录用').length;
    this.setData({ groupData: gdata, groupCounts: counts });
  },

  onRowLongPress(e) {
    wx.vibrateShort({ type: 'medium', fail() {} });
    const list = this.data.list.map((r) => ({
      ...r, _selected: r.applyState === '待录用'
    }));
    this.setData({ multiMode: true, list, selectedCount: list.filter((r) => r._selected).length });
  },

  onRowTap(e) {
    if (this.data.multiMode) { this.toggleSelect(e); return; }
    const idx = Number(e.currentTarget.dataset.index);
    this.setData({ showDetail: true, detailItem: this.data.list[idx] || null });
  },
  closeDetail() { this.setData({ showDetail: false, detailItem: null }); },

  toggleSelect(e) {
    if (!this.data.multiMode) return;
    const idx = Number(e.currentTarget.dataset.index);
    const row = this.data.list[idx];
    if (!row || row.applyState !== '待录用') return;
    const next = !row._selected;
    this.setData({
      [`list[${idx}]._selected`]: next,
      selectedCount: this.data.selectedCount + (next ? 1 : -1)
    });
  },

  selectAll() {
    const candidates = this.data.list.filter((r) => r.applyState === '待录用');
    const allSelected = candidates.length > 0 && candidates.every((r) => r._selected);
    const list = this.data.list.map((r) =>
      r.applyState === '待录用' ? { ...r, _selected: !allSelected } : r
    );
    this.setData({ list, selectedCount: list.filter((r) => r._selected).length });
  },

  prepareBatch(e) {
    const target = e.currentTarget.dataset.status;
    const selected = this.data.list.filter((r) => r._selected);
    if (!selected.length) { wx.showToast({ title: '请先选择人员', icon: 'none' }); return; }
    this.setData({ showBatchConfirm: true, batchTargetStatus: target });
  },

  async confirmBatch() {
    const ids = this.data.list.filter((r) => r._selected).map((r) => r.signupId);
    const prevStatuses = {};
    this.data.list.forEach((r) => { prevStatuses[r.signupId] = r.applyState; });
    const decision = this.data.batchTargetStatus === '已录用' ? '录用' : '驳回';
    const res = await api.call('registration.batchConfirm', { signupIds: ids, decision });
    if (res.status === 'error') {
      wx.showToast({ title: res.message || '批量操作失败', icon: 'none' });
      return;
    }
    const nextState = decision === '录用' ? '已录用' : '未录用';
    const list = this.data.list.map((r) =>
      r._selected ? { ...r, applyState: nextState, volunteerStatus: stateText(nextState), _selected: false } : r
    );
    this.setData({
      list, allList: list,
      showBatchConfirm: false, multiMode: false, selectedCount: 0,
      lastBatch: { ids, prevStatuses }
    });
    wx.showToast({ title: `已${decision} ${ids.length} 人 · 可点撤销条回退`, icon: 'none', duration: 3000 });
    clearTimeout(this._undoTimer);
    this._undoTimer = setTimeout(() => this.setData({ lastBatch: null }), 3000);
  },

  undoBatch() {
    const batch = this.data.lastBatch;
    if (!batch) return;
    clearTimeout(this._undoTimer);
    api.call('registration.revert', { signupIds: batch.ids });
    const list = this.data.list.map((r) => {
      if (batch.ids.indexOf(r.signupId) < 0) return r;
      const applyState = batch.prevStatuses[r.signupId] || '待录用';
      return { ...r, applyState, volunteerStatus: stateText(applyState), _selected: false };
    });
    this.setData({ list, allList: list, lastBatch: null });
    wx.showToast({ title: '已撤销', icon: 'success' });
  },
  cancelBatch() { this.setData({ showBatchConfirm: false }); },

  // ⑧ 撞号消歧：同活动同手机号找另一行，不按姓名推定
  onConflictCard(e) {
    const { keep, drop } = e.currentTarget.dataset;
    if (!drop) { wx.showToast({ title: '未找到同手机号记录', icon: 'none' }); return; }
    const list = this.data.list.map((r) => {
      if (r.signupId === drop) return { ...r, matchState: '待消歧' };
      if (r.signupId === keep) return { ...r, matchState: '已匹配' };
      return r;
    });
    this.setData({ list, allList: list });
    wx.showToast({ title: '已标记待消歧，请人工核对', icon: 'none' });
  },

  exitMulti() {
    const list = this.data.list.map((r) => ({ ...r, _selected: false }));
    this.setData({ multiMode: false, list, selectedCount: 0 });
  },
  quickMark(e) {
    const { index, status } = e.currentTarget.dataset;
    this.markRow({ currentTarget: { dataset: { index, status } } });
  },

  // ⑦ 时长补录：顶部搜索框手机号精确命中唯一已录用记录后才可进入
  openBackfill() {
    if (!this.data.canBackfill || !this.data.backfillTarget) {
      wx.showToast({ title: '请输入已录用人员的 11 位手机号', icon: 'none' });
      return;
    }
    this.setData({ showBackfill: true });
  },
  closeBackfill() { this.setData({ showBackfill: false }); },
  onBackfillHoursInput(e) { this.setData({ backfillHours: e.detail.value }); },
  onBackfillReasonInput(e) { this.setData({ backfillReason: e.detail.value }); },
  async confirmBackfill() {
    const target = this.data.backfillTarget;
    if (!target) return;
    const hours = Number(this.data.backfillHours);
    if (!hours || hours <= 0 || hours > 24) {
      wx.showToast({ title: '时长需在 0–24 小时之间', icon: 'none' });
      return;
    }
    const res = await api.call('hours.backfill', {
      activityId: this.data.activityId,
      phone: target.phone,
      hours,
      reason: this.data.backfillReason.trim() || '签到失败，事后补录'
    });
    if (res.status !== 'success') {
      wx.showToast({ title: res.message || '补录失败', icon: 'none' });
      return;
    }
    wx.vibrateShort({ type: 'light', fail() {} });
    this.setData({ showBackfill: false });
    wx.showToast({ title: `已为 ${target.name} 补录 ${hours} 小时`, icon: 'success' });
    this.fetchData();
  },

  onPullDownRefresh() { this.fetchData().then(() => wx.stopPullDownRefresh()); },
  noop() {}
});
