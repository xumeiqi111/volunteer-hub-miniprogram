// pages/manager/attendance/attendance.js · 考勤看板 v2（视觉层重构 · 契约冻结）
// 勾选"已到"语义=需接收提醒，不是法定签到。所有统计从 list 派生，不写死。
import { api } from '../../../services/api';
import { guardManager, TEMPLATE_IDS } from '../../../services/config';

// 签退提醒 = 三类模板中的「开场前 30 分钟提醒」（索引 1）。
// 必须按索引从统一来源取，禁止硬编码模板 ID —— 批次 D 替换真实 ID 时只改 config.js 一处即可。
const SIGN_OFF_TEMPLATE = TEMPLATE_IDS[1];

Page({
  data: {
    activityId: '1',
    pageState: 'loading',
    list: [],
    markedCount: 0,
    total: 0,
    unmarkedCount: 0,
    rate: 0,
    unauthorizedCount: 0,
    today: '',
    showPreview: false,
    preview: null,
    showResult: false,
    result: null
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
    if (this._firstShow) { this._firstShow = false; return; }
    if (this.data.activityId) this.fetchData({ silent: true });
  },
  onPullDownRefresh() {
    this.fetchData().then(() => wx.stopPullDownRefresh());
  },

  async fetchData(options = {}) {
    const silent = options && options.silent === true && this.data.list.length > 0;
    if (!silent) this.setData({ pageState: 'loading' });
    try {
      const res = await api.call('attendance.list', { activityId: this.data.activityId });
      if (res.status === 'error') { this.setData({ pageState: 'error' }); return; }
      // WXML 不支持 charAt 方法调用，头像首字在 JS 层预计算
      const list = (res.data || []).map((r) => ({ ...r, initial: (r.name || '志').slice(0, 1) }));
      const markedCount = list.filter((r) => r.marked).length;
      const total = list.length;
      const d = new Date();
      this.setData({
        pageState: 'normal',
        list,
        markedCount,
        total,
        unmarkedCount: total - markedCount,
        rate: total > 0 ? Math.round(markedCount * 100 / total) : 0,
        // 未开启通知的人转人工提醒；与 marked 是否勾选无关（spec v1.7 §五.7）
        unauthorizedCount: list.filter((r) => r.notifyWanted === false).length,
        today: `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
      });
    } catch (e) {
      this.setData({ pageState: 'error' });
    }
  },

  // 勾选已到：统计同步派生
  toggleMark(e) {
    const index = Number(e.currentTarget.dataset.index);
    const marked = !this.data.list[index].marked;
    wx.vibrateShort({ type: 'light', fail() {} });
    api.call('attendance.mark', { signupId: this.data.list[index].signupId, marked });
    const markedCount = this.data.markedCount + (marked ? 1 : -1);
    const total = this.data.list.length;
    this.setData({
      [`list[${index}].marked`]: marked,
      markedCount,
      unmarkedCount: total - markedCount,
      rate: total > 0 ? Math.round(markedCount * 100 / total) : 0
    });
  },

  async prepareSend() {
    if (this.data.markedCount === 0) {
      wx.showToast({ title: '请先勾选已到场的人', icon: 'none' });
      return;
    }
    const res = await api.call('reminder.preview', {
      activityId: this.data.activityId,
      templateId: SIGN_OFF_TEMPLATE
    });
    this.setData({ showPreview: true, preview: res.data });
  },
  closePreview() { this.setData({ showPreview: false }); },

  async confirmSend() {
    wx.showLoading({ title: '发送中…', mask: true });
    const res = await api.call('reminder.send', {
      activityId: this.data.activityId,
      templateId: SIGN_OFF_TEMPLATE
    });
    wx.hideLoading();
    this.setData({ showPreview: false, showResult: true, result: res.data });
  },
  closeResult() { this.setData({ showResult: false }); },

  copyManual() {
    const names = (this.data.preview && this.data.preview.manualList || [])
      .map((m) => m.name).join('、');
    const text = `【签退提醒】请 ${names} 同学尽快完成签退确认，谢谢！`;
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '话术已复制', icon: 'success' })
    });
  },
  noop() {}
});
