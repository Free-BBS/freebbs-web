# FreeBBS 前端

页面由根目录的 `page-shell.js` 在服务端拼装，浏览器直接加载 CSS 和经典脚本。

| 目录                             | 放什么                                                 |
| -------------------------------- | ------------------------------------------------------ |
| `pages/`                         | 路由对应的 HTML，保留页面自己的内容和资源              |
| `shell/`                         | 全站外壳、导航、会话、排版、通知及公共运行时           |
| `shared/`                        | 多个功能共用的小工具，包括 HTML 转义、API 地址和令牌键 |
| `features/<功能>/`               | 同一功能的 JS 和 CSS，例如讨论区、课程、知识库         |
| `assets/`、`data/`、`downloads/` | 图片和字体、静态数据、供用户下载的文件                 |

## 新增页面

1. 在 `pages/` 新建 HTML，并在根目录 `server.js` 的 `pages` 路由表登记对外网址和文件路径。
2. 通过 `data-shell` 选择外壳。`app` 提供导航和账号区，`auth` 用于认证页，`plain` 用于轻量页面，`bare` 适合自行管理 head 的页面，`none` 用于自包含嵌入页。
3. 用标记定位公共内容。下面是一个使用讨论区功能的最小页面。

```html
<!doctype html>
<html lang="zh-CN" data-shell="app" data-app-features="discussion">
  <head>
    <!-- shell:head -->
    <title>讨论区</title>
    <link rel="stylesheet" href="/features/discussion/discussion.css" />
    <!-- shell:head-end -->
  </head>
  <body>
    <div class="page-shell">
      <!-- shell:header -->
      <main class="main-content"></main>
    </div>
    <!-- shell:scripts -->
  </body>
</html>
```

`data-app-features` 的名字来自 `page-shell.js` 的 `APP_FEATURE_SCRIPTS`。普通页面无需此属性。页面确实需要先运行自己的脚本时，用 `<!-- shell:scripts -->` 加载共享运行时，在页面脚本之后放 `<!-- shell:app -->`。需要让公共样式覆盖页面基础样式时，可在 `shell:head` 的 `base` 属性中列出资源路径。导航、字体、公共 CSS 和 JS 统一由外壳插入。静态资源使用 ETag 重新验证。

## 修改功能

功能可调用外壳公开的 API，或监听会话与用户渲染事件。页面功能通过 `window.FreeBbsFeatures` 注册，由 `shell/app-boot.js` 按固定顺序启动。改动其他页面也依赖的工具时，要同时检查浏览器加载顺序和 Node 调用方。

主题颜色维护在 `shell/theme-tokens.css`。页面专属样式放在对应功能目录，共用控件在已有样式中维护。本次演示将导航图标尺寸和导航组间距折回 `shell/styles.css`，其余公共视觉规则保留在 `ui-polish.css` 和 `ui-system.css`。

在仓库根目录运行 `npm run check:frontend-structure`，检查外壳依赖、按页脚本顺序、手抄导航、公共引用、静态版本号和重复的 HTML 转义实现。
