// components/bottom-sheet/bottom-sheet.js
// 半屏弹层：下拉超过 1/3 高度关闭、点遮罩关闭、锁定页面滚动
// 用法：<bottom-sheet show="{{show}}" title="标题" bind:close="onSheetClose"> 内容 </bottom-sheet>
Component({
  properties: {
    show: {
      type: Boolean,
      value: false,
      observer(next) {
        // 每次打开都重置位移，避免上次拖拽残留
        if (next) this.setData({ translateY: 0, dragging: false });
      }
    },
    title: { type: String, value: '' },
    closeOnMask: { type: Boolean, value: true }
  },

  data: {
    translateY: 0,   // 手指下拉的实时位移(px)
    dragging: false, // 拖拽中：关闭 transition，松手后开启回弹动画
    sheetHeight: 0   // 弹层内容高度，用于计算 1/3 阈值
  },

  lifetimes: {
    attached() {
      // 组件内查询必须 .in(this)，拿到弹层真实高度
      wx.createSelectorQuery()
        .in(this)
        .select('.bs-body')
        .boundingClientRect((rect) => {
          if (rect) this.setData({ sheetHeight: rect.height });
        })
        .exec();
    }
  },

  methods: {
    onMaskTap() {
      if (this.properties.closeOnMask) this.close();
    },
    onTouchStart(e) {
      this._startY = e.touches[0].clientY;
      this.setData({ dragging: false });
    },
    onTouchMove(e) {
      const dy = e.touches[0].clientY - this._startY;
      if (dy > 0) this.setData({ translateY: dy, dragging: true }); // 只允许下拉
    },
    onTouchEnd() {
      const threshold = this.data.sheetHeight / 3 || 120;
      if (this.data.translateY > threshold) {
        this.close();
      } else {
        this.setData({ translateY: 0, dragging: false }); // 未达阈值回弹
      }
    },
    close() {
      this.setData({ translateY: 0, dragging: false });
      this.triggerEvent('close');
    },
    noop() {} // catch 事件：阻止遮罩下的页面滚动
  }
});
