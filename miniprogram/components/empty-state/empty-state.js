Component({
  properties: {
    title: { type: String, value: '暂无数据' },
    desc: { type: String, value: '这里空空如也' },
    btnText: { type: String, value: '' },   // 默认不显示按钮，内嵌空态只留线稿+文案
    compact: { type: Boolean, value: false } // 内嵌场景等比缩小，视觉语法保持一致
  },
  methods: {
    onAction() {
      this.triggerEvent('action');
    }
  }
})