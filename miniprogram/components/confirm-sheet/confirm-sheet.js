// components/confirm-sheet/confirm-sheet.js
// 二次确认弹层：主/次按钮、危险操作红色、可传摘要列表
// 用法：<confirm-sheet show="{{show}}" title="批量标记" summary="{{list}}"
//         danger="{{false}}" confirmText="确认标记" bind:confirm="onConfirm" bind:cancel="onCancel" />
Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '请确认' },
    desc: { type: String, value: '' },
    summary: { type: Array, value: [] },      // [{ label, value }]
    danger: { type: Boolean, value: false },  // 危险操作主按钮变红
    confirmText: { type: String, value: '确认' },
    cancelText: { type: String, value: '取消' },
    loading: { type: Boolean, value: false }
  },
  methods: {
    onConfirm() {
      if (this.properties.loading) return;
      this.triggerEvent('confirm');
    },
    onCancel() {
      this.triggerEvent('cancel');
    },
    noop() {}
  }
});
