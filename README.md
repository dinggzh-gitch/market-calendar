# 2026–2027 市场事件驱动与玩法 B 作战台

专为 **A 股 + 全球宏观 + 加密货币** 事件驱动、预期差埋伏（玩法 B）打造的在线日历与思考分析工作台，部署在 GitHub Pages，零服务器费用、零外部 CDN 依赖（国内网络直接可访问），并由 GitHub Actions 自动实时更新行情与事件状态。

## 核心能力

- **65 项核实事件（2026–2027）**：覆盖美联储/日本央行/欧洲央行议息、中国两会/政治局会议/中央经济工作会议/中共二十一大、全球 AI/科技/医药/能源/车展/航展、加密货币公链升级与全球峰会、A 股财报红线与跨年生肖暗线。
- **每日 4 次自动实时更新**（`.github/workflows/auto-update.yml`，北京时间 00:15 / 10:00 / 16:00 / 22:00）：
  - 自动抓取免费公开的 A 股/港股/美股/黄金/美元/日元/10Y 美债、BTC/ETH/SOL 现货行情、加密恐慌贪婪指数与美联储官方 RSS 动态，写入 `data/live_pulse.json`。
  - 自动按北京时间归档已过日期的事件为 `done`（已发生复盘库），校验无误后自动重新部署上线。
- **个人分析与实战工具**：每条事件内置 2 个引导思考题与本地笔记框、玩法 B 潜伏观察池、A 股/加密双模式「以损定仓」计算器，以及一键导出含个人笔记的 Markdown / JSON 备份。
- **手机端 PWA**：支持 Safari / Chrome「添加到主屏幕」全屏运行，断网时仍可查看上次同步的内容。

## 如何更新事件日历（3 种方式）

1. **GitHub 网页直接改（最省事）**：打开本仓库的 `data/events.json` → 点击右上角铅笔图标编辑 → Commit 到 `main` 分支 → 约 1 分钟后在线网站自动更新。
2. **手动触发实时行情刷新**：打开仓库顶部 `Actions` → 选择 `Auto Update Live Pulse & Calendar` → 点击 `Run workflow`。
3. **本地编辑后推送**：改完 `data/events.json` 后运行 `npm run validate` 确认无错，再 `git push`。

### 新增事件 JSON 模板

```json
{
  "id": "2027-06-example",
  "date": "2027-06-15",
  "endDate": "2027-06-17",
  "dateDisplay": "2027-06-15 ~ 17",
  "period": "2027-q2",
  "status": "confirmed",
  "category": "tech",
  "markets": ["A股", "美股"],
  "tier": "A",
  "title": "事件标题",
  "summary": "一句话核心看点",
  "facts": "客观背景与事实说明",
  "mapping": "A股 / 美股 / 加密产业链映射方向",
  "playbook": "历史资金博弈节奏（买预期还是买事实）",
  "ambush": "玩法 B 提前埋伏窗口与排雷提示",
  "prompts": ["引导思考问题 1", "引导思考问题 2"]
}
```

> 字段取值：`status` 可选 `confirmed` / `habit` / `statutory` / `done`；`category` 可选 `macro` / `policy` / `tech` / `crypto` / `cycle`；`tier` 可选 `S` / `A`；`endDate` 为多日事件可选字段。

## 本地预览

由于浏览器限制 `file://` 直接 `fetch` 本地 JSON，本地预览请启动静态服务器：

```bash
python -m http.server 8080
# 或
npx serve .
```

然后打开 `http://localhost:8080`。

## 手机端安装成独立 App

- **iPhone (Safari)**：打开你的 GitHub Pages 网址 → 点击底部分享按钮 → 选择**「添加到主屏幕」**。
- **Android (Chrome / Edge)**：打开网址 → 点击右上角菜单 → 选择**「添加到主屏幕 / 安装应用」**。

## 隐私与免责声明

- **隐私**：你在页面里写的所有事件思考笔记、标星重点和潜伏池数据仅保存在当前设备的浏览器 `localStorage`，不会上传至仓库。跨设备同步请使用页面「手机安装与备份」页的 JSON 导出/导入。
- **免责声明**：本项目所有内容仅供个人研究、学习与日程追踪，不构成任何投资建议；标注为“往年惯例（`habit`）”的日期为历史规律推算，最终请以官方公告为准。
