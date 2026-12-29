// components/quote-highlight/quote-highlight.js
// 引用证据：把 AI 给出的引用片段(quote)在自述原文(selfIntro)里高亮
// 关键：quote 必须是 selfIntro 的 substring，否则视为"未校验引用"，不高亮
// 用法：<quote-highlight text="{{item.selfIntro}}" quote="{{item.quote}}" active="{{item.showQuote}}" />
Component({
  properties: {
    text: { type: String, value: '' },   // 自述原文
    quote: { type: String, value: '' },  // AI 引用片段
    active: { type: Boolean, value: false }
  },

  data: {
    before: '',       // 高亮片段之前的文本
    hit: '',          // 命中的高亮片段
    after: '',        // 之后的文本
    verified: false   // 引用是否通过 substring 校验
  },

  observers: {
    'text, quote': function (text, quote) {
      if (!text || !quote) {
        this.setData({ before: text, hit: '', after: '', verified: false });
        return;
      }
      const idx = text.indexOf(quote);
      if (idx < 0) {
        // 引用不在原文里 → 打脸风险，不高亮，整段原样展示
        this.setData({ before: text, hit: '', after: '', verified: false });
        return;
      }
      this.setData({
        before: text.slice(0, idx),
        hit: quote,
        after: text.slice(idx + quote.length),
        verified: true
      });
    }
  }
});
