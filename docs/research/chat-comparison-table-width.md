# 聊天对照表中的长单元格

读者需要沿列比较论文的排名、点赞数和许可证。早期七列表格里，一条长标题就可能挤得 `21` 和 `Fork` 换行。KBot 保留表格的行列关系，让短值保持一行，把少数长字段的全文放在所属行下方。

## 选择行下展开的依据

在 Chromium 原型中，第 3 条记录使用模拟长标题，下方保留 4 条记录。下表记录展开后第 4 条向下移动的距离，单位为 CSS 像素。

| 展开位置 | 850 px 宽的表格区域 | 480 px 宽的表格区域 |
| --- | ---: | ---: |
| 原单元格 | 90 | 112 |
| 所属行下方的通栏详情 | 83 | 83 |
| 独立阅读窗 | 0 | 0 |

通栏详情让长文能借用整行宽度，下一条记录仍排在详情之后。独立阅读窗可以保持行的位置，但在窄窗中会遮住部分比较项。最终采用行下展开，既能核对同一行的多个字段，也能一键收起后继续读下一行。这组测量只描述原型里这一条长标题的效果。

设计依据包括用表格支持沿列比较、让宽表在局部滚动，以及从具体单元格展开详情。[GOV.UK 表格指南](https://design-system.service.gov.uk/components/table/) · [USWDS 表格指南](https://designsystem.digital.gov/components/table/) · [W3C 回流说明](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) · [PatternFly 表格展开指南](https://www.patternfly.org/components/table/design-guidelines/)

## 已采用的交互

- 已完成的 Bot 回复中，普通矩形表格按实际列宽和阅读字号判断长字段。可折叠字段超过四行时显示两行预览；短数字和短标识保持一行，数字列右对齐。
- 默认每行查看一个字段。启用「多项对照」后，可在同一行展开多个字段；打开两项及以上时，行内显示「全部收起」。收起后焦点回到该行的展开按钮。
- 展开内容保留原文和链接。聊天搜索可以找到折叠内容，定位匹配项时自动展开对应字段。

实现与回归用例可分别查阅[聊天表格渲染](../../product/workbench/desktop/chat-tables.js)和[桌面布局专项](../../product/workbench/test/desktop-layout.mjs)。在仓库根目录运行 `npm run test:desktop --prefix product/workbench -- --layout` 可复验。
