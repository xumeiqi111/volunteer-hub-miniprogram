// pages/manager/match/match.js
// 录用建议：分步骨架、分数count-up、引用高亮(quote-highlight)、fallback横幅、重生成、复制
import { api } from '../../../services/api';
import { guardManager } from '../../../services/config';

Page({
  data: {
    activityId: '1',
    loading: false,
    loadingStep: 0,        // 分步文案：0解析自述 1提取标签 2生成理由
    list: [],
    isFallback: false,
    message: '',
    error: '',              // 云端返回的真实失败原因，不再静默成空白页
    isPermissionError: false,
    latency: 0,
    hasGenerated: false,
    confirmed: false,        // 推荐名单是否已确认录用
    confirmedCount: 0
  },

  onLoad(options) {
    this._firstShow = true;
    this._authorized = !!guardManager();
    if (!this._authorized) return;
    this.setData({ activityId: options.id || '1' });
  },
  onShow() {
    if (!this._authorized) return;
    if (this._firstShow) { this._firstShow = false; return; }
    // 已生成但未确认的建议名单，在从其他管理页返回后按最新申请状态重新计算。
    if (this.data.hasGenerated && !this.data.confirmed) this.generate();
  },

  async generate() {
    this.setData({ loading: true, loadingStep: 0, isFallback: false, list: [], error: '', isPermissionError: false });
    // 分步骨架文案：3 步，每步 ~300ms
    this._stepTimer = setInterval(() => {
      if (this.data.loadingStep < 2) this.setData({ loadingStep: this.data.loadingStep + 1 });
    }, 350);

    let res;
    try {
      res = await api.call('agent.match', { activityId: this.data.activityId });
    } catch (e) {
      res = { status: 'error', data: null, message: '生成失败，请重试' };
    } finally {
      // 无论成功、失败还是抛错，都必须停掉分步骨架的定时器
      clearInterval(this._stepTimer);
    }

    // agent.match 在云端先过 assertManager；无权限 / 活动不存在 / 网络失败都会被包成 error。
    // 旧实现只取 res.data，这类响应会被渲染成「空白页」，此处显式给出真实原因。
    if (!res || res.status === 'error') {
      const message = (res && res.message) || '生成失败，请重试';
      this.setData({
        loading: false,
        list: [],
        error: message,
        isPermissionError: message.indexOf('无权限') >= 0 || message.indexOf('管理委员') >= 0,
        isFallback: false,
        unverifiedCount: 0,
        hasGenerated: false
      });
      return;
    }

    const fallback = res.status === 'fallback';
    const unverified = (res.data || []).filter((r) => r.unverified || !r.quote).length;
    const list = (res.data || []).map((r) => ({ ...r, showQuote: false }));

    this.setData({
      loading: false,
      list,
      isFallback: fallback,
      message: res.message || '',
      error: '',
      isPermissionError: false,
      latency: res.latency_ms || 0,
      unverifiedCount: unverified,
      hasGenerated: true,
      confirmed: false,        // 重新生成后重置确认态
      confirmedCount: 0
    });
  },

  // ③ 点击理由 → 高亮自述原文片段（组件内部做 substring 校验）
  highlightQuote(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = this.data.list.slice();
    list[index] = { ...list[index], showQuote: !list[index].showQuote };
    this.setData({ list });
    wx.vibrateShort({ type: 'light', fail() {} });
  },

  // ⑤ 重新生成（保留上次结果做对比）
  regenerate() {
    this.setData({ hasGenerated: false });
    this.generate();
  },

  // ⑥ 确认推荐名单：二次确认 → 批量标记报名 → 结果态（这是建议性录用，法定报名仍由人在 i 志愿完成）
  confirmRecommend() {
    if (this.data.confirmed) return;
    const list = this.data.list;
    if (!list.length) return;
    const names = list.map((r) => r.name).join('、');
    wx.showModal({
      title: '确认推荐名单',
      content: `将推荐 ${list.length} 人进入报名名单：${names}。此操作仅同步本小程序，法定报名仍需在 i 志愿后台完成。`,
      confirmText: '确认推荐',
      cancelText: '再想想',
      success: (m) => { if (m.confirm) this.doConfirm(list); }
    });
  },

  async doConfirm(list) {
    wx.showLoading({ title: '提交中…', mask: true });
    const ids = list.map((r) => r.signupId);
    // v1.7：录用建议确认走批量录用，名额由后端原子 +1（旧 volunteerStatus 入参已废弃）
    const res = await api.call('registration.batchConfirm', {
      signupIds: ids,
      decision: '录用'
    });
    wx.hideLoading();
    wx.vibrateShort({ type: 'light', fail() {} });
    if (res.status === 'error') {
      wx.showToast({ title: res.message || '提交失败', icon: 'error' });
      return;
    }
    this.setData({ confirmed: true, confirmedCount: (res.data && res.data.count) || ids.length });
  },

  // 复制名单：降级为次级入口，方便线下人工核对
  copyList() {
    const text = this.data.list.map((r, i) =>
      `${i + 1}. ${r.name}（${r.score}分）：${r.reason}`
    ).join('\n');
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '建议名单已复制', icon: 'success' })
    });
  },

  noop() {}
});
