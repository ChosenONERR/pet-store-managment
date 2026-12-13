# 宠速星店内找货（本地预览）

用浏览器直接打开 `index.html` 查看小样本，或打开生成的「宠速星全店找货预览.html」查看全店。浏览网页不需要安装依赖、联网或启动服务；微信文件预览不一定运行网页脚本。

- `node --test storefront/catalog.test.cjs`：运行搜索与价格隔离测试。
- `python -B storefront/test_import_catalog.py`：运行本地导入规则测试（需要 `openpyxl`）。
- `python -B storefront/test_product_photos.py`：运行图片匹配与缩略图测试（需要 Pillow）。
- `python -B storefront/test_catalog_gallery.py`：核对同货号不同规格隔离、主图和图集顺序、重复图和本地文件限制（需要 Pillow）。
- `node storefront/preview.mjs`：保留独立的样本版 HTML。
- `python -B storefront/import_catalog.py "带日期的本地美团库存导出.xlsx"`：只读「商品下载」工作表，校验后生成最小化快照。
- 在上一步加参数 `--photo-workbook "对货表.xlsx"`（用实际路径）导入本地对货表的商品图。按内部编号初筛，排除重复候选，并检查名称、规格尺寸和容量；只读内嵌图，不请求外部网址。
- `node storefront/preview.mjs --full`：生成全店版 HTML 及店主用的价格核对表（导出无营销价、单买价待核实各一张）。生成文件在 `outputs/customer_storefront_preview/`，不纳入版本控制。

### 图片试跑

已有美团商家端只读试跑的本地展示图时，先写一份和图片放在同一目录的 JSON 清单：`{"version":1,"products":[{"id":"规格ID","code":"四位货号","spec":"与快照完全相同的规格","images":["主图.jpg","展示图2.jpg"]}]}`。只列已核对的商品展示图，不列详情图或网址。运行 `python -B storefront/catalog_gallery.py <清单路径>`，再运行 `node storefront/preview.mjs --photo-pilot`。

导入按规格 ID、货号和规格核对，不跨规格借图，不启用隐藏批量档；最多试 12 个规格，每规格 8 张。列表只放一张小图，详情提供图集；单图不显示切换，缺图保持原样。图片版可离线打开，使用独立 HTML，不替换原全店预览或价格核对表。基础快照变化后必须重做匹配。这个入口不访问美团、不批量抓图或对外发布。

全店版显示在售规格，已核对为同款的批量档不占列表。导出没有生效折扣时显示原价；导出折扣只标「折扣参考价」，不表示已核实实时活动或单买适用条件。单买价格无可靠来源时不报金额。有效四位货号的首位 1–6 直接显示对应「X号架」；无有效货架号则显示「位置待确认」。找货页不显示后台导出说明；本地预览仍标明预览状态。默认不使用对货表图片，未导入图片时用分类线稿占位；商品类别暂按导出名称归类。

试搜 `猫粮`、`鲜朗`、`零食`、`5023` 和 `鲜朗 2公斤`。支持上一页、下一页和页数显示，每页 30 项；搜索与筛选会回第 1 页，始终覆盖整个快照。剩余图片、自动同步、问卷及对客部署另行验收。

### 多规格和首图审批试跑

1. `python -B storefront/import_catalog.py <库存导出> --variant-groups <归属清单>` 读取本地证据，例如 `{"version":1,"groups":[{"key":"reviewed-dog-treat-1","tierUnit":"条","members":["51185331395","52834971444","52834971445"]}]}`。`tierUnit` 也表示已核对了该商品起购档导出的是每单位售价；未确认时留空，不显示批量金额。再运行 `node storefront/preview.mjs --variant-pilot`。
2. 新批次若有新规格，只有明确的商品归属能把它并入原商品；同名同货号只写本地快照中的 `groupReview` 待核，不能凭货号拼接。下架规格不进入新快照。KW2099 是本轮唯一经核验的成组商品，其他沿用现有显示逻辑。
3. 准备本地图集清单 `{"version":2,"products":[{"id":"规格ID","code":"货号","name":"完整商品名","spec":"完整规格","images":["首图.jpg","展示图2.jpg"],"reason":"审核原因"}]}`，仅列商品展示图，不含详情图。图片与清单须同目录，没有候选图集用 `"images":null`。如果提议借用配件或套装图，必须再填 `source`（来源规格的 `id/code/name/spec`），不按同名或货号猜配图。运行 `python -B storefront/photo_review.py <图集清单>`、`node storefront/build_photo_review.mjs <临时依赖桥接目录>`，后者使用捆绑的 `@oai/artifact-tool` 导出 Excel，只嵌候选首图并展示图集来源和张数。
4. 审图表只填「店主决定」。`python -B storefront/photo_review.py <图集清单> --apply <已填写的Excel>` 核对目标规格、来源规格和整组图片版本，再生成独立快照；`node storefront/preview.mjs --review-pilot` 生成审图结果页。选「挂这张」会把候选图作首图并按清单顺序挂上整组展示图，只影响被审核规格。留空、「不挂」或「换图」保留占位。换图或调整图集后重新出表；不同版本的审批不能自动移用。

独立审图批次：把清单和图片放在 `outputs/customer_storefront_preview/` 下同一个新子目录。给 `photo_review.py` 加 `--isolated-snapshot <预检后的候选快照 JSON>`，并给 `build_photo_review.mjs` 的依赖桥接参数后加该子目录，输入 JSON、Excel 和校验预览均在本批内另存，不覆盖旧表。回填后也须使用本批清单及 `--isolated-snapshot`；只写本批试跑快照，不直接交给默认预览或发布流程。

独立审图回填后，`node storefront/public_release_rehearsal.mjs --review-preview <同一基础快照 JSON> <批次内 storefront_snapshot_review_pilot.json>` 才生成本地 `reviewed_preview.html`，不覆盖已有页面。只接受由隔离回填生成、与无图基础快照指纹和规格身份一致的审批结果；仅加入已批准、转码后的内嵌图，不带审批明细和平台 ID。普通构建仍不带图，批次预览只供本机验收。

批次不重审时，在命令末尾追加此前的审批快照路径。各批必须同一基础批次且已挂图规格不能重叠，否则停止合并。预览只写到第一个审批批次目录；字节相同的图在文件内仅存一次，仍按每个规格的实际审批与原顺序展示。12 MiB 的内嵌图上限不变。

跨快照承接演练：`python -B storefront/rehearse_gallery_sync.py <原无图快照> <新无图快照> <已审独立批次目录> [...]`。仅读本次货品快照和历史审批快照、原审图输入、清单及本地图。已批准的图按目标规格及共用图来源逐一核对；仅价格和库存变化时原样保留，无法验证就停挂。输出仅在新的 `gallery_sync_rehearsal-*` 内，供 `--review-preview` 本机核对，不覆盖当前版本。库存导出没有图集版本，不能单靠库存导出判断美团上的原图是否变化；定时同步、真实全量来源和持续运行时的审批撤销/留痕另行验收。

`python -B -m unittest discover -s storefront -p "test_*.py"` 验证新增规格、单档下架、重码隔离、错图拦截。以上入口都是本地手动试跑，未接入凌晨任务、实时库存或生产数据库。

扩大到 40 个规格时，用 `python -B storefront/prepare_gallery_batch.py <选定规格ID JSON> <已有候选清单> <历史预览报告>` 生成清单。选择文件为 `{"ids":["规格ID"],"deferred":[]}`；以当前快照核对历史预览记录，只继承已在本地且身份一致的候选图片。输出在候选清单同目录，不覆盖已经生成、可能正在补录的批次。

拿到新快照后，用相同入口加 `--refresh-from <新快照 JSON>`，第二个参数传完整的旧批 `gallery_batch_manifest.json`。在同目录另存带日期的清单和报告；货号、商品名称、规格或明确共用图来源变更的，仅本规格转回待复核并清除新清单中的旧图引用。新快照未收录、隐藏或没有有效货架的只列在报告，不送审；不据此判定平台下架。刷新不代表批准，不改 Excel、原快照或顾客页。

下载交付离线检查：`python -B storefront/verify_catalog_delivery.py <可信凭证 JSON> <正式 XLSX> --shop-id <预期门店> --batch-date <业务日期> --window-start <ISO带时区> --window-end <ISO带时区>`。v1 的固定字段见脚本 `FIELDS`；成功来源只接受本次全量新导出。脚本只核对凭证声明与文件字节是否一致，不生成凭证，不验证平台来源、内容完整性或执行发布。原表检查另用 `audit_catalog_exports.py`。真实下载端尚未接入凭证。

### 首页与匿名问卷本机试填

`node storefront/survey_preview.mjs <已验收批次目录中的 reviewed_preview.html> [端口]`（默认 4371）。在本机浏览器打开终端给出的地址。根路径是两入口首页，`/catalog` 只读取并呈现原候选页，`/survey` 是 5 题问卷。按 Ctrl+C 结束并清空本轮答案。

`POST /api/survey` 只接受同源 JSON：一次提交的随机 ID、宠物类型、粮食品牌或不确定、已知服务、常用平台、可选建议。原内容重试算一份，同 ID 改内容拒绝；不询问手机号或微信号、不设跟踪或公开查询。默认 CLI 只在内存保留最多 200 份，`count()` 也只统计内存试填。不要填真实顾客答案，不得把预览当回收工具或通过公网转发。

### 合成答卷持久化与店主只读取数

本机测试程序用 `survey_store.mjs` 的 `openSurveyTrialStore()` 打开独立 SQLite，再调用 `startSurveyPreview(catalogBytes, port, { trialStore })` 注入；没有启用持久化的预览 CLI 参数。需要支持 `node:sqlite` 的 Node。试验库只可放在已存在的 `outputs/customer_storefront_preview/survey_persistence_trial/`，或真实系统 `tmpdir()` 直属、名为 `petstar-survey-trial-` 加 6 位字母或数字的独立目录；只接受普通的 `.sqlite`、`.sqlite3` 或 `.db` 文件名。不接商品、经营或外来数据库，不迁移。持久化验证直接回读试验库，不看 `count()`。

异常退出留下需要回滚的日志时，只有可写打开才会尝试恢复。程序先核对库标识与单库回滚日志，再在独立临时副本上验证回滚后的结构和完整性；原库和日志与取样一致时才由 SQLite 原生恢复。库和日志各不超过 16 MiB，拒绝多库日志及 WAL/SHM 混用。试验必须使用受控本机目录，不与其他不受信任的写入者共享。空文件、外来库和未通过验证的文件不修改。只读报告不会触发恢复。

店主报告手动执行，示例中的路径仅为占位符，请替换成已存在且符合前述约束的试验库：

```powershell
node storefront/survey_owner_report.mjs --db "<既有本机试验库路径>" --from 2026-12-10 --to 2026-12-11
```

起止日期按北京时间且包含首尾。默认输出答卷数、常买平台和服务知晓人数；加 `--csv` 只向标准输出写 UTF-8 明细，不创建文件；仅在 CSV 模式下可加 `--include-suggestions`，默认不含建议。导出不含去重 ID。取数权限由实际运行账户的操作系统权限控制；Git 忽略不等于 ACL。CSV 标准输出只进店主私有文件，不进入共享终端日志或公开目录。

专项查验入口：`node --test storefront/survey_store.test.mjs storefront/survey_preview.test.mjs storefront/survey_owner_report.test.mjs`。覆盖并发重复、丢回执后重开、强制结束进程留下回滚日志的恢复、SQLite 临时锁、只读报告和 CSV 公式防护。仅验本机合成库，不代表断电、生产权限或部署已通过。试验不收真实答案，不开启答卷自动清理。

HTTP 文件隔离另用 `node --test storefront/survey_http_boundary.test.mjs`。测试自建合成库、回滚日志、备份及 CSV，并验证预览仅在随机回环端口提供顾客路由，不返回这些文件或答卷明细。它不会读取实际候选商品、真实答案或店主导出，也不覆盖 Nginx 或公网配置。

### 第 5 阶段：本地独立发布包

先用 `storefront/build_release_trial.mjs` 读取本地基础快照，可选传入与该基础快照匹配的已审图集快照。构建复用现有对客投影，不复用旧 HTML，只在 `outputs/customer_storefront_preview/` 下新建一个 Git 忽略的 `release_trial-*`，不覆盖上一包、原快照或已审页面。固定包清单如下：

- 顾客页面：`home.html`、`catalog.html`、`survey.html`。
- 问卷资源：`survey.css`、`tokens.css`、`survey.js`。
- 本机启动和摘要校验：`run_release_trial.mjs`、`survey_preview.mjs`、`release.json`。这三项不通过 HTTP 提供。

启动入口为新包内的 `run_release_trial.mjs`，依赖 Node 标准库。监听前检查固定文件清单，以及文件与可信本地清单中的摘要是否一致；不一致即停止，不换版。摘要不是签名，只运行可信本地生成的包，启动时不要修改包。原始快照、审批表、数据库和附属文件、备份及店主导出均不复制。服务只读取包内文件，固定对客路由为 `/`、`/catalog`、`/survey`、问卷静态资源及 `POST /api/survey`。只用合成答卷，答案仅存进程内存，退出清空，无读取或导出接口。

实际监听仅为 `127.0.0.1` 上的 HTTP，不启用 TLS。使用约定的 HTTPS `.test` 来源（如 `https://storefront.test`）模拟代理送达的请求：`Host` 对应顾客站点主机；问卷提交另带原始浏览器 `Origin`，须与完整 HTTPS 来源一致。代理不得补造或重写 `Origin`；`Forwarded`、`X-Forwarded-*` 一律不作为信任依据，不能让错误请求通过。

这是本机代理契约演练，不是生产件。输入、审批或包校验失败就停并保留上一版，不操作服务器或 Nginx，不用真实域名、不开放公网。真实代理配置、部署、正式问卷存储/真实回收及定时启用须另行确认。

```text
node storefront/build_release_trial.mjs BASE.json [REVIEWED.json ...]
node storefront/run_release_trial.mjs RELEASE_DIRECTORY [PORT]
node --test storefront/release_trial.test.mjs
```

从包目录本身也可运行 `node run_release_trial.mjs`，省略端口时自动申请回环端口。普通浏览器直接访问启动输出的回环地址时，Host 并不是约定的 `.test` 来源，会被拒绝；请通过专项测试或隔离转发夹具验收。

已有 Nginx 的 Linux 上，可在非 root、私有临时目录中运行 `PETSTAR_TRIAL_NGINX=/usr/sbin/nginx node --test storefront/release_nginx_trial.test.mjs`。测试自建合成发布包，启动使用独立临时配置的 Nginx 子进程，两端均只绑定随机回环端口；它只停止自己启动的进程，不操作现有站点。不设置环境标记默认跳过。此测试没有启用实际 TLS。

### 第 5 阶段：单 IP 白名单直连内部试验

这是独立于本机预览和回环转发演练的内部试验，不是部署说明。店主已允许 TCP `18481` 的临时云防火墙入站规则，只放行现有测试网络的单个公网 IPv4 出口（`/32`），由测试端直连目标机，不经电脑转发。不向任意公网来源开放，不改现有 Nginx 或 `80/443`，不办备案、不新增域名。

专用入口 `storefront/run_direct_trial.mjs` 先校验发布包再启用 `directTrial`，严格核对明确的本机绑定、浏览器 `Origin` 和套接字的实际 peer，不信任 `Forwarded` 或 `X-Forwarded-*`。只从专用私有试验目录读取对客投影和必要运行文件；HTTP 禁填真实信息，答卷只用合成内容、仅存进程内存，退出清空。进程最多运行 30 分钟。本地专项：`node --test storefront/survey_direct_trial.test.mjs storefront/survey_uuid.test.mjs`。

必须先从白名单测试网络实测 HTTP 连通，才发内部试验二维码。12 月 12 日已用临时单源规则通过首页、找货和合成问卷实测；真机微信扫码仍待验。Linux 运行时规则设有自动撤销，需另外检查并撤除云规则。文档不记录实际测试出口 IP，二维码不提交到 Git；此处不是生产上线说明。详见[开发计划](../design/customer_storefront_plan.md#第-5-阶段第五步单-ip-白名单直连内部试验)。

### 12 月 12 日界面反馈后的独立 v2

当前本机版是商城试逛。首页搜索和分类可直接进入列表；无关键词时按分类连续加载，搜索时只加载相关结果。点击商品看详情，单规格可直接点「+」，多规格在详情选定后加入。点底部查看购物车，可增减、移除和清空；不下单、不收款、不改库存。合计采用同批单件到手价，不叠加优惠。缺货、超量、待核或已下架的行提示原因且不计入。

购物车只在同一个浏览器配置、同协议/地址/端口下保留，内容只有稳定的规格键和数量。共享设备请用后清空；无痕、浏览器清理或预览端口变化都可能看不到原购物车。浏览器禁止存储时只保留到离开当前页。需求表和求购弹层是本地合成试填，关闭服务即清除，不填写真实资料。

Windows 双击 `v2/open_preview.cmd` 打开默认浏览器，预览期间保留启动窗口。新版优先 11694，端口忙时另选本机端口，不替换旧窗口；手动命令默认 18482。不同端口不共用购物车。双击读取 12 月 12 日店内分类批次与两批已审图集的核对结果，缺文件或绑定不符时停止，不自动退回旧表。基础数据与截图不进 Git。门店分类随列表加载，点二级只看该细类，点同栏「全部」恢复连续浏览。

日更候选验收：在项目根目录用 `node storefront/v2/run.mjs --check-sync --replay` 回放 12 月 11、12 日两份已核对原表。将 `--check-sync` 换成 `--preview-sync` 可独立在本机随机端口查看。需要带 openpyxl 和 Pillow 的 Python，可用 PETSTAR_STOREFRONT_PYTHON 指定。请勿直接记录 Python 子进程输出，它含内部规格和库存。

下载端交付验收：用 `--delivery <可信凭证> <正式XLSX> <YYYY-MM-DD> <开始> <结束>` 替代 `--replay`。时间窗为带时区 ISO 时间；从 12 月 12 日基准起，按日期递增重复传入后续各批次。只接受由可信下载端交付的本店全量成功记录，校验文件与回执的一致性不能证明回执来源。此入口无持久状态，不自动查目录或取最新文件。图片仅按初始已验收的规格和共用来源承接，不代表已连通美团图集采集。

```text
node storefront/v2/run.mjs BASE_JSON REVIEWED_JSON SAME_BATCH_XLSX PYTHON_EXECUTABLE [PORT]
node --test storefront/v2/*.test.mjs
node storefront/v2/price_report.mjs BASE_JSON REVIEWED_JSON SAME_BATCH_XLSX PYTHON_EXECUTABLE BUNDLED_NODE_MODULES
node storefront/v2/check_browser.mjs LOOPBACK_URL BUNDLED_NODE_MODULES CHROMIUM_EXECUTABLE SCREENSHOT_DIRECTORY
```

只用于 `127.0.0.1`，默认端口 `18482`。需要 Node 和可运行 openpyxl 的本地 Python；测试环境的默认 `python` 不可用时，设置试验进程的 `PETSTAR_STOREFRONT_PYTHON` 指向对应可执行文件。创建店主 Excel 另需工作区捆绑的 `@oai/artifact-tool`；浏览器验收复用本机 Chromium 与捆绑 Playwright。输入是同一已核对批次的原表、基础候选和审批快照，此原型只接受已登记文件指纹。查询与图片分开，每页最多 5 项；详情中经核对的数量不等于实时库存，也不进入旧发布包。价格异常报告只写到隔离的 `v2_owner_price-*` 目录，不覆盖既有表，无待核项不生成。此版不替换试验服务器，不发二维码，不接定时任务和线上答卷。
