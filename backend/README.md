# Backend

推荐从仓库根目录启动本地前后端：

```bash
npm install
npm run start:local
```

`start:local` 会加载 `backend/.env`。`npm run start:backend` 只是直接执行
`node backend/server.js`，不会自动加载该文件；若需要单独启动后端，必须先在当前 shell 中
显式导出环境变量：

```bash
set -a
source backend/.env
set +a
npm run start:backend
```

默认监听：

- API: `http://127.0.0.1:3001`

可用环境变量：

- `API_HOST`
- `API_PORT`
- `BACKEND_IP`：MySQL 服务器 IP。若未设置，自动回退为本机 IPv4 地址
- `MYSQL_PORT`
- `MYSQL_USER`
- `MYSQL_PASSWORD`
- `MYSQL_DATABASE`
- `AUTH_SECRET`
- `AGENT_URL`：freebbs-agent 服务地址，默认 `http://127.0.0.1:5001`
- `AGENT_SERVICE_TOKEN`：agent 读取系统设置时使用的服务令牌，至少 32 个字符
- `AGENT_SETTINGS_REQUIRED`：设为 `true` 时要求内部设置 API 必须就绪；令牌缺失或
  API 失效会导致启动失败或健康检查返回 `503`。默认 `false`，仅供本地显式可选模式
- `AGENT_SETTINGS_SOCKET`：仅供同机 agent 使用的 Unix Socket，生产建议
  `/run/free-bbs/agent-config.sock`
- `SETTINGS_ENCRYPTION_KEY`：用于 AES-256-GCM 加密模型 API key 的 32 字节 Base64
  或 64 位十六进制密钥
- `TSINGHUA_CONNECTOR_REQUIRED`：把清华连接器就绪状态纳入 `/api/health`；默认 `false`。
  设为 `true` 时只接受 `ready` 或 `direct_cas`，且授权与同步执行器必须同时可用，否则健康
  检查返回 `503`。生产 systemd unit 会强制设为 `true`
- `TSINGHUA_CONNECTOR_MODE`：`disabled`、`direct_cas`、`official` 或仅限本地测试的
  `development_mock`
- `TSINGHUA_CONNECTOR_ADAPTER_ID`：连接器 adapter 标识；`direct_cas` 固定为
  `tsinghua_direct_cas`
- `TSINGHUA_CONNECTOR_CALLBACK_URL`、`TSINGHUA_CONNECTOR_WORKER_SOCKET`：official 模式的
  HTTPS 回调地址和本机 worker socket；direct CAS 模式保持为空
- `TSINGHUA_CONNECTOR_ENCRYPTION_KEY`：独立的 32 字节 Base64 或 64 位十六进制密钥，
  用于 AES-256-GCM 加密用户会话 grant；不能复用其它密钥，生产部署后必须保持稳定
- `TSINGHUA_CONNECTOR_STATE_TTL_SECONDS`：一次性授权 state 有效期，默认 `600`
- `TSINGHUA_CONNECTOR_SYNC_INTERVAL_SECONDS`：连接器同步间隔，默认 `300`
- `LLM_BASE_URL`、`LLM_MODEL`：数据库尚未配置时使用的模型默认值；默认与 Agent
  的静态开发配置一致，分别为 `https://cloud.infini-ai.com/maas/v1` 和 `glm-5.1`
- `COURSE_MATERIALS_ALLOWED_ROOT`：管理员可选择的课程资料目录上界
- `COURSE_MATERIALS_ROOT`：数据库尚未配置时使用的课程资料默认目录
- `BOTMAIL_SMTP`
- `BOTMAIL_SMTP_PORT`
- `BOTMAIL_USER`
- `BOTMAIL_FROM`
- `BOTMAIL_PASS`
- 可选的验证码备用邮箱使用 `VERIFICATION_FALLBACK_SMTP`、`VERIFICATION_FALLBACK_SMTP_PORT`
  （默认 465）、`VERIFICATION_FALLBACK_USER`（同时用作发件地址）和 `VERIFICATION_FALLBACK_PASS`。
  未自定义时，主邮箱负责全部邮件，备用邮箱只参与三类验证码发送。

管理员可在「系统设置 → 发件邮箱」(`/system-settings/mail`) 添加 SMTP 邮箱，设置用途、启用状态和优先级。每种邮件按列表顺序选择已启用且勾选该用途的账号。已分配的用途需保留至少一个启用账号。可先停用新增账号，点击「测试连接」验证 SMTP 认证后再启用，该操作不会发送邮件。

- 后台添加的账号使用邮箱地址登录，支持 163、126、Yeah.net（`smtp.yeah.net`，推荐使用 465 端口）、QQ、腾讯企业邮箱、飞书、Gmail 的预设 SMTP 主机，端口为 465（TLS）或 587（STARTTLS）。请按邮箱服务商要求使用专用授权码。已有服务器账号的地址和凭据仍通过环境变量维护。
- `GET /api/admin/system-settings/mail` 只返回脱敏配置。`PUT` 需要携带当前 `revision` 和按优先级排序的完整 `accounts`，并发修改返回 409。授权码留空时仅沿用同一账号、主机和端口的凭据。`POST /api/admin/system-settings/mail/:id/verify` 仅测试已保存的账号。
- 配置保存在 `system_secret_settings` 的 `smtp_accounts_v1` 记录中，沿用 `SETTINGS_ENCRYPTION_KEY`。保存后对后续发信立即生效，无需重启。连接建立前失败、认证失败或收到明确的 `501 external recipient exceeds quota` 时依次尝试备用邮箱。发送结果不确定时不会立即换邮箱重发，通知队列保留原有重试策略。

主要接口：

- `GET /api/health`：返回数据库、Agent 设置内部接口和清华连接器的安全就绪摘要；当对应的
  `*_REQUIRED=true` 且依赖未就绪时返回 `503`
- [四类身份、名单提交及审核步骤](../docs/registration-whitelist.md)
- `POST /api/auth/whitelist-request` 接收本人在注册页主动提交的实名申请。未核实前不能注册。
- `POST /api/auth/send-email-code` 核对所选身份的有效白名单后发码。
- `GET /api/auth/registration-options` 返回 `registrationChallengeRequired`。注册答题默认暂停。设置 `REGISTRATION_CHALLENGE_ENABLED=true` 并重启后端后恢复。下面的互动题流程只在开关启用时执行。
- `POST /api/auth/registration-challenge`：传入 `{ "email": "student@example.edu" }` 获取
  5 分钟内有效、绑定邮箱的一次性互动题。能带和文氏振荡器各有 50% 的出现概率；每次由
  服务端随机选择，客户端不能指定题型。共同字段为 `challengeId`、`expiresAt`、`type`
  和 `communityAgreementVersion`。
  `type: "band"` 返回 `carrier`（`electron` / `hole`）、`objective`（`maximum` / `minimum`）、
  `band.points` 中的 `{ k, energy }` 采样点、`band.candidates` 中的 4 个 `{ k }` 标记位置，
  以及 `band.kMin` / `band.kMax`。
  `type: "wien"` 返回 `oscillator: { rgOhms, rOhms, cFarads, rfMinOhms, rfMaxOhms, rfInitialOhms, qMin }`。
  两个选频电阻均为 `rOhms`，两个选频电容均为 `cFarads`；`rgOhms` 是固定负反馈接地电阻，
  滑动变阻器调节总反馈电阻 `Rf`，范围与初值由 `rf*Ohms` 字段给出。
  电路图标注 `R1`、`R2`、`Rg`、`R0`、`Rv` 和总反馈电阻 `Rf` 的阻值；
  `R0 = rfMinOhms`，滑动部分 `Rv = Rf − R0`，随拖动更新。
  获取题目和“换一道题”不按邮箱或来源 IP 限制频率；每题仍保存在 MySQL 并在 5 分钟后过期。
- `POST /api/auth/register`：在原有身份、密码和邮箱验证码字段外，必须传入
  `communityAgreementAccepted: true`、`communityAgreementVersion: "2026-09-09"`。答题开启时，
  能带题提交 `captcha: { challengeId, k }`，文氏题提交 `captcha: { challengeId, resistanceOhms }`。
  阻值单位为 Ω；两种答案均必须是数值，服务端根据保存的题型和参数重新计算，忽略客户端的
  `type`、`gain`、`q` 等断言。答错即消耗该题；
  重试时重新获取题目。通过验证后，建号、白名单领取、邮箱验证码消费、可选的题目消费和公约版本／
  同意时间记录在同一事务中提交，其他注册错误会回滚。公约未勾选或版本过时会返回
  `community_agreement_required` / `community_agreement_version_mismatch`；互动验证错误码
  使用 `registration_captcha_` 前缀。旧用户不追溯生成同意记录。
- `POST /api/auth/login-challenge`：保留供旧客户端调用；登录已不再要求提交题目答案。
- `POST /api/auth/login`：提交 `identifier`（用户名或邮箱）、`password` 和当前隐私政策的版本、摘要及勾选信息。
  四个入口通过 `identityType` 指定身份，省略时沿用旧客户端登录方式。首次全文确认仍由单独流程处理。
  同一账号（用户名、邮箱及大小写别名共用）15 分钟内最多尝试 5 次，同一来源 IP
  最多尝试 300 次；超过限制返回 `429 login_rate_limited` 和 `Retry-After`。
  成功登录会清除该账号的尝试计数。配额存于数据库，多个后端进程共用。
  登录不要求已有用户补签注册公约。
- `GET /api/auth/me`
- `GET /api/workbench/summary`：返回当前用户的重要事项、可见通知和本周已确认日程
- `GET|POST /api/workbench/important-items`
- `PATCH|DELETE /api/workbench/important-items/:publicId`
- `GET|POST /api/workbench/schedule-items`
- `PATCH|DELETE /api/workbench/schedule-items/:publicId`
- `GET /api/workbench/schedule-items/conflicts`
- `POST /api/workbench/schedule-items/:publicId/confirm`：只有用户确认后才将草稿转为日程
- `GET /api/workbench/notifications`
- `PATCH /api/workbench/notifications/:publicId/state`
- `POST /api/workbench/notifications`：仅管理员可发布；外部同步后续使用独立受控入口
- `GET /api/workbench/connectors/primary-portals/probe`：只读探测网络学堂与信息门户的
  连通性和统一认证边界；固定白名单，不发送凭据、不跟随登录跳转、不保留响应 Cookie
- `GET /api/workbench/connectors/public-notices/probe`：抓取固定的清华公开通知样例页，
  返回状态码、响应哈希、解析版本和条目摘要，供开发阶段验证解析链路
- `GET /api/workbench/connectors/tsinghua-learn/capabilities`：返回网络学堂连接器核心的
  解析版本、固定接口范围和安全上限；该接口只说明能力状态，不代表已经取得用户私有数据
- `GET /api/workbench/connectors/tsinghua/status`：返回当前用户的连接方式、连接状态和同步证据
- `POST /api/workbench/connectors/tsinghua/direct-login`：仅在管理员显式启用 `direct_cas`
  后可用；请求体只接受账号、密码、明确同意和浏览器在同意后生成的 32 位十六进制
  `fingerprint`。登录名、密码和指纹仅用于本次认证请求，不持久化、不写日志、不在响应中回显
- `POST /api/workbench/connectors/tsinghua/sync-runs`：使用服务端加密会话创建网络学堂同步任务
- `DELETE /api/workbench/connectors/tsinghua/connection`：销毁当前用户的加密会话并停止后续同步
- `/api/workbench/connectors/tsinghua/homework`：按课程查看作业、检测状态并下载附件（只读，不允许提交），见 [工作台课程作业](../docs/workbench-homework.md)。

以上工作台接口均从 Bearer Token 解析用户身份，不接受客户端传入的 `user_id`。

能带题展示同时具有能量极大值和极小值的完整起伏曲线。题目仅比较 4 个标记位置的有效质量：
电子候选位置的二阶导数为正，空穴候选位置的二阶导数为负，按照
`m_e = ℏ² / E''`、`m_h = −ℏ² / E''` 判定候选位置中的最大／最小有效质量。
候选位置具有正且有限的质量、避开拐点，`k` 间距至少为 `0.2`。
电子／空穴可沿能带自由拖动，松手后保留当前位置；登录和注册均接受正确标记附近
`|k − answer_k| ≤ 0.05` 的位置（能带总宽度为 `2`，即标记左右各 `2.5%` 的小范围），
无需精确对齐标记，也不会自动吸附；超出范围或靠近错误标记仍会验证失败。

文氏题使用等值 RC 选频网络和同相放大器，`A = 1 + Rf / Rg`、选频网络在
`f₀ = 1 / (2πRC)` 处的反馈系数为 `1/3`。小信号特征方程为
`(sRC)² + (3 − A)sRC + 1 = 0`；本题以 `3 < A < 5` 的右半平面共轭极点作为
振荡起振条件，并要求起振极点幅值 `|Q| = 1 / |3 − A| > qMin`。
在起振一侧有符号的阻尼参数为负，因此这里的 `|Q|` 是题目明确采用的小信号极点指标，
不是无源文氏选频网络的 `Q = 1/3`，也不代表非线性稳幅后的振荡器品质因数或失真。
选定 `qMin > 0.5` 后，允许的总反馈电阻严格满足
`2Rg < Rf < (2 + 1/qMin)Rg`，且必须位于滑块量程内；起振和 `|Q|` 的等号边界均不通过。
参数每题随机生成，可通过范围至少占滑块全程的 14%，滑块初始位置不满足起振条件。
交互时显示阻值和瞬态波形，不显示实时 `A`、`|Q|`、起振状态文字或通过提示；用户需根据
电路参数、波形和题目给定的阈值自行判断，提交后由服务端校验。只要调节过阻值即可提交，
按钮状态不泄露答案。
波形展示六个自然周期内的小信号瞬态，整条曲线统一归一化幅值，保留衰减、等幅或增长的
包络；横轴为实际时间。它不模拟电源轨限幅或非线性稳幅，不表示实际输出电压。
电路拓扑和起振条件参考 [Analog Devices AN-580](https://www.analog.com/AN-580)；
二阶极点参数参考 [A Filter Primer](https://www.analog.com/en/resources/technical-articles/a-filter-primer.html)。
上述起振一侧的 `|Q|` 定义由特征方程推导，未把传统稳定滤波器的正 `Q` 直接套用到不稳定状态。

数据库迁移为 `database/migrations/030_registration_guard.sql` 和
`database/migrations/031_auth_circuit_challenges.sql`，后端启动时会自动幂等建表。
文氏题参数保存于 `registration_challenge_circuits` 子表，随题目删除而级联清理；旧能带题
无需改写。文氏题的旧答案字段保存量程外的 `answer_k = 2`，回退到仅支持能带的版本时会拒绝该题。

也可以在仓库根目录直接生成一次可复核的连接器证据：

```bash
npm run probe:public-source
```

该命令会访问 `learn.tsinghua.edu.cn`、`info.tsinghua.edu.cn` 的登录边界以及固定的
公开通知样例页。它本身不登录、不发送凭据，也不能作为真实账号同步证据。私有网络学堂
同步可由管理员显式启用 `direct_cas` 兼容模式：账号本人明确同意后，浏览器才生成
与清华当前登录页面兼容的一次性 32 位十六进制 `fingerPrint`。登录名、密码和该指纹只在本次
请求中短暂经过后端并立即提交统一身份认证，不持久化、不写日志。只有通过私有接口验真的
Learn 会话凭据会按用户隔离并使用 AES-256-GCM 加密保存；服务端强制设置最长 8 小时有效期，
若持久 Cookie 更早过期则取更早时间。该模式不是校方为 FREE BBS 注册的 official callback。
验证码或二次认证挑战会安全失败并停止登录，不会尝试绕过；信息门户私有数据同步仍未实现。

生产环境应把 `TSINGHUA_CONNECTOR_ENCRYPTION_KEY` 保存在代码目录之外的受控环境文件或密钥
管理系统中，并跨重启、部署和迁移保持同一个值。更换或丢失该密钥后，数据库内已有会话无法
解密，所有相关用户都需要重新连接。仓库提供的 systemd unit 强制
`TSINGHUA_CONNECTOR_REQUIRED=true`；此时 `/api/health` 的 `tsinghuaConnector` 摘要包含
`required`、`ready`、`state`、`authorizationAvailable`、`syncAvailable` 和 `missing`，但不
包含密钥、Cookie 或用户 grant。`development_mock` 永远不能通过生产 required 门禁。

生产环境的 `PUBLIC_WEB_URL` 强制使用 HTTPS；只有 `NODE_ENV=development/test` 且使用 loopback 主机
时允许 HTTP。直连登录限流目前保存在单个 Node 进程内：每用户 5 次/15 分钟、每 IP 50 次/
15 分钟；生产多实例必须使用共享限流器。连接器当前使用归一化登录名作为 subject，它不是
清华官方 canonical subject 或经核验学号，不应把内部 HMAC 绑定描述为校方身份认证结论。
网络学堂抓取核心位于 `backend/tsinghua-learn-connector.js`。它只接受服务端注入的
`authorizedFetch`，并只允许固定的 HTTPS 主机与课程、公告、作业接口；重定向、响应体、
请求总量、课程数、并发数和请求间隔均受限。未启用时工作台明确显示“尚未配置”；直接模式
不会接收浏览器提供的清华 Cookie、自定义目标 URL 或自报 `user_id`，也不会伪造私有数据。

连接器契约与安全边界可单独回归：

```bash
npm run test:tsinghua-connectors
```

完整状态、证据口径和真实统一认证接入条件见 [清华校内连接器说明](../docs/tsinghua-connectors.md)。

- `GET|PATCH /api/admin/system-settings/model`：管理员查看主模型并替换密钥。主模型的地址与模型名仍由部署环境管理。
- `GET|POST /api/admin/system-settings/model/profiles`：管理员可添加、编辑和移除备用配置，手动切换全站 MAX 的当前配置。修改时带上读取的 `revision`，版本冲突返回 409。每套备用配置必须独立填写密钥，地址变动时需要重新填写。
- `DELETE /api/admin/system-settings/model/api-key`
- `GET|PATCH /api/admin/system-settings/course-materials`

内部 Unix Socket 还提供 `GET /internal/v1/rag-course-snapshot`。该接口只接受
`AGENT_SERVICE_TOKEN`，以一致性事务返回启用课程、知识点三个 Markdown 分区、图谱关系和
`rag_index_state.requested_revision`。课程地图写接口在知识点、正文和图谱关系成功变更后自动
递增 revision，供 Agent 定时索引器合并连续更新；该机制不要求 MySQL `TRIGGER` 或
`SUPER` 权限。

同机 agent 通过 Unix Socket 请求：

```text
GET /internal/v1/agent-config
Authorization: Bearer <AGENT_SERVICE_TOKEN>
```

该接口返回模型 API key、Base URL、模型名、课程资料根目录和配置版本，并强制使用
`Cache-Control: no-store`。它不会注册到公开 API 端口。生产部署使用独立的 backend /
agent 系统用户与 `freebbs-agent-config` 共享组，socket 权限为 `0660`；前端服务用户不在
该组，也不读取后端环境文件。
