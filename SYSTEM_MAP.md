# 宠速星系统地图与脚本登记表

## 2027-01-02 营业订单补查发布记录（仅 checkoutStoreOrder，发布时停服）

店主授权更新现有订单函数。沿用 storefront/v2/checkout_p5_store_db.mjs 的 storeCloud 和本机 CloudBase CLI，仅按在用 open01/order 版本制作差异包。outputs/checkout_store_retail01/recheck01/ 下 order/ 保存私有候选，attempt 独占记录一次代码更新申请，order.json 仅在新版本生效后保存版本回执。全部仅本机保留供回查，禁止入库、清理、覆盖或盲目重发。仅允许更新订单补查入口及其筛选依赖，保留旧版、定时器、权限、交易服务、回调与数据库配置。不调用真实交易，不启用超限计费，不购买资源。

已完成一次 UpdateFunctionCode 并回读新版本与 recheck01/order.json 一致。包内仅 checkout_p5_cart_order.mjs、checkout_p5_retail_entry.mjs 和 checkout_p5_retail.mjs 的营业策略段有变动，其余 21 个文件逐一比对不变。新订单包与原 bill01 支付包搭配完成 5 项离线补查验证。更新前后已核对私有支付版本、回调、权限、每分钟触发器和关闭的超限按量开关。代码状态 Active，可用状态仍为 InsufficientBalance，未恢复业务。恢复额度后先核对可用性与商品同步时效，再用正常定时记录验证空闲消耗和有单补查，不得重跑旧版发布流程。后续任何依赖 open01 订单版本的专项工具需先核对新回执。

## 2027-01-02 营业订单空闲补查优化（本地验证记录）

保留 checkoutStoreOrder 的 RetailRecheck01 每分钟触发方式。storefront/v2/checkout_p5_retail_entry.mjs 在核对定时来源、环境和营业策略后，复用 checkout_p5_retail.mjs 的 retailPolicy 和 checkout_p5_cart_order.mjs 的 dueOrders。按本应用、商户、已尝试且已到期的条件，在 checkout_p5_cart_store01 分查 pending 支付和 paid 退款候选，每类最多读一个文档 ID。两类明确为空才跳过商品清单下载、交接写入和私有支付调用，空结果不缓存。命中、查询失败或返回异常时走原流程，由私有端重新查单和认领，保留原验签、入账、查退、返券规则。预查不写订单，不发起支付或退款。

checkout_p5_cart_order.test.mjs 用合成数据模拟全天 1,440 轮空闲补查，保留 2,880 次轻量查询，商品清单下载由 2,880 次降至 0，私有补查调用由 1,440 次降至 0。有待办的轮次增加两次预查。已离线验证到期边界、重复通知、退款回执丢失、异常回退和权限隔离。checkout_p5*.test.mjs 和 checkout_retail*.test.mjs 共 240 项通过。

开发验证阶段未触网，未改线上数据、配置、触发器或部署包。后续授权发布记录见上。线上用量、耗时与资源点节省仍待验证。

## 2026-12-26 微信交易日对账

已按店主授权完成 bill01 更新与 12/23—25 真实验收，两个私有版本均通过营业状态复查。本机 daily_bill.json 自 12/25 账单起启用。旧两日验收入口对第二日的笔数假设不再成立，禁止据此判断当前差异。专项发布工具有独占回执，不可重跑；后续升级需重新核对已启用版本。

获准的专项发布工具 storefront/v2/checkout_retail_bill_rollout.mjs，依赖已有 CloudBase CLI、storeCloud 和本机已核验部署目录，仅按 check → pay → timer → verify → enable 执行。校验私有权限、路由、活动版本；仅更新原包的对账模块、分派分支与私有管理入口。保留原包、版本和已发布候选，禁止盲目重跑、变更配置权限或启用发货。验收只读核对真实交易和原路退款汇总；启用开关单独写入，不改上一版回执。

经营系统 Hourly 调用 storefront/v2/checkout_retail_daily.mjs，需独立批准的 daily_bill.json、storeCloud 私有权限和两个服务版本匹配。checkout_p5_retail_admin.cjs → checkout_p5_retail.mjs → checkout_p5_retail_bill.mjs → checkout_p5_cart_bill.mjs；只读本店订单与微信 ALL 交易账单，核验支付、受理退款日期与金额，跨日证据不足时只查原单。保留旧验收。只输出汇总和异常类别，不存账单原文、身份或签名链接，不写云端，不发起支付、退款或自动改账。测试使用合成数据与本机临时签名，禁止以部署脚本作测试。

本机回归：storefront/v2/checkout_retail_daily.test.mjs 合成订单、微信签名回包及账单，覆盖异常和跨日归属。经营系统 11—23 点触发，最近 60 天内优先新日期并轮换补缺，坏回执不覆盖、超期提示人工核实。agent/state/wechat_bill_yyyy-MM-dd.json 只存日期、成功标记、订单数及支付退款分额，不自动清理。未批准不建开关文件。

## 店主按需补签

经营助手的专用私聊指令调用 storefront/v2/checkout_reprint.mjs，复用 checkout_p5_retail_snapshot.mjs 的本机核验和 dailyReceipt、checkout_release_labels.py 的版式及逐图校验；依赖现有 Node 和本机 Python PDF 环境。只读本机已发布批次、有效绑定及正式 JPG 回执，一次最多 32 张跨货架拼一页。生成的文件仅在本机按日期和请求独占留存，不入库，不自动清理。不得获取微信凭证、重签、上传、修改线上或输出原码。离线回归 checkout_reprint.test.mjs。

## 小程序 1.1.0 源码恢复与复核

独立分支检出时由 `storefront/.gitattributes` 保留模板与组装源码的原始换行，避免不同 Git 环境改变手机包字节。手工复核入口见 `design/store_release.md`，通过 `storefront/v2/checkout_p5_store.mjs` 的 `storePhone` 读取本机验收基准和名片，组装内存文件集。禁止提交私人材料、跳过校验或借复核执行部署、交易及发布。

## 2026-12-25 五号架 KW5131、KW5132、KW5133 补签（专项，禁止盲重跑）

- 店主要求同步最新商品并只追加三条正式绑定。导出仍由本人飞书私聊「同步商城」或原定时流程触发，不重放旧指令。storefront/v2/checkout_kw5131.mjs 手动检查、准备、启用、验证；依赖原 CloudBase CLI、open01/order、已核准的历史商品批次与当日同步回执。仅允许 checkoutStoreOrder 原包 policy.json 追加码表及同一货架快照扩充 allowed，保留原始 765 映射、回执和历史。订单、支付、退款、库存、数据库、前端、定时配置不改。未知云端状态先查证，不能盲目重复部署。
- checkout_p5_retail_snapshot.mjs 以单独追加记录和历次快照保护货号与规格，原跟进进程加载新版后沿用同一规则；数据归档 outputs/checkout_store_retail01/kw5131/。checkout_release_labels.mjs / .py 仅在专项模式下另出三张，checkout_kw5131.cmd 供本人手动输入，不保存授权信息。D:/pet_store/website/outputs/checkout_scan_labels01/kw5131_5133/ 下 codes/ 为本批私有码图与回执，根目录为遮码校样与补打 PDF，独占保留，不提交、不自动清理。

## 2026-12-25 全架正式微信商品码打印

- 404 修复：本机手动运行的 checkout_release_labels.mjs 使用无尾斜杠的微信域名与单斜杠接口路径，获取凭证及生成正式码共用。只写本批打印件、商品码与校验回执，不改线上绑定，禁止输出凭证或响应正文。

- 生成中断复查：checkout_release_labels.mjs 遇 HTTP 非成功响应仅给出阶段、数字状态及微信数字错误码；短暂网络故障采用有限退避，明确凭证错误不自动重试。原 --issue 同批核验收据后续做，须由店主本机输入，不记录请求、凭证或响应正文。

- storefront/v2/checkout_release_labels.cmd 手动启动 checkout_release_labels.mjs，经 checkout_p5_retail_snapshot.mjs 核验本机当日商品回执及原 765 绑定、对照 open01。--check 只做排版预检；--issue 由店主隐藏输入凭据，调用微信稳定凭证、正式版小程序码接口，一货一码，不改库存、绑定或发布状态；仅同一映射且图片摘要吻合时续做。--print 离线复排已有全套图片。checkout_release_labels.py 使用 ReportLab、Pillow、pypdf、pypdfium2 与原猫狗六色模板核验版面、货号、价格及码图；旧方码解码库仅旧版需要。outputs/checkout_scan_labels01/release_01/ 本地保留，不入库、不覆盖、不自动清理。勿盲重跑或用体验码上架，发布后普通微信试扫再批印。

## 2026-12-25 首页复验修正（优先于下方首两件方案）

- 本地运行 node storefront/v2/checkout_p5_store.mjs，经 checkout_p5_store_feedback.mjs、checkout_p5_store_display.mjs 生成本机独占候选。首页重用原 list 五件分页与内存缓存，首次无数据时给出统一脚印加载提示，切回不重置缩略图遮罩。取消首行专用存储读写及 shelf_reader.mjs 两件分支，旧缓存不清理，无需部署后台。checkout_p5_store_loading.test.mjs 与 shelf_customer_images.test.mjs 离线检查同图刷新和分页。不得替换线上版本、上传、提审或改订单。

## 2026-12-25 首页首行与商品分享候选（覆盖下方暂缓分享约定）

- 本地 node storefront/v2/checkout_p5_store.mjs 组装手机包。checkout_p5_store_feedback.mjs、checkout_p5_store_display.mjs 仅处理首行、商品图片与微信好友转发；首页按货架隔离，仅缓存两项展示文字和有界缩略图，不保存图片链接、库存、价格或用户资料。shelf_reader.mjs 支持按需精简热门首屏；旧服务兼容，尚未部署。展示不能替代核价和库存检查。store_loading、store_feedback、shelf_customer_images 测试离线运行。
- storefront/v2/checkout_trial_codes.mjs 手动 --check 只读核验本地已绑定价签、最近快照和库存；生成时需同版体验版已设置、本人运行 checkout_trial_codes.cmd（--trial）本机隐藏输入 AppSecret，限微信接口生成五张体验版样码至 outputs/checkout_scan_labels01/trial_<随机串>/，不写业务数据，不输出密钥、绑定码，不触发上传、发布或正式印刷。checkout_trial_codes.test.mjs 仅离线替身。

## 2026-12-25 真机复验第二轮（本机候选）

- 入口：storefront/v2/checkout_p5_store.mjs → checkout_p5_store_feedback.mjs。只改生成的首屏、主图加载及扫码反馈。微信小程序码 pages/cart 携带原绑定 scene，走 checkoutStoreOrder 只读 lookup 与 shelfCustomerStore 实时报价，用户主动扫码才可变更本地购物车；先展示商品，再核券重算。沿用原结算检查，禁止自动支付、发券、改库存、暴露码表、改分享或替换线上包。原文本价签仍只适用小程序内扫码。离线回归：checkout_p5_store_feedback.test.mjs、checkout_p5_store_loading.test.mjs；真机直扫需另行生成对应测试小程序码。
- 后续待办（本轮不开发）：① 同城骑手配送，先确认麦芽田、青云聚信是否支持自有订单及可配送范围、计重报价、取消退单和店主确认派单；② 快递配送，确认承运商、运费模板及物流查询。两项上线前均需确认收件信息隐私授权、微信发货管理权限及实付配送费入账。商品分享主图只评估，待店主确认。

## 2026-12-25 营业启用（取代下文候选阶段的默认关闭说明）

- 本机 Petstar-Retail-Notify 在店主登录时由 agent/run_retail_notify.vbs 隐藏运行下述 --watch，非提升权限、单实例、无执行时限；需电脑联网且用户已登录。停止/禁用任务时保留检查点，不重置历史。核对 outputs/checkout_retail_notify.json 的 watermark 是否持续推进及暂停回执。简账入口在 D:/pet_store/website 的同名系统地图。
- storefront/v2/checkout_retail_images.mjs：check 只读核对正式货架快照回执、原包及在线版本，activate 仅一次替换 shelfCustomerStore 包内 catalogue.cjs。outputs/checkout_store_retail01/images01 留存本次受保护构建及版本回执，禁止外传、清理或盲目重跑。不得切换权限、修改订单/支付或提交微信审核。

- 星伴 Phase 2 零售店主通知（仅本机候选，默认关闭，未启动、未部署）：星伴工作树根目录 `node storefront/v2/checkout_retail_notify.mjs --dry-run` 仅预览合成消息；另获授权后同一 Windows 店主会话用 `node storefront/v2/checkout_retail_notify.mjs --watch` 前台真实运行，Ctrl+C 停止。不注册任务。仅从 `checkout_retail_feed.mjs` 的 readRetailOrders 读取已核验零售交易；付款、全额退款分别去重，退款中不发退款消息。沿用心愿队列的 D:/pet_store/website/agent/notify_storefront_owner.mjs 和该处 state/lark_user_identity.json，本机校验用户与应用绑定后通过飞书 CLI 机器人私聊店主（北京时间、尾号、实付/退款、券优惠、自提状态及商品数量规格，超长文本缩略）。不上传凭据、不打印原始异常、不写订单、财务表或云端回执。
  - Windows 命名管道单实例。首次启动记录起点，不补发此前事件；每轮完成后等 3 秒，读取、校验或发送失败时不推进水位，退避 6–60 秒。休眠或重启从最近水位重叠回读 2 分钟，不早于起点。本机忽略区 `outputs/checkout_retail_notify.json` 仅存版本、时间水位及事件摘要回执（0 已确认，正数为首次可能发送时刻，-1 待人工核对）；同目录独占临时文件刷盘后原子替换，不自动清理。勿重置或盲目重放。发送结果不明仅在首次尝试后 55 分钟内复用同一幂等键；超时暂停该条并提示核对私聊。检查点异常或飞书要求人工确认时停止。离线测试 `node --test storefront/v2/checkout_retail_notify.test.mjs` 使用合成订单、内存检查点和模拟 CLI；不代替真实投递验收。

- 星伴 Phase 2 零售订单源（仅本机源码，默认未接入）：`storefront/v2/checkout_retail_feed.mjs` 的 `readRetailOrders({since})` 按付款或退款确认毫秒时间（含边界）筛选，省略时全量；日后明确启用才可在星伴工作树根目录以 `node storefront/v2/checkout_retail_feed.mjs --ledger` 向私有管道输出单份 JSON。依赖 open01/order 营业策略、storeCloud 的 QUERY 分页、cart_order 作用域和 planDashboard；仅查正式集合订单、两轮试单占位和所需交易/退款凭证，按占位或专用券排除试单，保留原规格及分值，证据异常整批停止。同进程复用只读句柄（换配置须重启），不缓存订单；增量空窗一次带时间条件的 tcb 查询，不保证云端时间索引命中。每页最多 50 条，非事务快照，调用方须重叠回读并去重。不记录身份或原始应答、不落盘、不写账、不通知、不调度、不部署。仅用 `node --test storefront/v2/checkout_retail_feed.test.mjs` 离线替身验证。

- 星伴云图片加载一期（仅本机，未部署）：storefront/v2/shelf_customer.cjs 的 catalogue 在原准入和图片路径核验后，为列表、详情和带图报价合并并发取链。依赖 shelf_reader.mjs 与云 SDK getTempFileURL；同实例同版本同根目录按实际文件 ID 最多缓存 512 条。签名有效期 900 秒，自取链请求开始仅复用 120 秒，预留手机端 660 秒（列表页 30 秒与预览/详情 60 秒并行，购物车可再缓存 600 秒）和 120 秒余量。返回前复查，等待期间超出复用窗口最多补签一次，仍超时则报错，后续可重试。仅内存，不缓存顾客或报价、不落盘、不打印链接、不写业务数据。node --test storefront/v2/shelf_customer_images.test.mjs 离线验证跨端有效期、并发补签及零售快照重读，不触发部署。

- 2026-12-24 Phase 1 手机端加载优化（仅本机候选）：`storefront/v2/checkout_p5_store.mjs` 的 storePhone 在发布检查前调用 `checkout_p5_store_feedback.mjs` 的 applyFeedback，仅修改内存手机包。首页后续翻页并读两页、分类/搜索在切页时起读，沿用原分页、版本、筛选与去重；列表、详情和购物车减少重复图片等视图传输，交错连扫利用本轮已加记录并行查询，仍逐次核绑定、核价，换绑重新报价。禁止复用结算报价、订单或放宽准入；不改云端、财务、已验收包或线上数据。手动 `node --test storefront/v2/checkout_p5_store_loading.test.mjs` 用合成数据及 80ms/波的离线替身，若存在则只读 `outputs/checkout_store_F4XCox/phone/mini` 对照页面、app 和扫码逻辑，不写包、不联网，不代表真机时延。

- 2026-12-24 店主确认已上线，价签改用探头猫狗和六架分色。仅本机 node storefront/v2/checkout_scan_labels.mjs print-color <Python>：复用原快照、绑定校验和扫码回放，再核对 open01 正式订单包版本和各商品映射；checkout_scan_labels.py 调用 checkout_scan_color.py 绘制矢量版，依赖原 ReportLab、微软雅黑、Pillow、pypdfium2 和 zxing-cpp。在 outputs/checkout_scan_labels01/ 独占生成 shelves-color-01.pdf（765 张、A4 27 页、45×30 mm、22 mm 码区）和 shelves-color-01-check.png（脱码预览，不可打印上架）。不修改线上、库存或绑定，不显示原码，不覆盖旧件，不盲目重跑；本批已逐码、逐货号、逐价验证。

- 2026-12-24 16:02 正常营业后台已生效，open01 四个云端版本与回执一致，交易锁关闭，765 个码同批匹配，分钟补查交接已消费；未代付、未代退、未操作历史订单。原验收工程 69 文件比对、发布静态检查和 260 项自动测试通过。12/23 两笔微信支付及原退已核平，12/24 日账单未到出账时间。公众平台线上 1.0.2 未变，商城 1.0.0（12/24 13:09:53）停在提审前检查，未提交、未发布。认证/备案已完成，隐私指引已更新；待店主在介绍中明确微信支付，并核对仅有的生活服务-宠物（非医院类）与自营宠物用品销售类目的适用性。

- 2026-12-24 店主授权覆盖下方双人限制和开业禁令：启用正常顾客权限、保留店主确认自提，微信发货管理不启用；只授权提交原商城版微信审核，不自动发布，不代付、代退或改历史。storefront/v2/checkout_p5_retail_open.mjs 依赖现有 CloudBase、stage01/pay03、原心愿包、offline-access 与有效货架快照。check 只读预检，activate 仅本次人工授权更新商品/心愿/订单/私有支付四个函数代码，verify 只读回查，outputs/checkout_store_retail01/open01/ 独占留存各包与版本回执；中断如回执不匹配须先核实云端，禁止盲目重跑。不变更前端、密钥、数据库结构、ACL、原任务或支付通知路由。checkout_p5_retail_deploy.mjs bill stage01 无附加参数时优先核对 open01 支付回执，仍只读日账单。

- 2026-12-24 进入最后提审准备。微信开发者工具已上传原验收包 outputs/checkout_store_F4XCox/phone（1.0.0，1918013 字节），未提审、未发布；仍双人访问和交易锁定。已关本次诊断工程；商品、心愿、商户、旧单未修改。12/24 日账单待 12/25 10:00 后复核。官方发货管理账号状态不明，不能以 48001 或云 SDK -501001 判断豁免。未确认前不可切换真实上报或开放营业。
- storefront/v2/checkout_p5_shipping_check.mjs 与 checkout_p5_shipping.cjs：依赖已登录的微信开发者工具、CloudBase CLI、wx-server-sdk，安装了单独的 checkoutStoreShipping，仅声明并查询本账号 isTradeManaged，管理端或原店主验证后可查，保留 outputs/checkout_store_retail01/shipping01–03 三版独占包，不可盲目重复安装。管理端缺少微信云调用凭证；checkout_p5_shipping_client.mjs 是独立诊断工程的本机模拟器检查，依赖临时 miniprogram-automator 0.13.0，未取到 SDKVersion，未获业务结果，不替代真机。checkout_p5_shipping_local.cmd / .mjs 为店主本机手动 HTTPS 复查入口，仅交互输入、不回显、不落盘，稳定凭证不强刷，仅查发货开通和交易结算管理确认，输出布尔值及错误码。--check 仅检查本机配置。
- checkout_p5_pickup_report.mjs 接入 checkout_p5_retail.mjs、checkout_p5_retail_deploy.mjs 的私有商户包（仅本机，未部署），只在获准营业、reportPickup 且服务端已提供 STORE_MINI_APP_SECRET 时启用；凭据只在内存中，禁止写代码/聊天/日志。仅首次店主实际交货且微信支付原单复核一致后上报用户自提；结果不明转人工，不补历史、不自动重放、不改前端。需另行确认安全配置及启用后再联验，禁止拿退款单试发。checkout_p5_shipping.test.mjs 模拟验证接口边界和异常。

- 2026-12-24 受限整合回执：shelfCustomerStore、checkoutStoreOrder 及私有商户端版本一致，原 765 码云端装载、本机逐码匹配，顾客与审核同权文件仅在 stage01/offline-access，交易仍锁定。checkoutStoreOrder 的 RetailRecheck01 已注册每分钟触发，未开业仅返回锁定；原补查函数旧任务保留。后台自动化测试含 checkout_p5_store.test.mjs、shelf_customer.test.mjs。12/23 日账单两笔各 1 分支付和两笔各 1 分退款已核平；12/24 一笔待出账，12/25 10:00 后仅运行 node storefront/v2/checkout_p5_retail_deploy.mjs bill stage01（不追加参数），不会写入、开业或触发新交易。勿以库内退款状态代替日账单。

- 2026-12-24 店主已确认扫码复验通过，覆盖下方“待复验”。正式后台整合仅限原双微信、资金锁定。storefront/v2/checkout_p5_retail_deploy.mjs 依赖 store_db、cart_bundle、现有 CloudBase 管理会话与原服务回执，分 check/private/bill/store/verify/schedule 处理 stage01，写入 outputs/checkout_store_retail01/ 下独占版本包、回执和核准批次，不可盲目重跑或对外开放。仅更新指定服务代码及新补查触发器；不更改前端、秘钥、数据库结构、ACL、旧定时器或历史记录，不提审。checkout_p5_store_host.cjs、store_entry.cjs、store_access.mjs 与 checkout_p5_retail{,_entry,_catalog}.mjs/.cjs 将商城、订单及私有核价切到相同快照，checkout_p5_cart_order.mjs 按商品原有核价，排除两批专用券，不删历史券。未开放时不允许交易、补查关单、自提或退款；未启用微信自提上报。checkout_p5_retail_access.mjs 仅本机离线准备普通顾客/审核同权配置并校验价签，不带店主权限，不部署。
- checkout_p5_retail_snapshot.mjs 从核准货架历史和原价签绑定表筛选同货号同规格同货架，上传私有 current.json 并回读，变更失配码停用。shelf_customer_sync.mjs 的 followRetail 仅在 enabled 存在且原每日同步成功后跟进；依赖现有 Petstar-CloudBase-Wishes 驻留任务，异常沿用原监测，不另开美团导出。checkout_p5_retail_admin.cjs 仅客户端禁用的旧定时服务承接管理端只读请求；checkout_p5_retail_bill.mjs 在私有商户函数仅查询 12/23、12/24 的微信 ALL 日账单，验签、校验下载、按正式与商城联调集合订单比对，checkout_p5_cart_bill.mjs 精确汇总五位手续费，金额仍按分；不记录原始账单。checkout_p5_cart_order.test.mjs 回归营业核价、旧券隔离、账单精度。

- 2026-12-24 扫码首轮真机未通过，待复验，不提审。node storefront/v2/checkout_p5_store.mjs 调用 checkout_p5_store_feedback.mjs 在候选手机包组装时接通 source.cover，详情原图失败时回退同规格缩略图。车内扫码经原双微信 lookup 确认 SKU，再并行读图与不带图的全车 quote，连扫同码可并行查绑定及报价；仅本次完整同版本报价直交购物车，取消扫码回前台仍补查。图片仅在内存，不写持久化购物清单，不缓存核价、不预置码表。仅生成 outputs/checkout_store_F4XCox/phone 并由微信开发者工具预览，未部署、未改权限、未操作订单/资金/库存。与 FcCoe1 相比只变更扫码、图片、购物车相关 6 个 JS；本机执行 checkout_p5_store_guard.mjs、checkout_p5_release_check.mjs 及 node --test "storefront/v2/checkout*.test.mjs"（含 checkout_p5_store_feedback.test.mjs 异步回包与相机返回回归）。12 张旧码按原货架离线联测，图片临时链接使用本机替身，真机加载和时延待核。
- 价签打印版更新：同下方 checkout_scan_labels.mjs print <Python> 与 checkout_scan_labels.py，沿用原批绑定及 A4 上 45×30 mm 尺寸，仅本机新增 outputs/checkout_scan_labels01/sample-bw.pdf（12 张实测）和 shelves-bw.pdf（765 张待接入），白底黑字、无黄色填充，逐页校验无彩色、逐码解码比对。保留彩版与 review.pdf，不重发码、不覆盖、不自动清理；全架未绑定前不批印或贴架。

- 2026-12-24 店主已确认自提复验通过；扫码加购真机验收前不提审。storefront/v2/checkout_p5_store_feedback.mjs 仅调整候选页 pages/guide.wxml 的说明为“当前只能到店自提，配送服务正在开发中。”，由 checkout_p5_store_feedback.test.mjs 检查。outputs/checkout_store_FcCoe1/phone 与 D45UER 手机包仅该文案不同；开发者工具预览沿用原双账号限制，不重开支付、交货、退款。
- 货架价签入口：node storefront/v2/checkout_scan_labels.mjs check 只读 checkedHistory、verifiedShelf、旧候选 12 个绑定和试点规格说明，按 sameSpec 等规则隔离歧义项，在本地用 storeShelfEntry 与 scanner 回放。2026-12-24 快照 852 项，765 项出签，未填货号 33、重号 12、库存不足 40、规格有变 1、缺少规格 1。issue 仅限首次分配，本批已执行，不可盲目重跑；outputs/checkout_scan_labels01/bindings.json 仅供服务端后续绑定，禁止入库、进手机包、输出码值或覆盖。
- 同入口 print <Python> 调用 checkout_scan_labels.py（复用 checkout_print.py，依赖 reportlab、pypdfium2、Pillow、zxing-cpp），仅本机生成同批 A4 价签与脱码校样，逐码从 PDF 解码比对。仅用 sample-v2.pdf 实测旧候选的 12 个码；shelves-v3.pdf 为待接入 6 架 765 张，review.pdf 为 87 项待核清单。旧校样不用；未经确认不改云端绑定、商品或库存，全架接入复验前不批印、不上架。

- 2026-12-24 01:12 后复核：verify pickup02 确认私有端已消费本轮定时交接。仅用微信开发者工具预览 D45UER 版，临时图本机交付，不入库。未代发券、付款、交货或退款，真机结果待店主确认。

- 2026-12-24 01:11 自提复验 02 进度覆盖下方暂停状态。按店主明确授权，仅从 checkoutP5CartTick01 删除过期的 P5Cart01Part0（原 cron `0 19-59 9 22 12 * 2026`，如确需可另授权重建），其余 9 个旧任务及历史记录保留。通过 storefront/v2/checkout_p5_store_window.mjs 的 plan、schedule、open pickup02 已新增并核对单次 StoreCheck02 和 storeWindow02，不得重跑或续期。北京时间 12 月 24 日 02:44 起停发新券和新支付，03:00 停交货及退款操作。verify pickup02 仅核验窗口、私有开关及定时交接，不代店主操作，不得用旧订单自提。仅原双微信，非提审或上线。

- 2026-12-24 01:05 自提复验 02 **暂停：未开窗、未发码**。手机包 outputs/checkout_store_D45UER/phone 相对上一版仅 app.wxss 的「按货架找货」黄色。入口 storefront/v2/checkout_p5_store_merchant.mjs 按 prepare、check、pay、timer、verify 加 pickup02 参数，本轮已更新及核实原私有支付、定时函数（不得盲目重跑），依赖 storeCloud、原双微信、01 回执与受限快照。独占包和新回执仅在 outputs/checkout_store_server01/pickup02/。checkout_p5_store_pickup.mjs 只读核实上一笔退一分、原活动和交易限额；store_host.cjs、store_cent.mjs、checkout_p5_cart_order.mjs 仅对 StoreCheck02/活动 2 启用独立一单额度及本批自提、退货后原路退款，未启用平台上报。checkout_p5_store_window.mjs 的 schedule pickup02 在原补查函数上返回 LimitExceeded.Trigger；回读 10 个旧任务仍保留、无 StoreCheck02、无 storeWindow02。未获明确许可禁止清理旧任务或绕过定时核验；不得重开 01、代发券收款退款、公开、提审。仅预定 01:00–03:00 北京时间，01:15 后需重新核准时间和快照，禁止盲目 open 或续期。静态及 231 项离线测试通过，不代表真机自提已通过。

- 2026-12-24 上轮真机基本通过，反馈修复限本机。入口 `node storefront/v2/checkout_p5_store.mjs` 在原组装末尾调用 `checkout_p5_store_feedback.mjs`，读取原本机货架、联系配置与页面模板，仅生成新的本地独占手机目录（本次 `outputs/checkout_store_WIcB2Z/phone`，不入库、不自动清理）。调整购物车入口、心愿提示及隐私位置；核券与店主识别共用一次 myTickets，短暂失败最多再试两次，断网恢复重查，不重放写操作。首页提前并行取两页、预取全部商品首屏及点击的详情，列表内存最多 12 页、30 秒、换版失效；购物车只复用缩略图，不缓存报价。手动运行 `checkout_p5_store_guard.mjs <手机目录>` 比对原基线加指定变更，`checkout_p5_release_check.mjs <手机目录>` 静态检查，`node --test storefront/v2/checkout_p5_store_feedback.test.mjs` 为离线回归。未修改服务端或真实订单；原窗口已过期且按不交货关闭自提，禁止重跑、续期或代操作。发布前按 `design/store_release.md` 独立核对交货权限、微信要求与退款；本版未真机复验、未提审。

- 2026-12-23 22:01 验收进度：本批 schedule、open 已完成，严禁再执行或另开批次。原 9 个触发器保留，新增一个当晚限定的分钟触发器；verify 已回读启用状态并核对本批定时交接已由私有端消费（只读指定交接，不代表已实付退款）。未代发券、下单或操作资金。尚未通过真机验收，未提审、未开放。

- 2026-12-23 正式候选窗口（仅本次，禁止盲目重跑）：storefront/v2/checkout_p5_store_window.mjs 手动 plan 预检、schedule 仅新增 StoreCheck01、open 仅插入管理员集合 checkout_p5_cart_store01 的 storeWindow01、verify 只读核实窗口和触发器；依赖 storeCloud、原双微信绑定、已核准货架、私有版本回执、受限服务及冻结手机工程。只限北京时间 22:00 至午夜，每分钟按原交易查单、超时关单、查退款；提前 16 分钟停止新收款申请，只允许店主手动发一张券、顾客手动实付一分、店主手动原单退款一次，不交货。禁止覆盖、续期、代交易、改旧触发器、输出凭据、提审或公开。店主决定微信自提要求后续自行咨询，公开收款前核实。

- 2026-12-23 候选复核：手动 node storefront/v2/checkout_p5_store_deploy.mjs verify 增加对云端订单入口、本地入口源文件和独占包的比对，并用 verifiedShelf、原双微信绑定及原回调配置交叉核对 outputs/checkout_store_server01 下订单、支付和补查包的策略。沿用 storeCloud 只读查询及无身份拒绝探测，不写业务记录、不部署、不发码；不替代实机、私有支付版本或自提适用性核实。结果及未决项见 design/store_release.md；未代咨询、未开窗。

- 2026-12-23 受限候选更新（覆盖下方旧状态）：storefront/v2/checkout_p5_store_services.mjs 已按 prepare → shelfCustomerStore、shelfWishStore → verify 完成；以后只用 verify。依赖 store_db 的受限 CLI、原 currentBatch / functionsFor、双微信绑定、独占 services 目录，checkout_p5_store_pair.cjs 在两份隔离包内复核上下文及原双微信。仅受理同版商品读取和本人真实心愿提交，沿用原限流、收件和回执；部署校验不投递、不更新原有共享服务。checkout_p5_store.mjs 和 store_guard 只允许原基线 mini/source.js 的两个服务名切换，手机候选 outputs/checkout_store_RJrpiM/phone，手动 guard、release_check 和 store.test.mjs 复核。不得覆盖旧包。
- storefront/v2/checkout_p5_store_merchant.mjs 经授权只在到期旧批上执行一次 prepare/check/pay/timer，已完成，严禁盲目重跑。后续仅停收期间用 verify；store_deploy.mjs verify 同步核对本次支付版本。依赖 CloudBase CLI、原商户 SDK、SCF 代码版本、同版货架和原回调，受限 ZIP 走 store_db.mjs 标准输入，不改环境及凭据。checkout_p5_store_host.cjs 仅在已禁客户端调用的私有支付、补查函数内执行，检查原商户与环境，缺少管理员窗口 storeWindow01 即停收。只读 checkOnly 已确认两端连通且停收。未创建窗口或新定时器，未发券、付款、退款、写订单、发码或提审。旧单已只读核实支付与退款各一分，不作为日账单。日账单改为 24 日 10 点后、发布前复核；隐私、自提适用性及审核可访问路径待确认。禁止直接对外放开当前双人一分策略。详见 design/store_release.md。

- 2026-12-23 正式候选一分实付（仅本地开发，尚未启用）：storefront/v2/checkout_p5_store_cent.mjs 的 centPolicy / storeReceiver 由隔离私有宿主注入双微信绑定、同版核准货架、固定起点、商户和开关。只认已核实的 5003 规格 1 件、原价 1400 分、售价 994 分、店主手动开启 1 张减 993 分券、顾客实付 1 分。checkout_p5_cart_order.mjs 二次核价，checkout_p5_cart_store01 事务保留唯一建单名额；关单或退券不恢复名额。checkout_p5_cart_backend.mjs 仅该集合匹配已核实的微信回调路径。私有端只收 store_customer、store_timer（一次性转交）和 p5_notice（验签后唤醒查单）。拟读写本集合内授权、券、订单、交易和退款凭证；禁止助手代付退款、开公域、重置记录、修改密钥。手动 node --test storefront/v2/checkout_p5_cart_order.test.mjs 仅离线。shelf_customer_sync.mjs --check 与 shelf_wish_queue.mjs --check 已过，未投递。原两项共享服务为 customers 范围，非双人准入，需先解决候选隔离；账单、微信履约和隐私未核实，不得交付二维码或提审。

- 2026-12-23 正式候选第一阶段已执行：checkout_p5_cart_store01 已创建并二次核对 ADMINONLY，cart_pending_due、buyer、history、trade 四索引定义一致。checkout_p5_store_db.mjs 以后只执行 verify，不重跑 init；indexes 仅缺失索引专项修复，不可盲跑。
- storefront/v2/checkout_p5_store_deploy.mjs 单次 deploy 已部署 checkoutStoreOrder，今后仅用 verify（核原私有版本、路由、无触发器和无身份拒绝）。依赖 CloudBase CLI、cartBundle、verifiedShelf、原双微信绑定、本机 outputs/checkout_store_server01；checkout_p5_store_entry.cjs 双微信入口，使用 store_customer 独立封装，不把新订单送入旧一分流程。部署时未开通私有端正式处理、支付、退款或定时补查。订单、扫码和帮选无身份调用均拒绝。未变更共享货架、心愿、私有支付或旧记录。上限、正式支付接收及回调与补查、旧账单、权限、快照刷新和隐私核对完成前不交付二维码，不代付、退款或提审。

- 本次已获正式集合及索引创建授权，覆盖下方未获授权记录。storefront/v2/checkout_p5_store_db.mjs 手动 init（专项，不可盲目重跑），verify 只读。依赖绑定环境、CloudBase CLI 3.10.1 和 cartBundle 索引定义，仅创建 checkout_p5_cart_store01、核对管理员权限和索引，不写订单、不改历史、禁止代付退款。

- 最终验收准备：手动 node storefront/v2/checkout_p5_store_guard.mjs [待交付手机目录]，只读 settings、原门店配置、原双微信绑定和已核准快照；重新构建内存文件并逐字节对照 outputs/checkout_store_loI6Ww/phone（修复后未真机确认），拒绝文件变化，不输出内容。验收及提审前必须执行，不能代替云端、支付和真机核实。checkout_p5_store_access.mjs 在订单入口和私有消费者转交处要求同一服务端 pair，其他微信默认拒绝；未部署。不得用此限制代替已有商品及心愿服务的访问核查。正式库存按原计划只读快照核价，店主手调；不回写美团。正式集合及索引未获单独建库确认，不得启用实付。

- 整合验收 01 已被店主否决，checkout_p5_store_live.mjs 仅允许 verify，不续期。下次验收须同拟提审包。手动 node storefront/v2/checkout_p5_store.mjs 在忽略区独占生成手机包，读取原货架电话、微信及名片，恢复原联系弹窗、到店礼、扫码、帮选、真实心愿。checkout_p5_privacy.mjs 限定链接样式；checkout_p5_release_check.mjs 和 checkout_p5_store.test.mjs 验证入口与行为。严禁输出联系信息、上传或将旧模拟包用于营业。
- storefront/v2/checkout_p5_store.mjs 的 verifiedShelf 只读 checkedHistory 及 pilot01 已绑定实物码；checkout_p5_store_access.mjs 的 storeShelfEntry 在核实身份后解析对应版本价签、接收 assist；checkout_p5_store_pick.mjs 依赖云数据库事务、正式商品快照，拟在管理员集合 checkout_p5_cart_store01 的独立帮选记录保存 30 分钟有效选购码、商品、领取身份摘要及限频状态（写入时淘汰过期项），不触发付款或直接扣库存。未部署、未创建集合；商户权限、库存处理、账单与隐私后台未核实前不得开放。

- storefront/v2/checkout_p5_store_live.mjs：手动单次 deploy，CloudBase CLI，checkoutStoreTrial01 复用原管理员模拟集合 checkout_p5_cart_mall01 内独立模拟商户 0000000007，核准货架副本、虚拟数量、原双微信、两小时；不操作正式资金库存或心愿。不盲目重跑。

- v2/checkout_p5_store_access.mjs（storefront 下）：营业订单云端适配，独立 checkout_p5_cart_store01，按微信身份转交一次性授权，私有端 storePayment 绑定快照和商户，默认停收、停交付、停退款。storeTimer 仅供私有定时触发；正式启用另行授权。5053 不阻断全店。整合验收 01 于北京时间 2026-12-23 16:24:55 停受理，850 规格，仅手选，不提交心愿。首份本机候选 checkout_store_eAzVqg 含旧名片，禁止使用。

- 正式营业整合候选：手动运行 node storefront/v2/checkout_p5_store.mjs，复用 shelf_customer 和 checkout_p5_cart_phone，读取本机货架配置及店主指定原联系配置的电话，独占写 outputs/checkout_store_<随机串>/phone。checkoutStoreOrder 为独立待部署入口；仅本地检查，不接验收服务、不改云端、库存或资金，禁提交含电话的产物。

- 2026-12-23 店主确认营业保障模拟 01 真机通过。上线底稿见 design/store_release.md。storefront/v2/checkout_p5_privacy.mjs 随 shelf_customer 与 checkout_p5_cart_phone 本地构建在购物车和心愿页注入 wx.openPrivacyContract；不自动授权。checkout_p5_release_check.mjs 手动传手机工程目录，只读 mini 源文件、报告已知阻断，非发布许可；checkout_p5_privacy.test.mjs 本地验证。未上传、提审、发布或改后台。

- 营业保障模拟 01（不可重跑）：storefront/v2/checkout_p5_ops_live.mjs 仅手动 verify，依赖已授权 CloudBase CLI；checkout_p5_ops_trial.cjs 为 checkoutP5OpsTrial，原双微信访问，2026-12-23 北京时间 14:46:52 停受理。仅原管理员模拟集合 checkout_p5_cart_mall01 的模拟商户 0000000006 范围读写订单、券、开关和凭证。12 月 23 日快照副本 850 规格，虚拟数量、5053 只留提摩西草。无真实资金、正式库存或财务写入；禁重启和修改其他批次。

- 2026-12-23 店主决定：本期不做成交同步，下方驾驶舱预检候选冻结，不新增工作表。上线后沿用每小时同步和每日经营简账现有列，无券字段，自提配送费 0。见 design/store_checkout_plan.md「本期上线核对」和「上线后集中补开发」。

- 驾驶舱小程序同步预检（未启用）：storefront/v2/checkout_p5_dashboard.mjs 的 planDashboard 依赖 cart_refund，输入受信宿主的订单、交易及退款凭证与已同步行，输出按单新增或更新计划，金额分、时间为本地核实时间，不是到账或利润。仅合成数据、拟用独立正式来源 checkout_p5_cart_store01（未建），不读云端、不写飞书、不改日结；拒绝验收来源。手动 node --test storefront/v2/checkout_p5_cart_order.test.mjs。原独立页签方案取消，不启用。
- 上线后批次统一入口：design/store_checkout_plan.md「上线后集中补开发」，含飞书私信、自动对账、营销和渠道统计。

- P6 轻量营业保障（仅本地）：storefront/v2/checkout_p5_cart_phone.mjs 生成工作台与订单页，cart_access / cart_order 处理店主 pauseCheckout、resumeCheckout，在既有私有事务集合按商户与应用读写带版本的 checkout 状态；cart.js 保留原单恢复，checkout_p5_center.js 在店主首屏每 15 秒只读 shopOrders，展开详情、加载历史或离开暂停，仅前台提示。已打开的微信收银台仍可支付。手动 node --test "storefront/v2/checkout*.test.mjs"。不发送飞书、不部署、不操作真实订单或库存。

- 2026-12-23 店主反馈：商城实付一分 01 双微信真机验收通过。仅登记反馈，未另查商户流水；账单对账及自提上报条件仍待核验。禁止重开。

- 商城实付一分 01 已部署（严禁重跑）：storefront/v2/checkout_p5_cent_live.mjs 手动单次部署已锁，cent_host.cjs 由原订单入口、私有支付服务与定时器调用，依赖 CloudBase、微信支付与原双微信。仅管理员集合 checkout_p5_cart_centmall01 及补查/列表索引，写本批订单、券、交接、单次支付和退款标记；限一笔一分及对应一次原路退款，不动历史记录和正式库存。北京时间 2026-12-23 12:13:08 停新支付，12:28:38 停受理，12:29:08 窗口结束。无自动发起支付或退款，过期未决另核查。

- 商城一分联调候选（仅本地）：storefront/v2/checkout_p5_cart_order.mjs 的 cartOrderService 仅对 checkout_p5_cart_centmall01 限定双成员、满98减97.99单券、跨退款单次建单。手动 node --test storefront/v2/checkout_p5_cart_order.test.mjs；依赖内存事务、模拟商户和 cart_bill，仅读写合成订单、钱包、草稿、活动和一次性占用。禁止重置占用、部署、真实交易、正式库存及历史单操作。

- 2026-12-23 店主确认商城双微信模拟 01 真机验收通过，详见 design/store_checkout_plan.md。仅登记反馈，无新增部署、资金或库存操作。

- 商城双微信模拟 01（不可重跑）：storefront/v2/checkout_p5_mall_live.mjs 仅手动 verify，依赖 CloudBase CLI 和原双微信配置。checkout_p5_mall_trial.cjs 为 checkoutP5MallTrial 入口，仅管理员集合 checkout_p5_cart_mall01 读写模拟券、订单和流水；outputs/checkout_p5_mall01/phone、server 保留待确认，2026-12-23 北京时间 11:32:18 停收。不接真实支付、正式库存、代选或旧订单，不续期。

- 商城发券整合（仅本地）：storefront/v2/checkout_p5_cart_phone.mjs integratedPhone 工作台、领券页经 cart_access/cart_wx 进入 cart_order；依赖服务端 policy.ticketCampaign（缺省关闭、单场每微信限一张）及 shopOwner。模拟事务读写 campaign 计数、暂停状态与本人 wallet。手动 node --test storefront/v2/checkout_p5_cart_order.test.mjs。不得复用活动号改条款、接真实资金、开线上活动或改云库。

- 商城已领券整合（仅本地候选）：storefront/v2/checkout_p5_cart_phone.mjs 的 integratedPhone 基于 cloudPhone 生成内存包；cart_access、cart_order 的 myTickets 仅读本人 wallet 投影，cart.js 结算后刷新。手动 node --test storefront/v2/checkout_p5_cart_order.test.mjs 使用合成货架、模拟商户和内存事务。不得部署、发券、连接旧验收或真实资金。

- 无人值守模拟 01（禁止重跑）：storefront/v2/checkout_p5_auto_live.mjs 仅 verify，CloudBase CLI 只读管理员集合 checkout_p5_cart_auto01 心跳。checkout_p5_auto_trial.cjs 为 checkoutP5AutoTrial 云端入口，原购物车 tick + 合成支付通道，2026-12-23 北京时间 01:15–01:20 每分钟触发，03:13:09 停收。仅读写隔离模拟订单、券、草稿、流水及心跳；outputs/checkout_p5_auto01/revised 为部署包，首包未部署。禁接真实支付或历史单、不续期、不自动删除。

- 超时验收 01（不可重跑）：storefront/v2/checkout_p5_timeout_live.mjs 仅手动 verify，依赖 CloudBase CLI、原双微信配置和购物车包。checkout_p5_timeout_trial.cjs 供 checkoutP5TimeoutTrial 使用，仅管理员集合 checkout_p5_cart_timeout01 合成数据。首次看单初始化，60 秒后刷新触发原单恢复，另一单仅店主模拟补查。北京时间 2026-12-23 02:59:51 停收，不续期、不接资金、历史单、履约或定时任务，outputs/checkout_p5_timeout01 保留待确认。

- P5 超时关单、放券与店主补查（仅本地候选）：`storefront/v2/checkout_p5_cart_order.mjs` 复用 cart_backend 定时器、cart_pay 验签和 reconcilePayment；cart_access、cart_phone、center.js/.wxml 接入店主订单详情「核对微信付款」。仅查同环境同商户原单，自动查单耗尽后仅指定店主能补查，复用 next 限频。超时且微信未付才尝试关单，查实 CLOSED 后原订单和锁券一起释放，查实支付则记流水和核销。沿用订单、草稿、钱包、交易及短时请求交接记录。手动 `node --test "storefront/v2/checkout*.test.mjs"` 仅合成回归；禁止手动改为已付、强制放券、重收、代交货、部署或修改历史单和财务数据。

- P5 购物车交易账单核对（离线候选）：`storefront/v2/checkout_p5_cart_bill.mjs` 的 `reconcileCartBills({appid,mchid,orders,bills})`，依赖 cart_refund.boundRefund；仅手动传入本商户同范围完整购物车订单快照及各日 `{date,text}` 普通商户 ALL 账单原文（含原支付日）。按日核汇总，按 AppID 核交易与退款，返回分单位合计或脱敏差异，结构错误拒绝。仅 `node --test storefront/v2/checkout_p5_cart_order.test.mjs` 合成验证，不联网、不落账单、不操作业务数据，不用于确认付款、退券、结算或经营入账；实际数据接入另批。

- P5 微信自提上报候选（仅离线）：storefront/v2/checkout_p5_cart_order.mjs 首次店主确认交货事务写 pickup.report，checkout_p5_cart_pay.mjs 复用验签查单及 reconcilePayment，仅私有宿主绑定 shipping 并启用后通过注入 post 发送自提信息；checkout_p5_center.js/.wxml 店主查看结果。checkout_p5_cart_order.test.mjs 合成测试，不存原始微信身份，不自动重发，不补报历史单，不代确认收货。未连接平台、未部署。

- P5 售后模拟 01（不可重跑）：storefront/v2/checkout_p5_after_live.mjs 仅手动 verify，依赖 CloudBase CLI、P4 身份摘要与购物车候选包；checkout_p5_after_trial.cjs 为 checkoutP5AfterTrial 入口，原双微信查询、店主模拟退款，仅管理员集合 checkout_p5_cart_after01 读写合成订单、券及模拟流水。outputs/checkout_p5_after01/phone 供本机预览。2026-12-23 北京时间 02:04:42 停收，禁止续期、接真实支付或改旧记录。

- P5 购物车整单售后（本地候选）：storefront/v2/checkout_p5_center.js/.wxml/.wxss、checkout_p5_cart_phone.mjs 为店主确认及双端状态入口，checkout_p5_cart.js 恢复原单不重复支付。cart_access/cart_wx 验证请求，checkout_p5_cart_order.mjs 在私有端校验店主、付款凭证、提货状态和原券，独立 allowRefund 与 policy.returnValidCoupons 默认关闭。checkout_p5_cart_pay.mjs、checkout_p5_cart_backend.mjs 复用私有 SDK 与验签；checkout_p5_cart_refund.mjs 复用 reconcileRefund。仅店主确认触发一次申请；定时器仅查询原退款号，查实原路成功才在原集合事务写订单、退款流水和原券状态。顾客仅见本人结果，不返回商户退款号。checkout_p5_cart_bundle.mjs 仅打包候选；checkout_p5_cart.test.mjs 与 checkout_p5_cart_order.test.mjs 使用离线替身。禁止据此部署、启用真实退款、重跑旧验收、改库存或财务。

- P5 双微信订单中心 01（已部署，不可重跑）：storefront/v2/checkout_p5_center_live.mjs 仅保留手动 verify，依赖本机 CloudBase CLI、P4 双身份策略及购物车候选包。outputs/checkout_p5_center01/phone 为测试工程；checkoutP5CenterTrial 由 checkout_p5_center_trial.cjs 处理两身份查单、店主模拟交货，首次授权查单事务初始化两笔合成订单。仅读写管理员集合 checkout_p5_cart_center01；2026-12-22 北京时间 21:48:36 停收，不续期、不读写历史订单、不接支付、库存及真实履约。checkout_p5_cart_order.test.mjs 合成身份验证。

- P5 顾客订单中心与店主订单管理（本地候选）：storefront/v2/checkout_p5_cart_phone.mjs 的 installCartCheckout 安装 checkout_p5_center.js/.wxml/.wxss，复用 P4 账单展示、工作台和代选页。购物车「我的订单」、店主「订单管理」经 checkout_p5_cart_wx.mjs、checkout_p5_cart_access.mjs 及私有 checkout_p5_cart_order.mjs 读取同环境同商户购物车订单、草稿、用券与付款凭证；复用短时请求交接记录。顾客仅本人，店主须为服务端 policy.shopOwner 指定成员；确认交货还需 allowPickup 明确开启，事务仅首次写订单 pickup 时间与操作人摘要，不代替微信履约。checkout_p5_cart_bundle.mjs 仅列候选索引；node --test storefront/v2/checkout_p5_cart.test.mjs storefront/v2/checkout_p5_cart_order.test.mjs 使用合成数据。不得据此部署、建索引、改历史交易、收退款、改库存或上报真实履约。

- P5 购物车实付 02（不可盲目重跑）：storefront/v2/checkout_p5_cart_live.mjs 手动 init/deploy/bind/verify，依赖既有 CloudBase CLI、商户私有函数和通知、购物车结算包；checkout_p5_cart_host.cjs 接单、查单与限时补查；checkout_p5_cart_preview.mjs 调微信开发者工具生成本机预览。仅 checkout_p5_cart_live02 管理员集合及索引、唯一一次预支付占用、验收券与订单；outputs/checkout_p5_cart_live02/ 保存独占包与版本（pay_bound 为角色修订）。仅店主一分，禁止重复部署、续期、改历史交易、退款或发布。

- P5 购物车一分专项：node --test storefront/v2/checkout_p5_cart_order.test.mjs，复用购物车、订单、券、支付适配及内存替身，核验双击唯一订单、查实后清车与核销。合成满 98 减 97.99 仅供本地测试，不发真实券、不部署、不收款。

- 12 月 22 日充值后另授权一次重试（不可盲目重跑）：storefront/v2/checkout_p5_refund_live.mjs 的 retry 仅更新原私有支付函数，依赖下述 CLI、原单与验签模块，微信原支付成功且原退款不存在时，签名审批、原单版本条件写、同号同参数限一次；保留 retry_ 标记。之后只用 audit/check 查验并同步原单，不新建支付或退款单号，不变更权限或顾客端。

- P5 店主原路退款专项（不可盲目重跑）：storefront/v2/checkout_p5_refund_live.mjs，CloudBase CLI 3.10.1、原 prepay02 回执、私有支付/补查及微信验签模块。仅本次核账一分，在 checkout_p5_wechat_notice01 原单占用并发起一次，未确认受理；已移除 submit，支付函数已切为只查。inspect/lock 是切换只查版前的一次性核对与部署，已结束，不得重用。限时手动 audit 读取原支付和原退款，查退成功后通过 check 验签核对并更新原单。outputs/checkout_p5_refund01/ 存本批包和版本、占用标记，不入库。禁止重提、改权、开支付、触碰其他订单或公开入口。

- P5 正式候选的微信调用适配（仅离线）：storefront/v2/checkout_p5_cart_bundle.mjs 的 order、private、timer 入口导出 bindWx，由 checkout_p5_cart_wx.mjs 读取受信宿主的环境、独立私有目标、微信 SDK 与上下文，过滤平台附加字段、隔离 cartRequest、兼容 requestID。沿用 checkout_p5_cart_access 的本人校验与一次性转交，以及 cartBackend 的验签和事务；不新增集合或权限。手动运行 node storefront/v2/checkout_p5_cart_bundle.mjs 后，用 node storefront/v2/checkout_p5_cart_order.test.mjs 加产物目录名核对，仅读源码、生成本地候选、使用合成数据；不得自动部署、实付、退款、复用过期批次。

- 01 批订单入口误拒绝修订：仅 checkoutP5CartOrder 使用 checkout_p5_cart_trial.cjs 的 order_v5 版本，保留 private_v4 与 timer_v4。保留环境、本人双上下文及敏感参数校验，仅转交核价商品或结算引用，忽略无关平台字段。原预览继续使用；checkout_p5_cart_trial_live.mjs 再次锁定仅核验，禁止重跑更新、续期、实付。

- 店主专用购物车 01 预览：仅经授权手动运行 node storefront/v2/checkout_p5_cart_trial_phone.mjs preview，核对 settings 与本批 order_v4 时限，写本批 phone/ 和临时预览图，依赖微信开发者工具。仅调用 checkoutP5CartOrder 核价、创建和查回测试单；不含支付、退款或发布能力，不保存预览图到仓库。

- P5 购物车 01 实际部署后已锁定脚本，只保留 verify（无身份调用核验）、audit（只读权限、版本、索引、触发器及检查记录）可执行；下述创建步骤仅作历史登记。原始包、后台修订包和三个入口的最终 v4 包均保留在本批本地目录。仅后台按宿主环境核对定时及跨函数调用，顾客必须有真实微信上下文。SDK 应答取 requestID，独立 cartRequest 仍需匹配消费限时摘要。禁止重复部署、重启窗口及任何资金操作。

- P5 购物车云端联调 01（限时、专项不可盲目重跑）：storefront/v2/checkout_p5_cart_trial_live.mjs 依赖 shelf_private.settings 店主登记、现有 CloudBase CLI 和 cart_bundle 白名单。仅凭本批明确授权按 preflight、init（index 仅中断后核实）、restrict、deploy、schedule、verify、audit 分步执行；outputs/checkout_p5_cart_trial01/ 记录同一窗口与校验摘要。只创建 checkout_p5_cart_trial01 管理员集合和 cart_pending_due 索引，保留旧权限，仅为 checkoutP5CartPrivate01、checkoutP5CartTick01 追加客户端禁调规则；checkoutP5CartOrder 由 checkout_p5_cart_trial.cjs 核对登记微信，私有端只按合成货架核价、保存待付款原单并恢复。定时器限本批年月日时分，核查未尝试支付的测试单，仅记录转交摘要与检查时间、笔数，服务端距两小时结束 30 秒停止接收。无商户绑定、无支付和退款、无公网通知、无生产库存及财务读写，禁止续期、覆盖其他资源、生成预览或公开发布。离线验证 node --test storefront/v2/checkout_p5_cart_trial.test.mjs。

- P5 顾客支付隔离联调包（仅本地源码，不可直接部署）：手动执行 node storefront/v2/checkout_p5_cart_bundle.mjs，只读 v2 白名单模块，新建 outputs/checkout_p5_cart_bundle_<随机后缀>/ 下四份 index.mjs 和权限/索引清单，不读配置、不写云端。order 依赖 shelf_caller 和当前微信上下文；timer 限指定触发器；checkout_p5_cart_access 用独立管理员集合的事务短时转交请求，只存摘要和期限，消费后不可重用。relay 仅由 checkout_p5_cart_relay 转发通知原文。private 依赖受信宿主提供的商户 SDK、核准货架、订单集合与已验证的服务间调用，处理结算、通知和补查。禁止公开私有入口、带入商户配置、复用原一分通道、注册任务、联网交易或自动部署。离线复验：node storefront/v2/checkout_p5_cart_order.test.mjs 后接本次生成的目录名（不含路径），核对源码再加载四份入口。

- P5 顾客私有支付后台（本地候选、未部署）：storefront/v2/checkout_p5_cart_backend.mjs 的 cartBackend 供受信宿主分别绑定 customer、notice、timer；依赖私有端注入独立微信支付 SDK 工厂、限域传输、商户配置、核准目录和管理员集合。cartNoticeRelay 只转发 /p5/cart/notify 原文至独立私有入口，复用 checkout_p5_notice 的限长校验和 checkout_p5_wechat 验签解密；通知核对通过后只在 checkout_p5_cart_order 的原单写入催查信息，禁止直接记账。timer 仅预设私有触发器，每次最多 5 笔，事务认领到期原单，查实后更新订单、微信流水及券；重复查询达上限保留锁券并标记待核对。禁止混用客户端与私有接口、公开密钥、启用定时任务、接入固定一分通道或盲跑部署。验证 node --test storefront/v2/checkout_p5_cart_order.test.mjs，合成 SDK 和本地传输。

- P5 顾客收银台、核销与关单（本地候选，未部署）：storefront/v2/checkout_p5_cart_order.mjs 的 cartOrderHandler 仅导出顾客操作，cartOrderService(...).recover 限受信后台用已存身份摘要与结算引用查原单。checkout_p5_cart_pay.mjs 依赖宿主显式注入的私有通道、商户及应用范围、微信支付公钥和开关；复用 checkout_p5_wechat 验签及 checkout_p5_reconcile 判定，无默认网络通道。仅新建订单的事务成功提交后返回一次预支付指令；resolve 或后台补查触发原单查询，超时且确认为未支付才申请关单、再查。拟在独立顾客集合内同事务写商户交易流水占用（transaction）、order 及 wallet，确认已关闭才解锁，不写经营财务表。禁止把 recover 暴露给客户端、用手机回执记账、重试扣款、启用定时任务、修改一分钱通道或实退。验证 node --test storefront/v2/checkout_p5_cart_order.test.mjs，仅临时测试密钥及合成应答。

- P5 顾客订单后台（本地候选，未部署）：storefront/v2/checkout_p5_cart_order.mjs 的 cartOrderHandler 是 checkoutP5CartOrder 事件处理入口，依赖宿主注入微信云上下文、独立管理员集合、核准货架读取器、准入与新建单开关（默认关闭）。shelf_caller 校验登记身份，shelf_reader 复核批次，checkout_p5_orders 的 priceItems 与 checkout_coupons 按分核价。购物车 checkout_p5_cart.js 调用 preview / submit / resolve；前两项分别生成报价、事务建单锁券，后一项恢复原单或撤销未提交报价。拟在独立 checkout_p5_cart_ 前缀集合按顾客摘要读写 cart、draft、order、wallet；不存原始微信身份。无定时任务、无商户调用，不读写经营数据，不得接一分验收单、运行部署、对客开放或按时间直接放券。离线验证：node --test storefront/v2/checkout_p5_cart_order.test.mjs。

- P5 购物车微信结算候选版（仅本地，未启用）：storefront/v2/checkout_p5_cart_phone.mjs 的 installCartCheckout(files,{env}) 显式组装候选页面，依赖已有选购码入口、购物车、checkout_p5_cart.js 和 checkout_p5_cashier.cjs。生成的 cart_service 仅约定独立 checkoutP5CartOrder 的 preview/submit/resolve，不接固定一分钱服务。点击结算重核勾选行、单价与券；确认前不提交，提交前在本机购物车键 :checkout-p5 下暂存结算引用和商品优惠摘要；回前台或查原单只恢复，不再拉起支付。已核实后清结算引用，仅移除未改动的已购行。checkout_p5_orders.mjs、checkout_p5_payment.mjs 在合成后台按身份恢复原单，未建单则撤销该报价。验证：node --test storefront/v2/checkout_p5_cart.test.mjs storefront/v2/checkout_p5_payment.test.mjs。未新增云端服务、集合、权限或任务；禁止用模拟后台收款、打包商户代码、自动启用或实退。

- P5 02 单笔原路退款（仅本地代码，未部署）：后台入口 storefront/v2/checkout_p5_cloudbase_pay.mjs 的 wechatRefundHost；checkout_p5_refund.mjs 联合 restricted、pay_common、gateway、微信支付 SDK 和原订单私有集合。仅在账单摘要匹配、独立限时审批后，允许后台人工申请原单 1 分全退一次。运行时只更新原单退款记录、单次授权摘要、版本及补查/复核状态；验签通知只催查，定时器只查单。禁止客户端申请、超时重提、改经营账或盲跑部署。checkout_p5_{prepay,notice,restricted}_live.mjs 仅补打包依赖，未执行。离线验证：node --test storefront/v2/checkout_p5_cloudbase_pay.test.mjs（合成订单与本地应答）。

- 到店自助购物续做：先对照 design/store_checkout_plan.md 的阶段表、最新证据和授权范围再行动。P5 第 06 批已完成真机与云端只读复核，不再新增同类模拟批次。
- P5 单笔真实验收 02（优先于历史记录）｜storefront/v2/checkout_p5_prepay_live.mjs 依赖 CloudBase CLI 3.10.1、微信开发者工具、shelf_private、原两份范围记录及已核实的三个部署版本。prepare、seed、pay/tick/order、verify、preview、release 仅本批按序一次，禁止盲目重跑；outputs/checkout_p5_prepay02/ 仅本机留存。仅在 checkout_p5_wechat_notice01 插入新锁单并按原值条件放行，旧单不变。只更新订单、支付及补查代码，保留原权限、通知和凭据。扫码只读；仅登记店主主动点微信支付可尝试一次一分钱，未决只查原单。禁止续期、重下单、退款、发布顾客端或改经营数据。
- P5 店主身份复核修订｜只更新 checkoutP5WechatOrder 的 storefront/v2/checkout_p5_cloudbase_pay.mjs。wechatOrderHandler 从微信云事件提取操作和单号，不用附带信息判身份；依赖 shelf_caller、wx-server-sdk、原管理员锁单。真机「重新检查」走 status 只读原单，日志仅固定阶段码，不记录请求、身份或支付参数。错误身份、错环境、改价或自放行仍拒绝。验收期不变，禁止续期、换单、实付或重跑原部署。原 outputs/checkout_p5_prepay01/order 和 verified.json 为修订前快照，不能用来覆盖现版。验证 node --test storefront/v2/checkout_p5_cloudbase_pay.test.mjs。
- P5 一分钱店主验收（当前状态优先于下列历史记录）｜storefront/v2/checkout_p5_prepay_live.mjs 仅本批分步执行 prepare、seed、pay、tick、order、verify、preview，inspect 只读；禁止盲目重跑或续期。依赖本机 CloudBase CLI 3.10.1、微信开发者工具、原受限依赖清单及旧锁单标识；outputs/checkout_p5_prepay01/ 只存本机包与校验记录。保留旧单，checkout_p5_wechat_notice01 仅管理员新增一条未放行订单；checkoutP5WechatOrder 只认登记店主，checkout_p5_prepay_phone.mjs 扫码仅发 status，只读该单。授权条件由云端核对，预支付及查单必须匹配 released=true；本批未放行。仅更新原私有支付与补查代码，不改通知路由、凭据、权限、定时任务或营业版本。禁止自动付款、退款、对账写入和上传验收材料。实际交易和退款分别确认。验证：node --test "storefront/v2/checkout*.test.*"。
- P5 店主单笔预支付（本地接线，未部署）｜storefront/v2/checkout_p5_cashier.cjs 显式点击后经 checkout_p5_cloudbase_pay.mjs 的 wechatOrderHandler 核对登记身份；checkout_p5_prepay.mjs 的 authorizeCall / privatePrepay 用管理员锁单的单次授权对接 checkout_p5_restricted.mjs，依赖 wx-server-sdk、CloudBase JS SDK、wechatpay-node-v3 2.2.1 与 checkout_p5_pay_common.mjs。只允许固定一分的 JSAPI 预支付和原单查询，锁单写授权摘要及截止时间、消费标志和已核实状态，不保存原始身份、授权原文或签名报文。禁止客户端直调、退款、自动重发预支付、修改旧锁单或直接部署。node --test storefront/v2/checkout_p5_cloudbase_pay.test.mjs 使用本地替身；新包需包含 checkout_p5_prepay.mjs，不可重跑旧发布脚本。
- P5 单笔订单与回调｜storefront/v2/checkout_p5_notice_live.mjs 是本次专用部署脚本（prepare、db、pay、tick、notice、schedule、route 各一次，不可盲目重跑）。依赖 CloudBase CLI 3.10.1、shelf_private、原受限包、wx-server-sdk 和 @cloudbase/js-sdk；outputs/checkout_p5_notice/ 仅本地保留发布文件。checkout_p5_notice.mjs 对应独立 checkoutP5WechatNotice，仅允许 /p5/wechat/notify 的 POST 原始付款及退款通知，签名头和原文送私有函数核验；不转发客户操作。checkoutP5WechatRecovery 本次固定日期查读，checkout_p5_wechat_notice01 仅管理员一条过期未支付锁单，noticeOnly=true、routesVerified=false。无真实商户请求，不写券、财务或旧集合；禁止开放原函数、启用真实下单退款或把默认域名当正式生产入口。node --test storefront/v2/checkout_p5_notice.test.mjs storefront/v2/checkout_p5_cloudbase_pay.test.mjs。
- P5 签名通知→单笔锁单（仅本地，未部署）｜storefront/v2/checkout_p5_restricted.mjs 的 listen / restrictedPayment 可由服务端启动时注入 bindNotice，接收原始 POST；checkout_p5_pay_common.mjs 的 paymentCallback 用 checkout_p5_wechat.mjs 验签解密；checkout_p5_cloudbase_pay.mjs 的 wechatNoticeTarget 通过 wx-server-sdk 访问预绑定管理员集合，核对交易范围。checkout_p5_gateway_store.mjs 的 expedite 按锁单、原版本及原补查时间只更新 next 和 rev；独立查单后才可认定到账。node --test storefront/v2/checkout_p5_cloudbase_pay.test.mjs storefront/v2/checkout_p5_restricted.test.mjs 使用本地生成的签名及内存集合。禁止从通知绑定集合、信任转发明文、保存原始身份或报文、据通知核销；不重跑旧发布脚本。新建集合、对外回调路径、部署及资金操作另获明确授权。
- P5 受限部署｜storefront/v2/checkout_p5_restricted_live.mjs 的 prepare / update / check / timer / schedule / verify 为本次一次性发布流程，不可盲目重跑。依赖 CloudBase CLI 3.10.1、shelf_private 和原集成。outputs/checkout_p5_restricted/ 只存模板代码备份、受限包、补查包和非敏感校验记录。只更新原 HTTP 函数代码、新增 checkoutP5WechatRecovery 客户端拒绝规则、事件函数及 2026-12-21 北京时间 20:20 单次定时器。checkout_p5_restricted.mjs 限制 SDK 和原模板路由，接收付款和退款通知；无可信来源或未绑定订单时绝不应答成功。无单补查只检查交易关闭状态，不接触商户 API、数据库或客户端。禁止自动重发、回退、续期、改凭证或开启真实交易。node --test storefront/v2/checkout_p5_restricted.test.mjs。
- P5 真实微信支付接入（顾客端和锁单尚未启用）｜storefront/v2/checkout_p5_cashier.cjs 的 wechatCashier 仅显式点击后通过订单入口调起收银台。checkout_p5_cloudbase_pay.mjs 的 wechatOrderHandler 处理顾客事件，服务端以固定 _action 调用集成；host.enqueue 仅提前补查时间，wechatRecoveryHandler 仅供独立禁止客户端调用的定时函数查单，退款须后台单独授权。依赖 wx-server-sdk、@cloudbase/js-sdk 3.11.4、connector/binding/gateway、管理员集合；按身份摘要和版本条件仅操作预置的一笔一分钱订单，不写券、商品、财务。
- P5 支付集成侧｜storefront/v2/checkout_p5_pay_common.mjs 的 attachPaymentHttp 供专用 wechatpay-node-v3@2.2.1 实例限制下单、查单、退款、查退款并保留原始签名应答，双方用 checkout_p5_wechat.mjs 验签。paymentCallback 收到通知须先验证来源，等待订单端持久化催查后才确认；不凭通知改为已收款。node --test storefront/v2/checkout_p5_cloudbase_pay.test.mjs 仅本地替身。线上已接入无单拒绝模式，未接订单持久化；未核验私有调用权限与回调来源前禁止放行，不记录报文或密钥，不允许客户端直调。再次部署、配置、实付与退款另行授权。

- P5 第二十段 06 批｜node storefront/v2/checkout_p5_recovery_live.mjs connector06:preflight / connector06:deploy（仅本批一次，不可盲目重跑）/ connector06:schedule / connector06:verify / connector06:preview / connector06:audit。依赖 CloudBase CLI、wx-server-sdk、shelf_caller、connector、binding、gateway、gateway_store、reconcile 和 recovery_phone。checkout_p5_connector_trial.cjs 仅供 checkoutP5ConnectorOrder06 登记店主启动或读取，checkoutP5ConnectorMock06 一次性交接核对、checkoutP5ConnectorTick06 固定日期后台补查；后二者禁止客户端直调。仅读写 checkout_p5_connector06 两条隔离记录，使用本批身份摘要，不持久化微信原始身份；模拟付款与全退各一分，丢弃首次回执。北京时间 2026-12-21 18:21:18 至 20:21:18；禁止续期、实付、操作旧批、生产或提交预览材料。node --test storefront/v2/checkout_p5_connector_trial.test.mjs。

- P5 第十九段｜node --test storefront/v2/checkout_p5_connector.test.mjs。checkout_p5_connector.mjs 的 connectCheckout 将 binding、gateway、gateway_store 接到同一笔本地模拟一分钱订单。顾客入口 customer 只允许本次微信身份发起、查单；host.refund 仅后台批准或查原退款，host.callback 仅核验后催查，host.recover 仅宿主补查。仅按批次、商户、付款人、单号及版本读写模拟集合，测试使用替身收银台与传输。新付款及退款默认关闭，禁止读取凭据、接网、部署、把后台方法映射到顾客请求或用通知代替查单。

- P5 第十八段：node --test storefront/v2/checkout_p5_binding.test.mjs。checkout_p5_binding.mjs 用 shelf_caller、reconcile 和宿主版本仓核对单一登记身份、商户、锁单、通道绑定，先占用版本后发起一分钱请求。回调仅通过宿主来源核验后提前原单查询。仅注入本地替身，未对接真实通道、未部署，禁止读取真实凭据或将明文通知直接入账。

- P5 第十七段 05 批：node storefront/v2/checkout_p5_recovery_live.mjs preflight / deploy（不可盲目重跑）/ schedule / verify / preview / audit，依赖本机 CloudBase CLI、wx-server-sdk、shelf_caller、gateway 与 gateway_store。仅 checkout_p5_recovery05 管理员集合两条模拟记录，checkoutP5RecoveryOrder05 只接受登记店主启动/读状态，checkoutP5RecoveryTick05 限本批定时补查，模拟一分钱付款与退款均丢弃首次应答。checkout_p5_recovery_phone.mjs 生成独立页面，预览码仅按单次授权临时交付。限两小时，禁止延期、操作真实商户、旧批及生产。node --test storefront/v2/checkout_p5_recovery.test.mjs。

- P5 第十六段｜node --test storefront/v2/checkout_p5_gateway_store.test.mjs。checkout_p5_gateway_store.mjs 接收宿主集合，仅条件读写既有模拟一分钱锁单及状态，不新增记录；checkout_p5_gateway.mjs 改为异步版本仓，宿主调用 recover() 对到期记录先占用版本再补查，最多 12 次。仅本地模拟集合和传输，未部署定时器，不读凭据、不操作真实资金，不从客户事件触发后台补查。

- P5 第十五段｜仅本地 CloudBase 支付接口适配：node --test storefront/v2/checkout_p5_gateway.test.mjs。checkout_p5_gateway.mjs 依赖 checkout_p5_reconcile.mjs、宿主注入的模拟传输及版本仓；checkout_p5_cashier.cjs 仅以模拟微信对象调起收银台。仅虚构一分钱锁单、内存支付和全额退款记录；先保存尝试，独立查询后确认。禁止直接连接商户、持久化支付参数、客户端退款、部署或接入真实凭据。

- P5 第十四段 04 批已独立部署（北京时间 16:29:38 至 18:29:38，真机自动补查及审计通过）：checkout_p5_identity_live.mjs 使用上批同类依赖及命令，目标仅 checkoutP5IdentityOrder04、checkoutP5IdentityPay04 和管理员集合 checkout_p5_identity04。deploy 须另行授权、不可盲目重跑。checkout_p5_identity.cjs 对已保存模拟交易记录扣留回执标志并只返回待重试，checkout_p5_identity_phone.mjs 自动查原单；audit 只读核实标志和唯一交易。单店主、两小时，限制同 storefront/AGENTS.md，不接真实商户，不动旧批。离线 node --test storefront/v2/checkout_p5_identity.test.mjs。

- P5 第十三段｜独立 03 超时恢复（本批已部署，16:18:38 至 18:18:38 北京时间，真机自动确认及只读审计通过，超时重试仅本地覆盖）。node storefront/v2/checkout_p5_identity_live.mjs preflight 只读检查；deploy 仅另行授权后一次执行、不可盲目重跑；verify 校验实际超时与隔离，preview 使用原生工具，audit 只读。依赖本机 shelf_private.settings、CloudBase CLI、wx-server-sdk。仅 checkoutP5IdentityOrder03、checkoutP5IdentityPay03 及 checkout_p5_identity03；outputs/checkout_p5_identity03/ 按 storefront/AGENTS.md 隔离。checkout_p5_identity.cjs 保护在途请求，checkout_p5_identity_phone.mjs 最多四次延迟查单，不自动重付。单店主、两小时、模拟，禁止真实交易、跨批、续期、输出二维码或提交产物。旧批脚本登记仅供追溯。

- P5 第十二段第 02 批验收结论见 design/store_checkout_plan.md 1.31：店主单微信跨函数模拟到账、手动补查及重复回读一致，原 audit 只读核对通过。自动补查仅本地验证；不代表真实支付、商户回调或生产发布已通过。

- 第 02 批超时恢复：手动 node storefront/v2/checkout_p5_identity_live.mjs audit 仅核查本批，区分模拟端已保存与订单端已确认，不代店主查单入账。checkout_p5_identity_phone.mjs 在 -1 后延时 1.5 秒只补查一次 status，失败仍允许手动查原单；不重发付款。原窗口手动 preview 使用独立 phone_status/，原 phone/ 不覆盖。依赖和隔离限制沿用本批，不调整云端配置或权限。离线回归见 checkout_p5_identity.test.mjs。

- 第 02 批原窗口输入修订（专项、不可盲目重跑）：node storefront/v2/checkout_p5_identity_live.mjs repair-input，仅在初版核验回执、初始包、未建单及权限核对后，以本机 tar 与 CloudBase CLI 更新下列 02 两个函数代码。原目录旁保存 pay_input/、order_input/，verify 回执 verified_input.json；audit 只读。仅提取必要业务字段，身份仍由本次微信上下文和登记摘要共同核对，诊断仅固定分类。禁止调整权限、续时、触碰旧批或真实支付。

- P5 第十二段第 02 批｜单微信独立模拟验收。下方第 01 批登记仅供历史追溯，已过期不重跑。本批独立入口 node storefront/v2/checkout_p5_identity_live.mjs preflight / deploy（仅一次，不可盲目重跑）/ verify / preview / audit。依赖本机 shelf_private.settings、CloudBase CLI、wx-server-sdk、shelf_caller、P5 订单及查单模块。checkout_p5_identity.cjs 限登记店主，以批次摘要交接身份，仅在新管理员集合 checkout_p5_identity02 保存固定模拟商品订单、付款和确认记录；checkoutP5IdentityOrder02 调用新模拟端 checkoutP5IdentityPay02，只有后者新加 invoke:false，比对旧规则不变。checkout_p5_identity_phone.mjs 使用独立项目 P5OwnerReceipt02，微信开发者工具原生预览。outputs/checkout_p5_identity02/ 本机隔离、不提交。两小时截止，无自动续期或删除，不读写旧验收数据，不记录或输出二维码、身份或凭据，不连接商户、发布客户版本或真实收退款。离线 node --test storefront/v2/checkout_p5_identity.test.mjs。

- P5 第十二段｜单店主微信跨函数模拟（一次性，不可盲目重跑）：手动 node storefront/v2/checkout_p5_identity_live.mjs preflight / deploy / verify / preview / audit。依赖 shelf_private.settings、CloudBase CLI、wx-server-sdk、微信开发者工具原生预览。只新建管理员集合 checkout_p5_identity01、订单事件函数 checkoutP5IdentityOrder 和模拟事件函数 checkoutP5IdentityPay，后者新增 invoke:false，确认其他规则不变。checkout_p5_identity.cjs 用 shelf_caller、订单/优惠及查单模块；本次上下文与登记身份匹配后，仅对固定模拟商品、批次身份摘要、版本、短时请求校验摘要、模拟交易与确认记录进行读写，重入回读原单。checkout_p5_identity_phone.mjs 仅打开本机隔离工程，由店主点「预览」；audit 只读本批并汇总，不输出身份。outputs/checkout_p5_identity01/ 留本机验收包及回执。两小时后停止，不延期、不自动删除、不保存二维码、不提交产物、不触碰线上、旧批、真实商户、资金或业务库。本地测试：node --test storefront/v2/checkout_p5_identity.test.mjs。

- P5 第十一段｜模拟付款人交接与到账确认：本地手动 node --test storefront/v2/checkout_p5_merchant.test.mjs storefront/v2/checkout_p5_provider.test.mjs。checkout_p5_payment.mjs 的 dispatch 经 shelf_caller 校验本次成员、应用及环境；checkout_p5_merchant.mjs 仅在本机私有调用中比对调用人摘要与回读的订单、版本、支付会话和占用，凭锁定的付款人和金额向 checkout_p5_provider.mjs 模拟端发送请求。checkout_p5_wechat.mjs 验签、checkout_p5_reconcile.mjs 核对；checkout_p5_orders.mjs 与订单、券状态及交易去重一同写入内存到账记录，check / status 仅向本人展示脱敏凭据，记录冲突转复核。仅依赖 Node、模拟时钟、临时测试密钥、虚构数据；禁止将摘要当作网络授权、信任前端成功或明文回调、读商户凭据、部署、写经营库或真实收退款。

- P5 第九段修订｜checkout_p5_bridge_live.mjs repair-sdk 是本批一次性修复，禁止盲目重跑。手工触发；仅在原时限、原权限和初版部署包摘要匹配时，以 Windows tar、Node zlib 核对 outputs/checkout_p5_bridge01/pay_sdk/ 两文件，调用 UpdateFunctionCode 仅更新本批模拟 HTTP 函数。兼容 SDK 自动填写的同环境 envName，不作为身份凭证；只读检查两端执行分类与部署包，不记原始日志或下载地址。禁止覆盖本机原件、重设时限、触碰真实支付。

- P5 第九段｜云函数间固定模拟报价：手动 node storefront/v2/checkout_p5_bridge_live.mjs deploy（一次性，不可盲目重跑）、verify；本地 node --test storefront/v2/checkout_p5_bridge.test.mjs。依赖 checkout_p5_bridge.cjs、shelf_private.settings、CloudBase CLI 和 Node 服务端 SDK。只读同环境函数清单、规则、路由及本批详情，部署时仅增加 checkoutP5BridgeOrder、checkoutP5BridgePay 及两条 invoke:false；原窗口两小时硬截止。仅用运行时身份、固定模拟请求及回执，outputs/checkout_p5_bridge01/ 为本地隔离包及核验记录。不得延期、开放客户端或公网、改旧函数、接商户、写业务库、收付款、退款或提交产物。

- P5 第八段｜本机订单与模拟支付服务联调：手动执行 `node --test storefront/v2/checkout_p5_provider.test.mjs`。checkout_p5_provider.mjs 依赖 Node worker_threads、crypto，私有消息端口接收合成商户的签名请求，独立内存保存模拟交易、退款及防重状态；仅测试宿主控制模拟时间与结果。checkout_p5_merchant.mjs、checkout_p5_payment.mjs、checkout_p5_wechat.mjs 检查支付及整单退款原始通知、核对订单与实付，写本地模拟版本状态和待查时间，独立查单后记录结果，矛盾转人工。结束时关闭模拟线程。禁止连接云端或真实商户、暴露测试控制、保存凭据、使用旧批次、部署、实付、修改真实账表或券；不能将模拟原始通知视为已验证的云端明文转发。

- P5 第七段对照 03（一次性，不可盲目重跑）：原窗口内手动执行 `node storefront/v2/checkout_p5_http_live.mjs control-deploy`，核对非匿名默认规则、原拒绝规则与 function_post/ 双文件后，只新建 checkoutP5AccessControl，沿用原截止时间；control-preview 用 CloudBase CLI 核查两端、管理端固定响应，再由微信开发者工具生成 outputs/checkout_p5_http01/phone_control/ 和本机预览图。checkout_p5_http.cjs 的 compare 只在点按时各发一次测试 POST，显示分类、数字码和时间，不记录原始响应。依赖 shelf_private 本机配置、Node；同名测试覆盖对照、重复点击、超时与过期。禁止写权限、改原函数、开网关、触碰数据库、商户或支付，禁止自动延期、清理或提交预览产物。

- P5 第七段真机复核 02：在首批两小时内手动执行 `node storefront/v2/checkout_p5_http_live.mjs preview-diagnostic`，复用本批 start.json、CloudBase CLI、微信开发者工具及 checkout_p5_http.cjs。仅回读规则、函数、路由并对照本批无业务 POST，不走部署路径。输出至同批 phone_diagnostic/ 与私有 preview_diagnostic 图，旧包不覆盖；同名测试覆盖普通 403、专属码、冲突与脱敏。真机仅点按请求，显示北京时间、有限状态码和响应类型，不展示原文、身份或请求标识。不得盲目重跑、续期、改权限、访问真实支付或提交预览产物。

- P5 第七段（限一次，不可盲目重跑）：`storefront/v2/checkout_p5_http_live.mjs` 手动 deploy 新建 checkoutP5AccessTrial，独立管理端只追加该函数 invoke:false、前后核对全部旧规则；verify / preview 只读检查规则、触发器和网关并请求本批固定响应。依赖 Node、shelf_private 本机配置、CloudBase CLI 和微信开发者工具。checkout_p5_http.cjs 仅固定 POST 响应、两小时窗口和手机判读，手机只在手动点击时请求，不写库、不采集身份。outputs/checkout_p5_http01/ 本地隔离存放本批代码、启动时间、验收页及私有预览产物，fix-post 仅为本批 404 兼容修正，function_post/ 仅更新同一截止时间的新函数代码。不提交、不续期、不自动删除。离线：`node --test storefront/v2/checkout_p5_http.test.mjs`。不碰既有函数及规则、真实商户或经营数据，不开公网路由、不上传版本、不收退款。

- P5 第六段：`node --test storefront/v2/checkout_p5_merchant.test.mjs` 仅本机演练商户请求签名、发送前版本检查、支付及整单退款补查。checkout_p5_merchant.mjs 依赖 Node crypto、P5 payment/wechat/reconcile、宿主提供的模拟传输与内存版本存储；只读虚构订单与宿主确认的退款申请，更新合成订单、占用、退款与下次查询时间，recover 由测试手动驱动。禁止将宿主接口暴露给顾客、保存凭据、连接真实网络或重跑云部署；未改线上配置、真实订单、券或账表。

- P5 支付模拟第二批（仅一次，不可盲目重跑）：`storefront/v2/checkout_p5_live.mjs` 使用 payment-build / payment-deploy / payment-verify 与 CloudBase CLI，固定新建 outputs/checkout_p5_live02/、管理员专用 checkout_p5_trial02 和无触发器事件函数 checkoutP5PaymentTrial。checkout_p5_payment_trial.cjs 仅接固定模拟步骤，依赖 P5 payment、wechat、orders、reconcile、调用身份与券规则。预览时预留虚构订单号，每次从私有文档恢复，按版本和限时占用条件写入合成订单、券、查单进度及去重状态；不保存签名、密钥或预支付标识。两小时截止看宿主时钟，场景时钟仅模拟退避与超时。离线：`node --test storefront/v2/checkout_p5_payment_trial.test.mjs`。禁止访问商户、真实交易、其他集合、旧批、客户小程序、库存或账表；不自动延期或删除。

- P5 第四段：`node --test storefront/v2/checkout_p5_payment.test.mjs` 启动本地协议演练，checkout_p5_payment.mjs 依赖 shelf_caller.cjs、checkout_p5_orders.mjs、checkout_p5_wechat.mjs、Node crypto 与模拟传输。仅合成身份、虚构商户及进程内临时测试密钥。dispatch 校验调用主体和订单，预支付按原单重试，原始通知验签解密或转发提示仅排入待查；recover 由测试主动触发，查单验签和核对后更新内存订单与券。禁止把内部方法暴露给顾客、保存密钥/会话、连接真实网关或复用上批云端部署；未修改线上权限、客户包、账表或交易。详见 design/store_checkout_plan.md。

- P5 单批云端模拟（不可盲目重跑）：`storefront/v2/checkout_p5_live.mjs` 的 build / deploy / verify 依赖本机已有的 CloudBase CLI、shelf_private.mjs 环境核对、Node 20 和 wx-server-sdk。仅新建 outputs/checkout_p5_live01/ 白名单包及非敏感回执、管理员专用 checkout_p5_trial01 和事件函数 checkoutP5OrderTrial，写入前固定两小时截止，不自动清理或续期。checkout_p5_cloud.cjs 仅按固定步骤调用 P5 合成订单、模拟查单，单文档版本条件写入订单、券占用、交易号和进度，冲突重读；验收写入仅此测试批次，未接用户、库存、支付、账表或旧批数据。离线入口 `node --test storefront/v2/checkout_p5_cloud.test.mjs`；严禁携带商户配置、上传小程序、连接真实资金或把验收结果当作到账证明。

- P5 订单安全演练：`node --test storefront/v2/checkout_p5_orders.test.mjs storefront/v2/checkout_p5_reconcile.test.mjs`。checkout_p5_orders.mjs 依赖 checkout_unit.js、checkout_coupons.mjs、checkout_p5_reconcile.mjs，仅在本机进程内用合成身份、限额、核准批次、逐张券和模拟商户查单结果核价、锁券、模拟核销与防重。客户端不得提供身份、价格、支付指令或查单结果。无真实收退款、持久化、部署及线上写入；不能作为真实到账或跨实例并发安全证明。后续权限和事务要求见 design/store_checkout_plan.md。

- P5 支付接入前限制：店主授权后手动通过 CloudBase 云函数权限控制，仅为本次微信支付集成新建的 HTTP 函数设置 `invoke: false`，限制适用函数级规则的非管理员客户端调用。非 PG 环境共享规则须先读、仅按目标函数名增加例外、写前复核并回读比对，保留通配和其他函数权限。未改环境级鉴权、系统回调或凭证；配置回读不等于验证所有调用通道，禁止据此开启实付、退款或直接恢复客户端权限。

- P5 离线起步：node --test storefront/v2/checkout_p5_reconcile.test.mjs 使用合成订单与模拟查询，验证 checkout_p5_reconcile.mjs 的支付、关单、退款判断。依赖后续经核验的商户服务端查询通道与可信订单快照；本轮仅返回处理建议，不访问商户、外网、存储、财务、券或生产系统。禁止前端或未经核验的通知直接驱动；未接入真实交易。前置条件和未决事项见 design/store_checkout_plan.md。

- P4 店主帮选双微信模拟已获店主确认。checkout_p4_phone.mjs 组装两类验收包时由 checkout_p4_cart.wxml / wxss 将扫码与选购码说明置于各自按钮内，动态反馈、撤销、手动找货仍在下方。仅本地构建与回归，不变更已部署版本或支付状态。

- P4 帮选双微信复验：storefront/v2/checkout_p4_live.mjs 依赖微信 CLI、CloudBase、名片校验和上批已登记身份；仅只读核对旧批，单次 build / deploy 在 outputs/checkout_p4_live02/ 组装候选包及本机预览，独立 checkoutP4PickTrial 仅限原两微信、两小时，checkout_p4_trial02 只写独立模拟商品选购码、订单与两种试用券状态。仅默认模板指纹匹配可用 template 补传，verify 只读验证入口与匿名拒绝。不得盲目重跑、续期、接真实支付、修改线上或旧批、提交预览与身份材料。

- P4 店主帮选（替代逐单接单，仅本地验证）：node storefront/v2/checkout_p4_phone.mjs 基于 P3 游客工程、sample、checkout_unit 和模拟钱包新建 outputs/checkout_p4_demo_<随机串>/。checkout_p4_page.*、checkout_p4_cloud_page.js 供店主生成、复制、换码、作废及双方查单；checkout_p4_cart.* 在购物车输入或主动粘贴，非空先确认，整车替换仅写当前模拟购物车、勾选及展示缓存。checkout_p4.js 和 checkout_p4_cloud.cjs 按宿主身份核对 30 分钟六位码、单人领取及错误限速；载入不占券，提交时核价锁券，付款仍模拟。checkout_p4_cloud_phone.mjs 仅组装候选包。checkout_p4.test.mjs、checkout_p4_cloud.test.mjs 仅离线验证。原双微信批次不覆盖、不续期；不得直接重跑旧部署、上传游客包、记录选购码到日志、接真实支付、库存、财务或生产数据。

- P4 双微信验收：storefront/v2/checkout_p4_live.mjs 仅用于店主授权的单批独立部署与预览，不可盲目重跑。依赖微信 CLI、CloudBase、原店主名片和身份核验；outputs/checkout_p4_live01/ 只留本机。checkout_p4_access.* 主动申请、店主核对新顾客，checkout_p4_cloud* 和 checkout_p4.js 由 shelf_caller.cjs 核对请求身份，使用固定模拟商品、全店试用券，限时读写 checkout_p4_trial01 的批次状态，处理 15 分钟代选、锁券、模拟付款与双端订单查询。只限 checkoutP4Trial 两小时事件验收；不沿用旧顾客、不真实扣款、不接库存、财务、生产或旧验收数据，禁止私自续期及入库验收材料。

- P4 本机第一段：node storefront/v2/checkout_p4_phone.mjs 基于 P3 游客包、withWorkbench、sample、checkout_unit、模拟钱包及 quote 构建 outputs/checkout_p4_demo_<随机串>/；checkout_p4_page.* 只从模拟购物车和工作台进入，checkout_p4.js 按宿主指定的虚构身份在进程内处理配对、核价、锁券、关单和模拟付款。checkout_p4.test.mjs 离线验证。仅读虚构商品、独立本地模拟券与勾选项，不改个人购物车、生产包、云数据、库存或财务。禁止用演示身份和模拟付款接真实交易、上传、自动清理或作为到账凭证。

- P3 券卡复验：storefront/v2/checkout_coupon_phone.mjs、checkout_coupon_wallet.js、checkout_coupon_page.* 与 checkout_p3_phone.mjs 在验收包和离线包内组装横滑券卡、个人未过期券角标、购物车与复制清单统一抵扣。首页和购物车按本机模拟钱包或原限时店主函数读取，试领仍走原入口，复制仅写剪贴板，禁止核销和支付。checkout_coupons.test.mjs 覆盖勾选、金额及双入口。checkout_p3_live.mjs coupons-cards 依赖微信 CLI、原函数和名片校验，仅新建 outputs/checkout_p3_coupon01/cards/phone 与本机预览；不可盲目重跑，不续期、部署或改云数据。

- P3 第四段本机模拟：店主确认 images 复验通过。storefront/v2/checkout_start.cmd → checkout_desk.*，本机登录后首页管理用 checkout_banners.mjs 自定义商品轮播搜索词，清空恢复原预设，旧验收服务不接受该字段。checkout_coupon_ui.mjs 调用同源 /coupons，checkout_coupon_store.mjs 和 checkout_banner_store.mjs 的版本文件写入 outputs/checkout_p3_coupons/vN.json，仅模拟 A/B 身份、创建/暂停/恢复/展示、试领和查看记录；无真实订单或核销。checkout_coupons.mjs 与离线工程共用分级金额校验、折扣优先、最优两券试算规则。checkout_banners_preview.cmd → checkout_banners_phone.mjs、checkout_coupon_phone.mjs、checkout_coupon_page.* 与 checkout_coupon_wallet.js，将本机轮播和券条款快照放入新游客工程，独立模拟钱包、首页领券/我的券和购物车试算，不复制后台试领记录。测试 checkout_coupons.test.mjs。严禁将本机限领当云端防超发、用模拟金额收款、将输出入库或上传。新云端联调及真机另行确认。

- P3 图片隔离：storefront/v2/checkout_cover.wxml、.wxss 仅定位商品主图，加载时用专属类隐藏，避免编译后全局 wx-image 隐藏店标、轮播。checkout_camera.test.mjs 约束选择器。checkout_p3_live.mjs images 仅依赖原限时服务、微信 CLI 和已核对名片，新建 outputs/checkout_p3_live01/images/phone 与预览；不可盲目重跑，不部署、不覆盖、不续期、不上传正式版。

- P3 首页复验：checkout_p3_live.mjs home 依赖微信 CLI、原 P3 限时函数及名片核验，仅新建 outputs/checkout_p3_live01/home/phone 与本机预览，不可盲目重跑。checkout_p3_phone.mjs 保留 onShow 店标及热词初始化，四张内置图直接引用，云图叠放。checkout_banners_phone.mjs 和 checkout_banners.mjs 统一预设搜索词，checkout_desk.js 显示搜索去向。checkout_p3_live.test.mjs、checkout_banners_phone.test.mjs 覆盖初始化与跳转。未修改正式包、云函数、云端配置或期限。

- P3 独立云端验收（北京时间 2026-12-20 18:23:11 到期）：storefront/v2/checkout_p3_live.mjs deploy、template 已单次执行，禁止盲目重跑。依赖本机微信 CLI、CloudBase、原店主身份、checkout_live.cjs 登录与 shelf_caller.cjs，只部署无触发器 checkoutP3Trial（checkout_p3_live.cjs）。管理员私有 checkoutP3Trial/随机批次/ 下 login/ 存申请回执，images/ 按批放图片，home/ 存当前配置。只初始化内置轮播，读回一致。checkout_p3_desk.cmd 启动本机验收后台，手机确认后才允许发布到本批；checkout_desk.mjs、.js 区分模拟保存与验收发布，checkout_p3_phone.mjs 组装店主预览，首页重新显示时读取云端轮播，异常回退。checkout_p3_live.test.mjs 离线模拟。outputs/checkout_p3_live01/ 仅留本机；不入库、不公开、不续期、不替换正式功能或原预览，不接业务或支付。微信预览有效期独立。店主实机发布回读待验。

- P3 第二段（替代下条的内存限制）：storefront/v2/checkout_start.cmd 启动本机回环后台，checkout_desk.mjs 经登录后用 checkout_banner_store.mjs 读写 outputs/checkout_p3_banners/vN.json，只含四个轮播位与压缩图。独占追加、防旧版本覆盖，损坏回退；测试和旧配对服务默认仍用内存。checkout_banners_preview.cmd → checkout_banners_phone.mjs 手动读取最近有效配置或默认轮播，基于 cameraDemo 新建 outputs/checkout_p3_demo_<随机串>/ 游客快照，按北京时间显示并按预设目标跳转，到店礼沿用原说明。依赖 Node 及原有图片模板。仅供本机开发工具；联系方式为模拟提示，不包含店主名片。不得自动清理、上传、提交产物、接生产或当成实时更新。测试 checkout_banners_phone.test.mjs。

- P3 第一段 · 本机轮播编辑：storefront/v2/checkout_start.cmd → checkout_desk.mjs、.html、.css、.js，依赖 Node、本机回环登录和 checkout_banners.mjs。首页管理可换图、排序、预设入口、北京时间排期、试看，保留到店礼。仅登录后读写进程内模拟配置，有版本冲突校验；停止即失效。不得视为顾客发布或发券，不接业务库。测试 checkout_banners.test.mjs。
- 验收包防回退：checkout_p2_live.mjs 在新建、复用及预览前调用 checkout_identity.mjs，比对指定本机原名片与 share-1.0.1-r5 手机包，核对店标、联系模板、找货页、到店礼；仅在新店主手机包使用已核验名片。缺失则停止，禁止泄露到游客工程、服务端、Git 和日志。checkout_identity.test.mjs 使用虚构名片。仅离线检查，不续期、不重跑历史部署、不发布。

- P2 店主已确认隔离版真机验收通过。五六架 12 个规格、购物车扫码、主图与遮罩复验见 design/store_checkout_plan.md。78 项回归通过。仅提交开发文件、测试与计划，不提交试点数据或打印件。顾客正式码、微信外扫直达实测、全店贴签及发布另行确认。下一阶段 P3 首页与全店优惠券。

- 2026-12-20 店主授权单次 24 小时验收。checkout_p2_live.mjs renew24 outputs/checkout_p2_live02 已执行，禁止重跑。核验原独立 checkoutP2Trial 后复用 live01/cover 手机包及 12 条映射，只写 live02 和该事件函数；checkout_p2_live.cjs 核验店主及起止时间，手机端图片截止同步。云端代码和匿名拒绝均已核验。北京时间 2026-12-21 13:54:36 截止，预览码独立有效；不自动续期、不发布、不提交私有文件。

- P2 主图复验（取代 sheet）：checkout_p2_live.mjs cover outputs/checkout_p2_live01 在原期限内核对既有函数、匿名拒绝和本机试点历史版本，生成独立 cover/phone 与预览，不可盲目重跑。checkout_camera.mjs 注册 checkout_cover 组件，扫码面板恢复与全部商品一致的背景遮罩，保持详情在上。checkout_p2_source.js 在原店主试点授权后按需只读 shelfCustomer 的 quote、detail，校验批次、商品、规格、货号，只取临时展示图，主图或缩略图不可用时显示脚印；不改原定价、库存或购物车数据源，不持久化链接，不重新部署或公开发布。测试入口 checkout_camera.test.mjs。

- P2 详情面板复验：checkout_camera.mjs 的购物车扫码面板复用 spec-sheet 层级，独立透明背景只接收外部点击，checkout_camera.js 阻止背景滚动，checkout_camera.test.mjs 检查层级和操作绑定。手动 checkout_p2_live.mjs sheet outputs/checkout_p2_live01 仅读取旧包、核验原函数与匿名拒绝，在同批 sheet/ 写入前端及本机预览；只用原有 12 个码，不续期、不重部署、不发布、不上传商品图。不要重复运行。

- P2 购物车复验：checkout_camera.js / .mjs 区分相机临时隐藏与卸载，返回后单次加购并展示规格、价格、数量、原生轻提示及撤销。checkout_camera.test.mjs 覆盖两种回调顺序。checkout_p2_live.mjs refresh outputs/checkout_p2_live01 仅核对原函数、复用原手机包及试用码，在 rescan/ 下独立构建并预览，不续期、不重部署、不覆盖、不重复运行或发布。

- P2 独立真机验收：storefront/v2/checkout_p2_live.mjs deploy outputs/checkout_p2_live01 是本次一次性入口，禁止盲目重跑。依赖微信 CLI、CloudBase、P1 既有身份策略、pilot01 核验快照和 checkout_camera。只创建独立 checkoutP2Trial 事件函数（checkout_p2_live.cjs + shelf_caller），店主限定两小时；template 仅限核对新建默认模板后补部署。checkout_p2_source.js 在隔离预览中读取 12 项与解析购物车内普通试用码，print04 可复用。server、phone 和 preview.png 只留本机忽略区；不得公开、入库、写业务库、扣库存、收款、提审或覆盖线上。不是外扫直达小程序码。

- 2026-12-20 P2 规格优先与扫码模拟：checkout_unit.js 只从明确规格读销售包装，已设条售规则优先；checkout_labels.mjs 在单位变化时也标记价签重打。print04 取代 print03，原 pilot01 不变。storefront/v2/checkout_camera.mjs demo02 为已生成的游客工程，重建须换未用过的 demo 加 2–6 位数字；读取 shelf_build、shelf_share 和本地 checkout_camera.js、checkout_scan.js、checkout_unit.js，写入忽略的 outputs/checkout_p2_demo数字/。模拟源独立购物车，扫码按钮触发 wx.scanCode，外扫在 pages/catalog 按规格打开详情，车内扫码才加购，可撤销或手动找货。游客包只识别模拟值；不得将试点映射加入手机包，不上传或接生产。node --test storefront/v2/checkout_camera.test.mjs 测模拟宿主；可仅在当前命令进程设 CHECKOUT_PILOT=pilot01，额外只读既有映射、回执及核准快照，在内存回放 12 个规格。无真实相机、云端联调、发码、支付或库存写入；需另行授权真机验收。

- 2026-12-20 P2 价签：在有 @oai/artifact-tool 的本机工作目录，用 Node 运行 storefront/v2/checkout_print.mjs pilot01 printNN full [四位货号…]。printNN 为未用过的 print 加 2–6 位数字；kw 模式只出货号补贴。手动触发，依赖 checkedHistory、openPilot、原批次 trial.json 和同目录私有 captions.json（按 name、spec 唯一匹配 title、variant，可加 hold 暂停）；PRINT_PYTHON 可指向装有 ReportLab、Pillow 的 Python，checkout_print.py 由入口调用，使用 Windows 微软雅黑。只新建被忽略的 outputs/checkout_p2_printNN/，含内测 PDF、Excel 和检查预览，异常批次不得使用。checkout_print.test.mjs 测换号、补打和冲突。禁止发正式码、写已贴基线、上传打印件、触发云端或支付；微信相机及真实路由未接。

- 2026-12-20 P2 首批离线试点：node storefront/v2/checkout_labels.mjs --check pilot01 复查；--new 仅指定从未用过的 pilot 加 2–6 位数字，非补打入口。checkout_baseline.mjs 的 checkedHistory 只读本机第三版商品批次、回执及在用指针，checkout_labels.mjs 复用 cloud_catalog 选样，--new 只新建被忽略的 outputs/checkout_p2_批次/trial.json。已有试用码从原批次复用，停用和缺批时不猜测；changes 的对照必须来自实际已贴版本。checkout_scan.js 只处理试用场景值与注入的详情查询，调用购物车 applyLine；目前仅由 checkout_scan.test.mjs 在模拟宿主驱动。node --test storefront/v2/checkout*.test.mjs 覆盖映射、换品与重复扫描。无外部写入、支付、库存扣减、印刷或正式发码，禁止把本地映射打进顾客包。

- 2026-12-20 P1 店主确认真机验收通过。checkoutTrial 已校验事件入口及匿名拒绝，Node 16 的 Web Streams 仅在验收函数内补齐。两小时后拒绝新请求，不代表已删除云端资源。未开通永久后台、真实交易或生产发布。

- P1 授权限时联调：storefront/v2/checkout_live.mjs 手动指定新批次部署 checkoutTrial（checkout_live.cjs、wx-server-sdk、原店主校验、模拟订单），微信 CLI 仅预览；desk 模式启动本机后台，CloudBase CLI 仅在管理员私有 checkoutTrial/随机批次/ 写申请读决定，90 秒单次，函数两小时截止。outputs/checkout_p1_live数字/ 本机隔离保留，不入库、不改生产函数、账表或支付，禁止盲目重跑部署。

- 2026-12-20 P1 手机确认候选：手动运行 node --test storefront/v2/checkout_trial.test.mjs。checkout_trial.mjs 复用 shelf_build、shelf_share、checkout_phone 生成内存中的候选项目，以模拟微信上下文调用 checkout_owner 和 shelf_caller 检查唯一店主。checkout_workbench.* 显示登录申请、允许与拒绝；checkout_desk.mjs 的 startDesk(now, pairing) 在此模式禁用终端放行，checkout_desk.js 显示手机操作及失败提示。checkout_pair.mjs 仅单进程测试，读写内存中的短期申请与回执，浏览器会话不进收件箱；不用于部署。无新依赖、账号配置、数据落盘、云端写入或对客行为。真实通道、绑定、部署及预览另批；原启动脚本仍是离线演示。

- 2026-12-20 [P1 本地验收](design/store_checkout_plan.md)：仅手工启动 storefront/v2/checkout_start.cmd 或 node storefront/v2/checkout_desk.mjs，本机回环随机端口，checkout_desk.html/css/js 读现有店标与礼品图、查询模拟订单，启动窗口单次确认，内存会话过期或退出失效。checkout_owner.mjs 仅合成数据，复用 shelf_caller 检查模拟云端身份，未部署。node storefront/v2/checkout_phone.mjs 加一个全新 6–16 位小写字母数字批次名，调用 shelf_build 和 shelf_share，把 checkout_workbench.* 接入模拟购物车，只新建被忽略的 outputs/checkout_p1_批次名/{owner,customer}/ 游客项目。node --test storefront/v2/checkout_owner.test.mjs 验证访问控制、退出与隔离。无需新依赖；不接生产服务、支付、消息、账表或真实登录，不改同步或上传。

- 2026-12-20 [到店自助购物 P0](design/store_checkout_p0.md)：手工运行 `node storefront/v2/checkout_baseline.mjs`，用 Node 标准库和 cloud_catalog/shop_index 只读本机 outputs/xingban_shelf_private/batches/ 的版本 3 清单、回执及 xingban_shelf_candidate/active.json。核对详情、改号、同键换品及五六架试点数量，仅终端汇总；checkout_baseline.test.mjs 用合成商品回归。无文件写入、网络、定时触发、发码、发布或数据库变动。不能据此认定线上版本、实时库存或已开放支付。

- 2026-12-20 [到店自助购物开发计划](design/store_checkout_plan.md)：小程序二期已立项，续做先读 P0 和末尾进度表。店主申办支付；先用五六架试扫码，后验收自选、代选与支付核销。仅计划文档，无运行入口或任务变更，不写业务数据、不接门禁、不部署。旧讨论保留为历史记录。

- 2026-12-19 商品函数依赖修复：原商品任务 storefront/v2/shelf_private.mjs bundle 与 shelf_customer.mjs functionsFor 共用 catalogPackage，在两个商品包的 package.json 直接固定并覆盖 xml2js 间接依赖 sax 为 1.8.1，避免远程安装拉入要求 Node 22 的 2.0.0。仅使用已核准批次；不改变心愿包、运行时、准入或美团导出。中断批次须先比对云端包、回读图及拒绝测试，不得重放或手填成功。验证：shelf_private.test.mjs、shelf_customer.test.mjs。

- 到店礼 r5：storefront/v2/shelf_share.mjs --build/--check 现对应 share-1.0.1-r5/phone/；本地固定赠品，首页轮播点击显示通用插画与每次到店规则，shelf_share.js 仅点复制才写店主微信号，不读取剪贴板、收照片、核销、查库存或自动发布。shelf_share.test.mjs 覆盖弹窗、复制和单页隔离。原海报目录下 shop-v2-visit.html 使用新插画和原官方码排印同名 PDF；不印固定赠品，须上线后实扫再投放。

- 门口查价海报：outputs/petstar_price_20261217/shop-v2-price.html 用本地浏览器排印同名 600×800 mm PDF，PNG 为校样；复用 shelf_share_friends.jpg 与店主提供的 1280 像素官方码，突出“多少钱？”，心愿引导改问进货需求。仅本地保留，旧版不覆盖，印前真机试扫，不改小程序。

- V1.0.1 轮播版：下述 shelf_share.mjs --build/--check 现指向 share-1.0.1-r4/phone/，新增 shelf_share_gift.jpg，首页原轮播首帧触发到店礼说明，取消独立卡片；沿用 r3 联系方式和隐私边界，不自动上传或发布。outputs/petstar_price_20261217/shop-v2.html 仅本机排印 600×800 mm 查价海报，读取同级插画及店主提供的官方小程序码，浏览器输出独立 PDF；线下试扫后再印。

- V1.0.1 到店礼复验：shelf_share.mjs --build/--check 本轮输出及核验 share-1.0.1-r3/phone/，沿用 r2 依赖。shelf_share.js 首页点击展示支架活动规则，明确确认后复用 contact.copyWechat 写剪贴板，照片仅由顾客自行发给店主微信。无拍照、上传、核销、经营数据写入或自动发布；活动变更须更新前端。沿用 shelf_share.test.mjs。

- V1.0.1 朋友圈复验：下述分享构建和核验改用 share-1.0.1-r2/phone/，首包只保留。shelf_share.js 的朋友圈回调只用本地 shelf_share_timeline_400.jpg 的包内副本；单页导航避让，完整显示原好友图。测试核对图像规格和单页配置。仅本机微信工具 preview，不更改线上版本、好友卡片或经营数据。

- V1.0.1 本地构建：node storefront/v2/shelf_share.mjs --build 从原顾客版模板、已核准联系人和压缩插画生成独立 outputs/xingban_shelf_candidate/share-1.0.1/phone/，不覆盖；--check 逐文件校验；node --test storefront/v2/shelf_share.test.mjs 模拟五页分享和商品落地。好友和群聊分享店铺或当前规格，朋友圈仅公开标题、方图及可选商品标识，单页模式只展示静态门店信息。无匿名云端读取、不带顾客信息、不写经营数据、不触发上传/提审/发布。原包、同步和云函数不变。
- 线下物料：outputs/petstar_price_20261217/proof.html 使用既有插画和店主提供的正式公开小程序码本地打印，price-*-v101.pdf 分别为门口海报、扫码牌和查价贴，保留原校样、不上传码图、不覆盖、不自动清理，须真机试扫后送印。

- 分享封面校样：以 storefront/miniprogram/brand.png 为角色参考，手动生成至 outputs/petstar_share_friends.png、petstar_share_timeline.png，文案及提示词见 outputs/petstar_share_prompts.txt。仅本机校样，不含小程序码、不接入或发布、不触发同步。

- 第二阶段本机试排：outputs/petstar_price_20261217/proof.html 使用同目录 mascot.png 及原校样版式，浏览器选择正方形正式码仅作内存预览，1024 像素起允许按钮打印所选尺寸，本地手动保存 PDF。不得上传码图、使用体验码或未经试扫送印；不改线上版本。

- 2026-12-18 美团下载任务列表默认折叠。work/meituan_inventory_export.mjs 供原定时、授权手动及日结导出，在获取下载历史和跟踪阶段仅对已识别的折叠标题展开，提交前须连续两次非空且任务一致；work/check_meituan_export.py 的 history_rows 同步适配只读复核。依赖原绑定浏览器，保留门店、唯一任务、下载及商品校验，不改导出权限、次数、锁、历史文件或账表，不自动重提失败批次。回归 work/test_meituan_export_evidence.mjs。

- 2026-12-18 店主允许修复并恢复原商品同步及提醒。原 Petstar-CloudBase-Shelf → storefront/v2/shelf_private.mjs --watch 每 60 秒核对原 D 盘候选，outputs/xingban_shelf_private/watch.json 仅记心跳、阶段、批次时间、最近异常；暂时读取失败可重查，发现上传或函数暂存但无回执时停止写入等人工核对，禁止盲目重传。原 Petstar-CloudBase-Wishes 内 shelf_customer_sync.mjs follow 对照心跳、本机核准时间及 active.json，异常与恢复经原店主私信去重；本机完成不等于顾客端完成。只跟进已核准批次、原云函数和准入，不重导美团、不改任务定义、权限、前端及财务。回归：shelf_private.test.mjs、shelf_customer.test.mjs。

- 2026-12-18 心愿告警区分巡检不可用与单条转交未确认。storefront/v2/shelf_wish_queue.mjs --watch 读取原云端目录，原 status.json 仅增最近失败时间、阶段和告警类型；首次巡检失败按原 60 秒重查，连续失败才私信，转交失败或运行时缺失立即告警。仅通知成功的故障发恢复提醒。不改云端、表格、任务定义或重放。回归测试 shelf_customer.test.mjs，进程重新加载后生效。

- 2026-12-18 后台与优惠券讨论记录见 design/mini_store_tasks.md，已暂停，仅文档，无运行入口、数据写入或部署。

## 2026-12-17 顾客版真机通过 · 提审前核对

- 店主确认顾客版验收通过。只读检查公众平台账号设置、服务类目和版本管理，核对 `storefront/v2/shelf_review.mjs` 及心愿输入、转交范围，记录见 `design/mini_store_tasks.md` 最新交接。备案、认证及现有类目已通过；隐私指引明细、用户生成内容声明与备案展示待核。未接受协议、改配置、上传、提审、发布或新增真实留言。

## 2026-12-17 顾客入口切换准备

- 切换记录：两函数已部署、入口回读和匿名拒绝通过，私有存储探针已验证。原心愿任务重启后两项状态正常。测试 `storefront/v2/shelf_limit.test.mjs` 仅合成样本，覆盖并发、跨日、回执隔离、限流交互和自动换批模式。提审前另按 `design/mini_store_tasks.md` 复验，尚未上传小程序版本、提审或发布。

- `storefront/v2/shelf_customer_sync.mjs --promote` 仅经店主授权手动一次：核验当前批次、两份函数及私有存储后，在原环境先部署 shelfWish 再部署 shelfCustomer。由 shelf_customer.mjs 生成分离包、shelf_private.mjs 限定部署目标。仅接受本小程序有效微信身份，禁止匿名、跨应用、客户端自报身份及公网触发。outputs/xingban_shelf_candidate/ 下留本地切换记录、回退依据及 active.json，不得盲目重跑。自动 follow 仅根据已核验商品批次沿用原访问模式，绝不自行升级准入。原心愿任务需重启加载；任务定义、飞书路径和原商品导出不变。
- `storefront/v2/shelf_limit.cjs` 为顾客心愿提交前检查，使用云函数运行身份与原私有存储 shelfLimits/v1/ 条件写入，不新增数据库、密钥或授权。滚动 60 秒两条、北京时间自然日十条，回执查询不计，重试复用名额；异常不放行。独立固定探针不写入心愿或通知店主。手机保留被限流文本。离线核对、云端预检、真实微信验收分开记录，不以部署代替提审或发布。

## 2026-12-17 提审准备（覆盖下方待验收状态）

- 店主反馈第二个微信的完整验收正常。正式核对清单及审核备注草案见 `design/mini_store_tasks.md`。客测通过不代表正式入口已放行。
- `node storefront/v2/shelf_review.mjs` 为提审前手动离线检查。读取本地 active.json、商品回执、原名片、已核验的限时验收目录和两份函数配置，按文件比对手机工程，仅输出统计与阻塞项。退出码 2 表示候选一致但仍有成员限制，1 表示无法核对，不得作为上线依据。测试见 `storefront/v2/shelf_customer.test.mjs`。不输出身份、密钥、联系方式、顾客信息；不改文件或访问策略、不上传、不发消息。另用原 `shelf_wish_queue.mjs --check` 联网预检，不能只凭本地配置断言已开放。

## 2026-12-17 非店主微信验收 · 单人限时

- 已核对唯一申请与店主回传编号，完成本次部署，勿重跑。已验证 668 张商品卡、五页预览构建、源码指纹、无触发器和匿名拒绝。北京时间 2026-12-17 19:11:38 截止，仅限本次单一受邀身份；真实扫码、报价及心愿实收待验收。

- `storefront/v2/shelf_guest.mjs --approve` 仅读标准输入中的店主确认编号，核对原登记函数、私有云存储和本批唯一非店主申请后，使用已核准的商品批次及联系方式，在原登记批次下生成隔离的 acceptance/phone 与 acceptance/server。仅部署 shelfGuest 替换登记入口，回读源码、触发器和匿名拒绝；不可盲目重跑。验收入口仅本机微信工具 preview，禁止上传父目录、记录身份信息或发布。
- `storefront/v2/shelf_guest_shop.cjs` 在两小时内仅允许核准微信搜索、查看详情、核价和主动提交或查询本人心愿。复用既有商品只读投影、签图及真实心愿队列，飞书仍由原任务去重补送。到期拒绝，不变更原店主函数、同步任务或经营数据。测试见 `shelf_guest.test.mjs`，不发真实消息。

## 2026-12-17 第二个微信受限验收 · 登记阶段

- `storefront/v2/shelf_guest.mjs` 仅手动执行，复用 shelf_private 的环境、管理员存储检查和微信工具；`--register` 仅在 shelfGuest 不存在时创建独立登记事件函数，禁止盲重跑。`shelf_guest.cjs` 核对微信请求及应用，仅在两小时窗口内主动点击登记时向管理员私有的 shelfGuests/v1/ 对应批次写身份摘要和时间。重复点击不增加第二条记录；不取原始身份入库，不读取商品、财务或心愿。生成目录、保留和禁止事项见 storefront/AGENTS.md。
- 手机登记项目仅本机预览，店主不能自证为第二人。扫码不等于放行，需店主确认再核对本批次唯一有效登记。禁止自动批准、扩大为全员、修改店主现有入口、提交审核或发布。
- 本批登记函数已核对源码、事件类型、无触发器和匿名拒绝。微信工具可能先生成空模板，不能以退出码判成功。已部署，不重跑。`node storefront/v2/shelf_guest.mjs --inspect` 只读核对私有存储、函数指纹、批次时限及唯一非店主申请，不显示身份、不放行。`shelf_guest.test.mjs` 用替身核验拒绝、隔离和重复登记。

## 2026-12-17 心愿转交任务运行环境修复

- `Petstar-CloudBase-Wishes` 登录启动及手动重启均走 `storefront/v2/shelf_wish_queue.mjs --watch`。与 `--check` 共用 PowerShell 7 预检：优先系统安装，其次当前用户或本机 D 盘的已有运行时。仅调整任务进程搜索路径，不修改 Windows 配置、经营端源码或计划任务定义。不可用时保留云端队列并通知店主，恢复后重新核对。
- 仍由原经营端按编号去重，写「顾客心愿」、发送固定店主私信、回读状态并确认云端回执；不手工重放或改账，不记录客户留言。`storefront/v2/shelf_customer.test.mjs` 使用模拟运行时与模拟队列验证，无真实投递。
- 15:46 重启现有任务后，已自动补送当日 15:34:42 真机心愿，原表唯一记录、公式校验、私信及云端回执均核验通过。下次 Windows 登录自启仍待实际复核。
- 本轮交接见 `design/mini_store_tasks.md`：实际手机包 5 页、mini/ 下 28 个文件与构建及核准联系方式一致。非店主访问仅在本地模拟，尚未增加测试身份。

## 2026-12-17 指定成员云端部署与心愿自动补送（覆盖下方候选阶段限制）

- 仅绑定的星伴环境、店主微信，已部署 shelfCustomer/shelfWish，事件入口均已核对源码、无触发器、无微信身份拒绝；存储仅管理员可读写。shelf_customer.mjs 复核原有门店联系方式并仅复制到手机项目，按店主确认后续可继续用于顾客版。首页、分类及详情不显示库存时间；购物车全选上方取同次 quote 的服务器更新时间，空车、核价失败不冒用本机时间。手机工程取 outputs/xingban_shelf_candidate/active.json 的 phone 所指批次下 phone/，仅开发者工具 preview。禁止上传含 server 的上级目录、进 Git、公开或提审。
- 入口 storefront/v2/shelf_customer_sync.mjs --check 只读核对；--install 仅首次授权部署，已执行，不可盲目重跑。shelf_private.mjs 的 deployMember 限定目标、成员与微信 CLI；新建默认模板只在指纹完全一致时补传，验收前不提交留言。按批保存 attempt-<批次时间>.json、源码摘要和 active.json；异常有尝试标记须人工核对。--follow 为内部循环，60 秒检查一次已验收的原私测成功回执，仅新批次复核存储、图集、清单及旧入口后更新 shelfCustomer，禁止倒退、重导美团、改原任务、覆盖其他函数或扩权。monitor.json 留无正文状态。
- 已安装并启动 Petstar-CloudBase-Wishes，当前用户 Windows 登录后延迟 45 秒，经 run_shelf_wishes.vbs 启动 shelf_wish_queue.mjs --watch，商品跟随与心愿补送并行。新队列为空时已验证运行状态，不重放历史。电脑离线时只在云端暂存，依赖本机 CloudBase、飞书登录和经营端版本一致才补送；授权失效需恢复登录。异常或恢复发固定店主，提醒失败留状态。尚需微信真机新提交、下一真实新批次和下次 Windows 登录复核。

## 2026-12-17 上线准备 · 仅本地候选，未启用

- 店主选择云端先存，电脑登录后补送原「顾客心愿」及固定店主私信，不迁移财务工作簿或飞书授权。node storefront/v2/shelf_customer.mjs --prepare 只读当前已核准的版 3 私测回执、清单和图片索引，30 小时外停止。生成 outputs/xingban_shelf_candidate/<时间戳-随机串>/phone/ 与 server/，默认限店主、不带私人名片，保留库存时间，移除内测和调试文案。不得将 server/ 或整个目录作为手机项目上传。未替换原商品同步；顾客商品入口尚未接入后续自动换批，启用前须核对最新批次。
- shelf_caller.cjs 用微信调用上下文和 SDK 双核验，准入模式来自服务端包；shelf_customer.cjs 复用 shelf_reader.mjs，仅列表、详情、报价和已核图签名，存储仍需仅管理员读写。members 只允许指定身份摘要，customers 是待确认对客模式，只在本机模拟测试，客户端参数不能切换。禁止匿名、HTTP 入口、订单库存写入、前端持有服务端清单或飞书配置。
- shelf_customer_wish.js 连接独立事件函数 shelfWish；shelf_wish_queue.cjs 使用 need_guard 校验，私有存储 shelfWishes/v1/incoming/ 暂存按提交者、请求号和内容生成的编号、请求摘要、时间和正文；仅本人可查对应 confirmed/ 回执，不返回正文、列表或原始身份。暂存不代表飞书双送。无自动删除，保留期限和公开前防滥用策略待确认。
- node storefront/v2/shelf_wish_queue.mjs --check 仅在新函数部署后核验来源、无触发器、无身份拒绝、私有权限以及 D 盘经营端代码一致性；--watch 真实投递仅在另行授权后运行。agent/configure_shelf_wishes.ps1 无参数本地预检，-Install 额外检查云端并首次注册 Petstar-CloudBase-Wishes；agent/run_shelf_wishes.vbs 登录后隐藏启动。每轮结束后正常等 20 秒，异常等 60 秒；每 5 分钟重新检查。通过原 store_bridge.deliverOnce、wish_sheet.ps1 事务和公式校验、固定机器人私信及本机去重回执确认；回执不明不得盲发。异常和恢复经 notify_storefront_owner 发送，outputs/xingban_shelf_wish_queue/ 仅保存无正文状态和回执。不得读旧试验队列、改密钥、调度、计费、公开或盲目重放。
- 验证：node --test storefront/v2/shelf*.test.mjs storefront/v2/mini.test.mjs storefront/v2/store_bridge.test.mjs agent/wish_receiver.test.mjs；shelf_customer.test.mjs 模拟多身份、积压补送、越权、重试和告警。新云函数部署、任务安装、非店主真机、真实持续双送、提审发布均未执行。

## 2026-12-17 新版心愿单 · 第二次独立真机验收

- 店主授权更新 xingban-pet 的 shelfWishTrial 和单条真机预览。storefront/miniprogram/pages/wish.js 示例改为「例如：能进些无香、好铲的豆腐猫砂吗？我想要XX品牌的猫粮/狗粮」，mini.test.mjs 核对原文；shelf_build.mjs 仅维持旧只读包的字节校验。默认货架不切换。
- 仅显式授权后运行 node storefront/v2/shelf_wish_prepare.mjs --next：核对上一批 delivery.lock 对应的经营端私信确认、绑定身份、线上入口与无触发器、私有存储权限。生成独立一小时批次，仅部署该批 server/functions/shelfWishTrial/，核验后单独启动 --await-one，再用微信工具 preview 该批 phone/。本机预览入口只留在 Git 忽略区 outputs/xingban_shelf_wish/ 下，与手机包隔离。第二批已完成：店主手机提交，顾客心愿第 5 行编号与内容各唯一、公式正常，私信回执及店主实收均确认，单次接收程序已退出。限时入口不等同于持续服务，未验证手机端最终弹窗。禁止重放旧批、自动续开、发布、改计费或提交私有文件。

## 2026-12-17 手机心愿补送及提交反馈（独立包，未公开发布）

- 本次手机提交已在私有存储中核实。原接收器拒绝 CloudBase 返回的 storage.tcloudbase.com 下属节点，12:28 在加锁写表前停止。shelf_wish_receive.mjs 仅接受绑定 CLI 返回的 HTTPS 下载地址，新增单层节点和精确对象路径校验，禁止重定向，回读验证摘要。原批次只补送一次；顾客心愿第 4 行同编号同内容唯一、公式正常、固定店主私信已实收。禁止重放。店主截图显示小程序备案已完成，不代表审核发布或开放访问。
- 下次独立验收版本（未更新已扫码旧包）：storefront/miniprogram/pages/wish.js 精简示例，提交即反馈，6 秒未确认释放等待、保留内容，区分排队、双回执成功和失败，沿用联系店主入口。v2/shelf_build.mjs 保留冻结只读包的原示例和文件校验，不影响商品任务。v2/shelf_wish_phone.mjs 与 shelf_wish_trial.cjs 增加限次状态查询，仅当前批次的已授权店主可查。v2/shelf_wish_receive.mjs 将等待间隔改为 10 秒，阶段报错不记原文；仅锁定本条后在批次 receipt/ 及私有 shelfWishReceipts/<批次>/ 写入编号、批次、结果，不含正文；仅表格与私信均核实才写成功。不得因手机回执失败重发。另行确认新验收批次和更新函数，勿复用旧码。验证入口：mini.test.mjs、shelf_wish_trial.test.mjs、shelf*.test.mjs、store_bridge.test.mjs、agent/wish_receiver.test.mjs。

## 2026-12-17 顾客心愿 · 单次手机私测（覆盖上轮只读限制，仅限独立包）

- 手动入口 node storefront/v2/shelf_wish_prepare.mjs。shelf_private.mjs 仅导出既有项目、CLI、私有存储检查；shelf_wish_phone.mjs 从原五页包生成独立 phone/，仅接通心愿页，绑定单批次。outputs/xingban_shelf_wish/<批次>/server/functions/shelfWishTrial/ 与 phone/ 隔离；前者仅供微信函数部署，后者只作店主微信 preview，禁止提交、整体上传、自动清理或发布。非首次部署须核实现有函数，不得盲目重跑。
- shelf_wish_trial.cjs：独立事件函数，wx-server-sdk、原 need_guard、请求身份和店主摘要双核验。仅接收指定批次一小时内的手动心愿，不返回正文；写仅管理员可读写的云存储 shelfWishTrial/<批次>/ 下按内容去重的编号、时间和正文。到期拒收，非自动删除；验收后另确认清理。不得接 HTTP、触发器或改变商品、授权、计费。部署后须核对真实入口、触发器、无身份拒绝，不能只依据 CLI 成功。
- 电脑端 node storefront/v2/shelf_wish_receive.mjs --check <批次> 只读；--await-one <批次> 限时每轮间隔 10 秒等待当前白名单手机主动提交的一条，收到后投递即停，超时退出；若等待已结束且确认未投递，才可人工 --deliver <批次>，限一条，核对签名下载路径、内容摘要与时间，在本机内存转交原经营项目 store_bridge.deliverOnce，使用 agent/state 原去重回执。只写顾客心愿、固定店主私信及上文所述验收回执；本机 delivery.lock 仅记指纹，异常必须核验，不自动重放。验收需另核对飞书表和店主实收；不得运行旧队列、常驻接收或改计划任务。离线测试 shelf_wish_trial.test.mjs、store_bridge.test.mjs、shelf_private.test.mjs、agent/wish_receiver.test.mjs。

## 2026-12-17 顾客心愿 · 后台真实双送单次验收

- 仅限店主本次明确授权的一条真实心愿，已核对绑定店主、工作簿和重复记录，经 storefront/v2/store_bridge.mjs 的 deliverOnce、agent/wish_receiver.mjs、agent/wish_sheet.ps1 和固定店主私信入口完成写表及通知。已核验「顾客心愿」同编号、同内容唯一、状态已发送、公式通过，私信回执已确认。正文和身份不登记入库。不得据此重复发送或开启常驻接收。
- 验收只覆盖后台，不含手机提交、HTTPS 入口或公开访问。默认内测包、自动同步与云端权限不变；下文的模拟测试仍禁止连接真实飞书。

## 2026-12-17 小程序门口查价物料定稿

- design/petstar-print/README.md 登记 price-poster、price-sign、price-label 三套无实际码的 PDF 校样及同源 PNG。门口引流海报文案更新为「主粮零食·猫砂·玩具·窝垫·出行」「600+ 款宠物用品，手机随心逛」。下述本地 HTML 与插画仅用于排版，使用浏览器按尺寸输出后逐页渲染核对，不提交本机预览包。正式发布后再换码、核对款数和实地试扫，不改小程序或自动同步，不发真实心愿。

## 2026-12-17 稳定版之后 · 心愿接收联调与门口引流初稿

- 稳定版 34c5ad7。storefront/v2/shelf_wish_candidate.mjs 的 wishCandidate 只在显式构建时组合五页私测前端与固定 HTTPS 心愿入口，不受扫码参数控制；常规预览及 --watch 仍只读。仅手动提交编号和文本给 /api/wishes，不带账号、商品库或购物车。202 表示排队，200 须核实同编号保存和通知均完成。store_bridge.test.mjs 使用本机回环服务、临时合成队列与替身验证，禁止改成真实写表或私信。正式域名、访问保护、授权和真实送达待单独验收，不改部署。
- outputs/petstar_price_20261217/ 仅作门口物料本地校样，mascot.png 为参考原标制作的独立插画，index.html 为海报、异形扫码牌、货架贴模板，英文短名 PNG 为预览，prompt.txt 登记插画提示。未定稿，不入正式印刷目录，不自动清理。不含实际码、不对外发布；待正式上线放码并在门店试扫。

## 2026-12-17 星伴私测版 3 · 商标下圆角

- storefront/miniprogram/app.wxss 与已核对同源的 outputs/xingban_shelf_logo/mini/app.wxss 同步修改 .brand-logo：五页共用顶栏显示时仅下方两角 8px 圆角，沿用原 PNG、色值与布局。shelf_private.mjs --mini 2026-12-17 回读核对；不改变自动任务、云端准入、心愿提交状态或其他交互，不提审、不发布。

## 2026-12-17 星伴私测版 3 · 顶栏商标真机兼容修复

- storefront/miniprogram/contact.wxml、app.wxss：五页显示时由共用顶栏直接等比展示包内 brand.png（原 v2/sign.webp 的 125,33 起 680×415 展示区，打包为 204×125），无远端请求、整图解码或运行时裁切，不改版式与业务。storefront/v2/shelf_build.mjs 仅携带独立商标；shelf.test.mjs 检查路径、格式、尺寸和五页引用。
- storefront/v2/shelf_private.mjs --mini 2026-12-17：使用下述原版 3 回执与名片核对，仅生成并回读 outputs/xingban_shelf_logo/（取代下述 brand 目录作为核对目标，旧包保留）；原 --watch 加载新路径，配置与频率不变。仅微信私测预览，不改云权限、商品或数据库，不提交私有包、不对外发布。

## 2026-12-17 星伴私测版 3 · 共用店招与选购提示（更新前端目录）

- storefront/miniprogram/app.json、app.js、contact.js/wxml、app.wxss 和 pages/ 五页：显示或窗口变化时按状态栏及微信胶囊位置排版左侧猫狗标与店名，搜索栏、分类和规格面板避让。首页、全部商品共用九个默认推荐词，仍以本机去重历史优先、单行截断；非用户搜索统计。店内找货保留标题描边，其余说明减重，预计总价移至结算区。心愿示例为占位文字，私测仍只读，不增加提交或采集。
- storefront/v2/shelf_build.mjs 将原店招 sign.webp 随包提供；shelf_private.mjs --mini 2026-12-17 仅核对已验收候选、同版成功回执、原项目与名片，在 Git 忽略区 outputs/xingban_shelf_brand/ 生成并回读微信私测项目，拒绝覆盖不同文件。微信开发者工具仅 preview，预览入口仅本机保存；原包保留。原 --watch 沿用新版项目核对，任务配置、同步频率、云函数及权限不变。禁止提交私有包、公开发布或借预览重跑部署。回归入口：storefront/v2/mini.test.mjs、shelf*.test.mjs。

## 2026-12-17 星伴私测版 3 · 店内找货与限购（覆盖旧四页及余量分档约定）

- storefront/miniprogram/app.json、custom-tab-bar、pages/guide、contact、app.wxss：五页导航中间为「店内找货」，从首页或购物车进入，原海报货位图支持双指缩放，沿用首页门店导航与联系方式，不新增公开入口。pages/home、catalog 将主动搜索、选择关键词及打开搜索结果的搜索词交给 app.js，本机按购物车环境键加 :search 去重持久化，不设有效期，不建立云端历史。两页单行标签、价格与加购按钮并排。
- app.js、basket.js、pages/cart：同批实际库存限制加购，短缺、下架行取消勾选且排除合计，恢复后手动重选，断网不作缺货处理。勾选按规格 ID、局部更新，分组仅改变展示。购物车末件/起购量移除与整车清空需弹窗确认，仅修改本机清单、勾选及展示快照；清空作废在途操作，不清搜索历史，不改美团。
- storefront/v2/shelf_private.mjs、shelf_private.cjs、shelf_reader.mjs、shelf_source.js：版 3 沿用 D 盘已核批次，原白名单私有函数列表、详情和 quote 按规格返回真实库存用于校验，界面不标注准确余量。库存非实时，不新增美团导出或计时器。旧回执仅允许显式指定最新同日批次升级，--watch 不重放；--prepare、--deploy、--verify 和自启入口同下。前端项目 outputs/xingban_shelf_store/ 单独生成，保留旧包及 private/batches 回执，禁止上传目录、提审、公开发布或改权限。回归：storefront/v2/mini.test.mjs 与 shelf*.test.mjs，含 39 规格反复分组、勾选与异步核价。

## 2026-12-16 星伴私测版 2 · 进店怎么找货

- 店主确认的交互调整优先于下方旧前端冻结说明。storefront/miniprogram/contact.{js,wxml}、app.wxss 和 pages/home、cart 使用同一份可缩放店内图；购物车用 basket.js 的 byShelf 只对展示及已勾选清单排序，未知货架置后。app.js 保存本机数量、勾选和展示快照，不持久化云图签名。加减按分重算，连续操作停止 320ms 后、进入购物车和复制前走同版本批量核价，过期响应丢弃，断网或清单有变不自动复制。
- pages/catalog、wish 和 storefront/v2/shelf_source.js：规格先展示已核对的列表信息，图集异步补齐；版本变更失效，内存缓存 60 秒。缺货只预填心愿或打开原名片，禁止代发、支付。库存时间取候选请求时间（非实时）；shelf_private.mjs 仅投影 0、1～3 及较高库存是否够起购，shelf_private.cjs、shelf_reader.mjs 限原白名单，增加最多 100 项的只读 quote，不返回全量库存、成本、订单或身份。
- 本工作树 node storefront/v2/shelf_private.mjs --prepare / --deploy / --verify 后接已核日期；先准备、再私测部署、再核验。沿用原 D 盘候选、私有存储和回执，原批次仅允许显式同日一次版 2 升级，--watch 不重放。shelf_build.mjs 打包；outputs/xingban_shelf_guide/ 为独立微信预览项目，名片须与原预览和业务副本一致，勿整目录上传。原微信内测包保留；不改计划配置、同步频率或云权限，不提审、不公开。回归：storefront/v2/mini.test.mjs、shelf*.test.mjs。

## 2026-12-16 星伴内测登录自启（优先于下方手动启动说明）

- 店主授权。Windows 任务 Petstar-CloudBase-Shelf 仅当前用户交互登录后延迟 45 秒，普通权限、隐藏运行，可用电池，无运行时限，重复启动忽略，异常退出每隔 5 分钟最多再尝试 6 次。agent/configure_shelf_private.ps1 无参数只预检，-Install 首次注册（不覆盖），用 Start-ScheduledTask -TaskName Petstar-CloudBase-Shelf 单独启动验收。不要另起手工进程。
- 入口 agent/run_shelf_private.vbs → D 盘 Node 运行本工作树 storefront/v2/shelf_private.mjs --watch，沿用原单实例和 60 秒检查、CloudBase CLI 与微信工具授权及既有私有回执。启动器退出码 2 为入口缺失、3 为已有进程、4 为缺回执且发现上传或函数暂存痕迹；先核查，不得盲目重传。任务依赖当前工作树、私测输出和 D 盘业务目录，迁移前须另行核实路径。
- 2026-12-16 已注册并直接启动任务验收。检查任务 Running、唯一观察进程及最新私有 receipt.json；运行不代表有新批次或云端授权永久有效。关机、休眠、注销期间不轮询。无新增导出、经营写入或公开发布，不改原任务和云权限。

## 2026-12-16 启用星伴内测观察进程

- 店主已授权自动同步。先用 storefront/v2/shelf_private.mjs --prepare / --deploy / --verify 2026-12-16 核验 668 张卡、821 个展示规格、3637 张复用图，随后在本机店主会话隐藏运行单实例 node storefront/v2/shelf_private.mjs --watch。每轮间隔 60 秒，依赖 D 盘已核准商品指针、原店主权限、微信工具和 CloudBase CLI；仅更新 xingban-pet 的私有图与 shelfPrivate 事件函数。无触发器、无身份拒绝，不改小程序交互、不新增系统任务、不公开发布。
- 核验以 outputs/xingban_shelf_private/batches/ 对应 receipt.json 和进程为准。重启、退出登录、凭据失效或同步报错后先确认进程、上传标记、私测批次及云端实际状态，禁止盲目重传或并发启动。同步业务库 store_bridge.mjs 和 store_bridge.test.mjs 的手动恢复判定以保持源码一致；本工作树不运行旧桥，也不代发告警。

## 2026-12-16 星伴真实货架（仅店主内测）

- storefront/v2/shelf_private.cjs：在每次 shelfPrivate 事件中独立匹配运行时 context.environment 的微信身份、SDK 上下文及已绑定的店主摘要。缺失、无效或不一致一律拒绝，不从客户端或进程缓存补身份；通过后才读清单、签临时图片。离线测试覆盖同实例先合法读取再无身份访问，不记录身份或临时链接。仅更新该内测函数，不改客户端和模拟函数。
- 12 月 15 日核准批次已私有部署，未提审或发布。首轮微信工具返回成功但实际为空模板，已仅对 shelfPrivate 更新核准代码。storefront/v2/shelf_private.mjs --deploy 写回执前检查 Active 事件函数、入口源码、无触发器、无微信身份明确拒绝；--verify YYYY-MM-DD 可单独复核已部署批次、本机投影、存储权限与上述函数检查。依赖已授权 CloudBase CLI，会发一次无身份只读调用，不发布、不改权限、不替代店主真机验收。若校验失败，须检查云端实际代码和批次后再处理，禁止盲目重传。
- 店主授权将星伴空云存储锁定为 ADMINONLY，已通过 CloudBase CLI 回读。storefront/v2/shelf_private.mjs 的 privateAccess 同时识别原双拒绝规则与 CLI 返回的 ADMINONLY 空规则预设，其他预设或冲突字段禁止部署。shelf_private.test.mjs 用合成回执回归。部署命令只检查权限，不自动切换、不开放客户端直读。
- 同步业务侧 storefront/v2/store_bridge.mjs 与 store_bridge.test.mjs，保证 shelf_private 的源码一致性检查。常驻商城监测仍由业务工作区运行，以本机每日回执及店主飞书私信回执为准；失败保留告警状态下轮重试，不改变计划任务。内测端只调用 candidate，不启动桥、不发送消息、不发起美团导出。

- 手动入口 node storefront/v2/shelf_private.mjs --prepare YYYY-MM-DD 只建本机白名单包并回读；--deploy YYYY-MM-DD 才会校验云环境、存储规则、增量上传私有图、下载逐图校验、部署 shelfPrivate。仅首批可明确选择 48 小时以内的历史私测日期。中断后先核实上传标记、云端实际状态与回执，不得盲目重传、重部署。--watch 限首批核验后单实例，每 60 秒查询本机已核准指针，拒绝倒退及超过 30 小时的新数据，异常停止待查；退出或电脑休眠不再更新。不是系统计划任务。登录及私有权限未核实前不能启用。
- 2026-12-16 本机验收：当日全店核对失败，最近已核准为 12 月 15 日，668 张商品卡、821 个规格、3637 张去重图。仅为内测批次，不代表当日库存；未上线。回归增加 storefront/v2/shelf_private.test.mjs，模拟权限拒绝、签名、图片、批次及时效，不等于云端验收。

- 店主授权从 02:30 或手动商城同步已核准的 owner_checked 指针读取。独立工作树 storefront/v2/shelf_private.mjs 通过 D 盘业务项目的 store_bridge.candidate / prepareTransfer 校验证据、单价、货号和图集；不发起美团导出，不触碰经营表、原站和旧同步。内测初次可明确指定上次通过日期做带日期的历史展示，不能当作实时库存；后续自动只采纳更新且未过期的已核批次。
- 仅本机 Git 忽略区 outputs/xingban_shelf_private/。Node 24，微信开发者工具、CloudBase CLI 独立授权。沿用 shelfTrial 核验过的店主摘要，仅私有 shelfPrivate 事件函数读取服务端商品清单和私有展示图；客户端不含清单、精确库存、后台配置和成员信息。原四页和私人名片限同一店主预览，不改交互、不接心愿写入。禁开公网、扩大权限、调整付费、提交审核或发布。

## 2026-12-16 恢复前端验收版（覆盖下方三页构建说明）

- 店主随后授权本次真机联系功能预览：仅从 12 月 15 日名片原包复制 owner.js 和 owner.png 到 outputs/xingban_shelf_cloud/mini/，由微信开发者工具对该项目手动 preview，预览入口独立留在本机忽略区 outputs/。仅店主私测，不写入源码或云函数，不增加可访问账号，不提审、不发布，禁止自动重跑或外传。

- 店主指定恢复 2570630。storefront/miniprogram 是四页交互基准；storefront/v2/shelf_build.mjs 和 shelf_trial.mjs 只适配只读数据源、缓存和内测提示，保留首页、全部商品、购物车、心愿单。原购物车按加购顺序和勾选项核价、复制，未接通的心愿只读，不写飞书。保留版本一致性检查，禁止借切换后端重新设计交互。
- 本轮仅同步本地 outputs/xingban_shelf_cloud/mini 和 outputs/xingban_shelf_preview/mini。校验用 node --test storefront/v2/mini.test.mjs storefront/v2/shelf.test.mjs storefront/v2/shelf_trial.test.mjs；已有包禁止盲目覆盖，不重部署云函数、不上传真实资料或发布。私人联系方式仍以原授权范围为限。

## 2026-12-16 星伴货架私有云内测（未发布）

- 本次完成：普通模式核实本机微信账号后部署 7 文件模拟版 shelfTrial（Active），已经替换早期无商品核对版。使用同一内测 source.js 联调，核实清单摘要、核对入口关闭、5+3 分页、9 个模拟规格、9001 与 9005 分处 1/6 号架、试算 29.80 元。两次临时校验配置均已恢复。未做手机实测、未接入真实商品、未上传小程序版本。禁止将 probe 重新部署到已验收的内测函数。回归命令在下方三文件基础上另加 storefront/v2/shelf_local_check.test.mjs。

- 店主仅授权本轮生成的核验项目用 --local-only 临时调整 project.private.config.json 的 setting.urlCheck，完成或超时恢复为 true 并回读；不改货架或全局设置，非本轮默认不使用该参数。若中断须先核实恢复情况，不盲目重试。

- 本机核验页模板 shelf_check_page.js 仅限微信开发者工具普通开发模式，先匹配 AppID，再向 127.0.0.1 随机端口回传单次结果；不是公网 HTTP 接口。临时进程只接收对应批次、最多 1KB、90 秒截止。shelf_local_check.test.mjs 使用模拟摘要验证串批、身份及版本拒绝逻辑；单测不能替代微信端实测。

- 自动化模拟器未携带 AppID 时，使用 v2/shelf_local_check.mjs（Node 24 + 微信 CLI，普通开发模式）在忽略区 outputs/xingban_trial_check/ 新建独立核验项目。仅对本店配置和指定环境，--verify 核验微信调用及未放行状态，再生成私有函数目录；--smoke 核对部署的版本、权限、查货和估价。只在本机临时接收单次结果，结束或超时释放。严禁上传检查项目、打印或对外传输身份、改动微信安全选项。程序不自动部署，不覆盖旧目录，不可盲目重跑。

- 店主确认成长计划环境已开通并授权本轮模拟数据内测；微信工具已核对项目环境。只允许事件函数 shelfTrial，无 HTTP、定时、数据库和计费设置变更。下方 15 日“下一步”和未开通状态为历史记录。与正式 shelf、经营报表、旧站、真实同步任务隔离。
- 在货架分支手动运行 `node storefront/v2/shelf_trial.mjs <模式> <本机已核验的星伴小程序目录> <环境ID>`，依赖 Node 24、微信开发者工具和云端 wx-server-sdk。--prepare 只读本机项目配置及白名单模板，新建 Git 忽略区 outputs/xingban_shelf_cloud，mini 为内测前台，probe/shelfTrial 仅核对平台身份。微信 CLI 按明确目录和环境单独部署，不上传整个项目。--verify 通过本机模拟器 17846 核实项目、环境、拒绝读取及本次开发者摘要后新建 functions/shelfTrial，须单独部署并用 --smoke 核实版本、搜索、规格和单价。不可盲目重跑部署或覆盖其他环境；不保存原始身份、密钥或预览码，不将私有配置纳入 Git。
- shelf_trial.cjs 仅信任微信平台调用身份；核对阶段无商品，内测阶段仅允许指定摘要，停用核对操作。九条有价合成规格随函数部署，示意图来自小程序自带分类横幅；不调用真实云存储，不读经营快照。未使用的无价样例不作零元展示。内测购物清单独立缓存。
- shelf_sync.mjs 的 stageShelf 供未来经确认的 prepareTransfer 展示包对接，需注入私有对象读取及仅新建接口，校验 WebP、按摘要去重、写后回读、最后暂存版本清单，不切换在线版本。仅用内存存储测试，未接入真实上传。回归：`node --test storefront/v2/mini.test.mjs storefront/v2/shelf.test.mjs storefront/v2/shelf_trial.test.mjs`。

## 2026-12-15 星伴微信线上货架（成长计划方案，历史记录）

- 独立分支 `codex/xingban-shelf`，基于 082aee6。目标为顾客先看价、再按架找货。微信开发者工具导入 `outputs/xingban_shelf_preview/`（选含 project.config.json 的项目根）。预览为合成商品，试加 9005 和 9001 应依次见 1 号、6 号架，预计 29.80 元。货架优先取核验字段，未核实标待确认。miniprogram 下 app、basket、custom-tab-bar、pages/home、catalog、cart、app.wxss 与 sample 为共用前台；清单按来源隔离保存在设备内，仅手动复制，不能订货、预留或支付。此构建不带心愿入口，不采集行为。旧四页验收入口仍独立。
- 手动 `node storefront/v2/shelf_build.mjs --check` 只在内存核对；`--preview` 新建上述离线包（不带云函数），`--cloud` 仅在另行确认后从当前进程 SHELF_APPID、SHELF_ENV 生成忽略区 `outputs/xingban_shelf_cloud/` 三页开发包及独立 functions/shelf/。两个目录已存在均拒绝覆盖。构建不读取私有名片、经营表或真实商品，不安装、不上传。Node 回归：`node --test storefront/v2/mini.test.mjs storefront/v2/shelf.test.mjs`。
- 内测设计：shelf_source.js 替换预览 source.js，wx.cloud.callFunction → shelf_entry.cjs（云端 index.js，Node 18+、wx-server-sdk）→ shelf_reader.mjs；仅平台 getWXContext 中本店 APPID 和准入成员有效。服务端专用 SHELF_APPID、SHELF_READERS（逗号分隔的内测成员）、SHELF_ROOT（私有云存储下 shelf 前缀）、SHELF_REVISION（固定清单 SHA-256）不得由请求指定。仅事件触发，不开 HTTP，不将成员和服务配置放进小程序。未配置或读失败拒绝，不回退模拟价。
- 服务端约定：复用 sync_transfer.mjs 的 prepareTransfer（严格 version 1，拒绝 private-audit）、cloud_catalog.mjs、shop_index.mjs；独立私有存储，先校验 WebP 再按 images/<摘要>.webp 放置，最后校验 catalog/<摘要>.json（原始 JSON 字节）。客户端禁止直接读写清单、列举文件或写入图片。仅签发本页展示图临时链接，按规格返回价格、批次日期和库存状态，不返回库存数量、排名、分组键。清单是估价，数量以进店为准。真实发布器、版本轮换、权限核验、云端联调、公众访问和统计均未启用。
- 下一步由店主在微信公众平台 → 行业能力 → 小程序成长计划核对小程序、账号、环境、六个月权益及到期时间；不自动领用、付费、续费或开启超限按量。上线前另核小程序备案、图片使用许可、数据时效、访问控制与真机效果。下方腾讯云私有回环、02:30 任务和同步桥原封保留，不代表已同步 CloudBase；禁止以本方案改动旧站或财务系统。

## 2026-12-15 商城商品常驻（优先于下方临时验收）

- 后端基线 ac73bf6 已推送。店主另授权仅开启私有商品常驻和绑定店主的故障、恢复私信。备案期间不启用心愿收取、转交或线上访问。原有 02:30 商品导出与手动「同步商城」仍是来源，新增进程不启动导出，不动美团、日结、财务表或原站。
- storefront/v2/petstar-store.service 对应腾讯云 /etc/systemd/system/petstar-store.service，开机由 systemd 以普通账号启动 cloud_service.mjs --catalog，异常退出 10 秒后重启。仅监听 127.0.0.1:11698，文件系统内只读映射商城根，屏蔽 wishes/，心愿 POST 拒绝。SSH 独立进程 --health 仅取商品状态，--receive 校验及切换数据；不使用含留言的 --poll。初装只更换同名入口，原入口和配置留在私有根的 boot-* 备份目录，不自动清理。
- 只读检查用 systemctl status petstar-store.service 与回环 /health；如需暂停，先停电脑端再停云端，避免误报。禁用须另行确认，不能重启主机、开放端口、覆盖其他服务或直接运行会读写心愿的 --watch、--once、--serve。
- 本机 Petstar-Storefront-Bridge：agent/configure_store_bridge.ps1 无参数为初装前预检，-Install 仅允许首次注册并立即启动，已存在拒绝覆盖。Windows 店主交互登录后 45 秒启动 agent/run_store_bridge.vbs → Node storefront/v2/store_bridge.mjs --catalog-watch，普通权限无窗口，禁止重叠，无时长上限；退出失败由计划任务每隔 5 分钟尝试恢复，最多 6 次。依赖原店主用户的运行环境、既有 SSH 身份与飞书绑定；不保存密码。未登录、关机、休眠或断网时不能确保及时同步及提醒。
- 启用后每轮结束间隔 60 秒，核对商品版本、时间及卡数，有变化才发已核验展示批次；问题与恢复才通知店主，回执位置 agent/state/store_bridge_status.json，catalogOnly 必须为 true。查看任务运行状态和 inspected 是否推进，不能仅看注册成功；提醒失败须核查 noticeFailed。备案后接心愿必须另行切换服务、同步器和小程序，不能直接暴露此端口。

## 2026-12-15 星伴商城 · 腾讯云私有联调（覆盖早期只读演练约定）

- 状态：前端验收基线 main 2570630 已推送。跳过多人体验版。服务器已有独立运行文件和两个商品版本，临时验收服务已停；未设置自启动，未开公网，未改原站、DNS、防火墙、原 02:30 任务或经营日结。完整交接见 design/mini_store_tasks.md。备案前不对外接入，店主明确本次仅隔离验心愿，无真实写表、私信或旧留言重放。
- 本机入口：storefront/v2/store_bridge.mjs。仅在确认启用后，Windows 项目根运行 node storefront/v2/store_bridge.mjs --once <本机已有 SSH 身份文件路径> 单次，或 --watch 每轮结束后间隔 60 秒。两者均可实际上传、投递心愿及发送提醒，禁止当成只读探针。需 Node、OpenSSH 已核对的主机、本机 pwsh 和已授权飞书 CLI。只消费 outputs/customer_storefront_preview/owner_checked.json 指向的通过批次，核验 owner_sync_* 申请、结果、候选摘要及 agent/state 定时回执或店主指令；不重新导出。data.mjs 投影对客字段，sync_transfer.mjs 只传清单和缺图；商品数据时间为同步启动时刻（北京时间），不是实时库存。
- 腾讯云独立根 /home/ubuntu/petstar-store-v1/：Node v2/cloud_service.mjs --serve 限 127.0.0.1:11698；cloud_store、cloud_catalog、shop_index 在 data/ 核验图片和版本，新批次完整才切换，失败保留可用版本；/health 读版本、时间、卡数并抽查商品及主图，商品列表/详情与版本化图片供后续接入。--receive、--poll、--ack 仅由本机经 SSH 驱动；poll 含待送原文，不得打印或记录。禁止把私钥、飞书配置、原始经营数据放到云端。
- 心愿：cloud_wishes.mjs 配合 miniprogram/need_guard.js，POST /api/wishes 按编号写 wishes/，202 仅代表排队。电脑取回后经 agent/wish_receiver.mjs、wish_sheet.ps1 写经营驾驶舱「顾客心愿」，保留提交时刻，校验公式及回读；经 notify_storefront_owner.mjs 核对固定店主和私信回执。两路确认后才回执，云端仅留编号、摘要、时间和完成状态。agent/state/store_bridge_dm_* 仅记指纹与确认状态；不确定是否已发时先人工核对，不盲发。不可执行顾客文本，不改财务数据。
- 监控：store_bridge_status.json 保存脱敏检查及去重状态。已失败或待复核立即报，未生成当日回执从北京时间 04:00 起报；超 30 小时、连接、传输、版本或投递异常向店主私聊，恢复通知。提醒未确认记录失败并报错退出，需人工核对。电脑或同步器离线时无法实时提醒或转交；恢复运行后继续读取队列。
- 手机：storefront/v2/store_source.mjs、trial_phone_build.mjs --store --check 仅用占位 HTTPS 域名内存检查；miniprogram/source.js 及 pages/home、catalog、cart、wish 处理更新时间、版本一致性、排队提示。默认预览不自动接入。隔离测试 node --test storefront/v2/store_bridge.test.mjs；不得直接将私有端口暴露公网。备案后另确认域名、HTTPS 网关和访问保护、微信合法域名、对客联系方式授权、运行方式和真机验收，发布另行确认。

## 2026-12-15 小程序真机反馈第二轮（优先于下方 14 日说明）

- 入口：storefront/miniprogram 的 app.js、custom-tab-bar/index.js、pages 四页和 app.wxss。页面显示时明确当前路由，底栏自行注册及注销，打开规格或联系弹窗时收起；角标随本机全部商品件数变化。pages/cart 和 basket.js 使用同来源购物车的 :unchecked 保存未选规格键；勾选即时重算，仅有效勾选项参与金额和主动复制的清单，核价待更新时不复制。无下单、支付、库存或经营写入。
- 首页点到店地址仍用 wx.openLocation 和已确认坐标，电话、微信图标各自调拨号、复制微信号。购物车、心愿页共用 contact.js、contact.wxml，点开显示名片、复制或拨号，不用微信客服。空心愿为浮动提示，不提交。源码 owner.js 为空配置，无配置不展示联系方式。店主只授权本轮开发预览使用其对客资料，不进源码库、不发给飞书、不提交应用版本。
- 仅本机执行 node storefront/v2/trial_phone_build.mjs --demo --check 检查模拟包；实际生成须由本次进程提供 PETSTAR_DEMO_CARD 原图路径、PETSTAR_DEMO_PHONE 和 PETSTAR_DEMO_WECHAT，去掉 --check 一次性新建 outputs/xingban_demo_contact_20261215/，不可盲目重跑。仅微信工具 preview，临时入口和副本在不同路径并均排除 Git，不打印、不自动清理。无商品网络请求、心愿写入、云端入口、发布或旧副本覆盖。测试见 storefront/v2/mini.test.mjs，真机验收状态见 design/mini_store_tasks.md。

## 2026-12-14 小程序购物与顾客心愿

- 最新验收结果（覆盖下方早期未联调状态）：店主本人正式留言已落“顾客心愿”第 2 行并私信一次，原文、编号、时间和公式已回读，单格状态修正后同编号复验 200、私信仍为 1 条；不得重发或清除。微信开发者工具直连本机受域名校验拦截，改用小程序 source.js 与本机网络适配器完成真实飞书验收，未验证手机直达，临时本机服务已停。微信模拟器实际打开门店地图；纯模拟版通过 cli preview，预览材料仅留输出忽略区，不是上传版本、体验版或发布。待店主手机确认定位及样式。

- 微信模拟器发现详情页加购键被自定义底栏遮挡。pages/catalog.js 在打开详情时通过 getTabBar 暂时收起 custom-tab-bar/index.wxml，关闭、切走或加载失败恢复；按请求对象忽略迟到的旧响应。mini.test.mjs 检查打开与中途关闭。

- 本次手机仅模拟商品与导航。node storefront/v2/trial_phone_build.mjs --demo --check 做内存校验；不带 --check 一次性生成 outputs/xingban_demo_map_20261214/，不可盲目重跑。独立模拟购物车，只用 sample.js，剔除商品请求与心愿写入，保留 wx.openLocation 及复制地址；微信工具仅 preview，禁公开发布或打开腾讯云入口。

- 首次真实验收发现：私信已到、单格回执快照因未使用起止地址而被拦截。wish_sheet.ps1 -Sent 改用 Cn:Cn。对已送达但未记状态的记录，必须按编号和原文查证店主私信后才可单独补记状态，不允许直接重发。补记针对单条、不可盲目重跑。

- 本轮补充（优先于下方历史说明）：店主提供门店经纬度，按国内地图 GCJ-02 使用。storefront/miniprogram/pages/home.js 和 home.wxml 从首页地址行点击“导航”调用 wx.openLocation，只传固定门店信息，不读取顾客定位；保留复制完整地址，地图失败弹窗可选择复制。样式在 app.wxss，行为回归见 storefront/v2/mini.test.mjs。仅店主开发预览，非提审发布。店主明确要求用本人提供的正式需求做一次双送验收，禁止重发、清除正式记录或将飞书身份带入小程序。

- 以下状态覆盖旧版“仅内存试填”的说明。经营驾驶舱是飞书电子表格，已为原工作簿新增第 15 个页签“顾客心愿”，表头、样式及公式已回读检查；不新建多维表格。存提交时间、留言、私信状态、心愿编号。未向店主发测试私信，未录入样例。页签当前容量 2000 条，满时停止写入，不覆盖或清理历史。
- agent/wish_receiver.mjs 限店主在 Windows 本机显式运行 node agent/wish_receiver.mjs --live-local；不随经营日结启动，不得转发公网。微信开发工具用 local=1&wishes=1 进入 pages/wish，经 need_guard.js 和 source.js 提交到 127.0.0.1:11697 的 POST /api/wishes。仅这一路接受真实留言。先通过 pwsh 和 wish_sheet.ps1 -Append 写表确认；依赖 notify_storefront_owner.mjs 的 sendPrivate、已绑定的店主身份与飞书 CLI 私聊，收回执后 -Sent 更新该行。未确认保留待发送，原页面重试复用编号，不能当成送达；关闭页面后需人工核对待发送行，暂无后台重投。不记录留言到运行日志，不自动执行留言，无读取接口。agent/wish_receiver.test.mjs 只在临时回环端口模拟飞书。
- app.json 的 custom-tab-bar 按当前页和本机件数刷新。购物车和心愿页通过微信客服入口联系，未嵌入私人二维码。微信开发工具副本 outputs/xingban_mini_local 已同步 23 个白名单文件，项目配置不变。node storefront/v2/trial_phone_build.mjs --check（或加 --team）仅检查手机包，不写入、不上传，手机仍只读且不含本机心愿提交地址。接通手机前需受保护的 HTTPS 接收服务与真实双送验收。

- agent/wish_sheet.ps1 依赖 todo_store、finance_transaction、原工作簿私有元数据、当前用户飞书 CLI。默认仅预检；-Init 显式一次性初始化新页签“顾客心愿”，不可盲目重跑；记录按编号串行追加，单独确认私信，写后读回与公式检查。不得编辑其他表或读取对外返回顾客原文。
- 首页与商品列表 pages/home、catalog 读 source 的分页和详情，数量及底栏件数来自同一购物车；顶部地址在地图点位确认前仅复制。trial_phone_build 的后续副本为 outputs/xingban_phone_preview_20261214_r3/，仍为白名单且不含私密资料，不自动清理；未授权上传或发布。

- 本轮任务、限制及各阶段验收见 design/mini_store_tasks.md，接续开发必读。storefront/miniprogram/app.js、basket.js 和 pages/cart 由页面进入、网络恢复、手动加减触发。仅本机按来源读写数量与购物车展示快照，缓存价不可充当现价；顾客主动复制带货号的清单，不发单、不付款、不碰库存。

本文件是新电脑、新 Codex 会话和维护人员接手本项目时的**统一入口**。它说明系统由什么组成、数据在哪里、每个脚本做什么，以及哪些脚本不能随意重跑。

## 2026-12-14 微信免费云开发接入（本机验证阶段）

- 店主授权单个独立免费内测环境和已核验商品展示资料。仅允许验证通过后上传开发版本并设为体验版。未确认免费的套餐、按量计费、自动续费、提审、发布均不在范围内。
- `storefront/v2/trial_wx_reader.mjs`：trialReader 是私有事件云函数的读取逻辑，依赖 cloud_catalog、shop_index、已固定摘要的展示清单、门头及私有读图函数；需接入服务端 getWXContext 和独立成员准入检查，未配置不得部署。逐次核对应用和成员，仅返回商品分页、详情和指定图片，不读经营表、不写数据、不开 HTTP 触发器。不能用客户端传入的身份或仅凭体验版标记放行。不得将私有清单和图片放进小程序代码包。
- `node --test storefront/v2/trial_wx_reader.test.mjs` 运行合成身份与图片校验，覆盖跨应用、伪造身份、撤权、价格、图损坏及禁止路径；不能代替微信真机验证。未改动现有 SSH 私有服务与旧副本。

## 2026-12-14 多人受限内测（云端私有商品服务已运行，入口未启用）

- `storefront/v2/trial_team_stage.mjs` 一次性、禁止盲目重跑。SSH 标准输入加载脚本并调用 stage(files)，仅传 shop_index、cloud_catalog、trial_team_origin 的 mjs 与摘要；在云端校验、独立复制已验 14 日清单、图集与门头至 ubuntu 私有目录 petstar-trial；不覆盖、不清理、不接入例行同步。821 规格、3637 图、668 卡，非实时。
- `trial_team_origin.mjs` 由系统瞬态单元 petstar-catalog-trial 以 ubuntu 运行，Node 24、PrivateNetwork、仅 AF_UNIX、ProtectSystem=strict，运行目录 /run/petstar-catalog-trial 0700，仅 origin.sock。SSH 结束后无时限，异常退出自动重启，机器重启不自启。只读列表、详情、图片，无表单、经营数据、站点、端口或防火墙变更。不得直接转发外网到此套接字。手动 SSH 将 trial_team_probe.mjs 送给 node --input-type=module - 可复查，不打印商品。
- `trial_team_gate.mjs` 本地待接入：memberGate 必须注入服务端微信换码函数、独立的成员准入判断和私有 socket。短期会话仅内存，每次含图片核准成员，不记录凭据；尚无真实身份配置或公网监听。不得信任客户端版本、来源 IP 或自报身份；启用前需确认服务器端密钥、名单管理、HTTPS、限流与脱敏日志。
- `trial_phone_build.mjs --team` 手动一次性本机打包（禁止盲目重跑），独立副本路径见 storefront/AGENTS.md。仅此副本引入 trial_team_client.js，开发和体验环境用 wx.login、HTTPS、授权读图与会话续期，正式环境不接入。home.js 区分拒绝和重试，不要求同 Wi-Fi 或调试。trial_team.test.mjs 用虚构身份复验。现仅离线验证，未改微信配置、密钥、其他项目站点或上线；禁止上传未验通的包。

## 2026-12-14 小程序首页与真机重试（r2）

- storefront/miniprogram/app.json 调整顶部店名，pages/home.js、home.wxml、app.wxss 使用包内 banners/{snack,food,care}.jpg 自动轮播，可手动滑动，点按选择对应分类；心愿单仍仅本次使用。首页无需联网加载横幅。app.js、source.js 和 sample.js 支持显式切换模拟商品和重新连接，购物车分开；不把模拟数据当作真实价格库存。只在手机开发副本提供用户手动启用调试及重试，不自动更改手机设置、不采集错误原文。mini.test.mjs 覆盖分类、翻页、调试重试及模拟切换。
- trial_phone_build.mjs 改为新建 outputs/xingban_phone_preview_20261214_r2/，复制 17 项代码与配置及 3 张内置图片；仅此开发工具副本设 urlCheck=false，不代表真机已启用调试。同步本机开发副本业务文件，保留原配置。CLI preview 仅上传新版开发预览项目，不打包商品数据。沿用下节已授权的单地址时限，不变更域名、正式版、原站或云规则。禁止盲目重跑。

## 2026-12-14 微信开发预览（单出口限时，禁止盲目重跑）

- 店主已授权本次受限入口和微信开发预览。试验网络出口变动，本次通过腾讯云控制台只替换原 TCP 18481 的专用规则，回读单一 /32。云端该来源规则不会自动删除；下述 Ubuntu 放行和应用会到期，后续应单独复查。未改 Nginx、80/443、正式域名、持久 UFW 配置或其他项目。
- 手动 `node storefront/v2/trial_mini_ssh.mjs <既有SSH身份文件路径> --phone`，通过 SSH 内存加载 trial_mini_cloud.mjs 和 trial_phone_gate.mjs；复用下节固定私有批次校验、随机回环端口。以 SSH 直连的实际单一 IPv4 为来源，先设 systemd 独立精确撤销计时器，再临时放行该源至本机指定地址的 18481。最长 30 分钟；SSH 断开、定时到期或进程退出均停止提供访问。校验 TCP 对端、Host、只读 GET、路径及内测请求标记，标记不是身份凭证。同一出口的其他设备也可能访问，HTTP 只准试验商品展示，不提交身份资料、需求、订单或支付。专项测试 trial_phone_gate.test.mjs。
- `node storefront/v2/trial_phone_build.mjs` 仅读取本机副本项目标识和白名单源码，在未存在的 outputs/xingban_phone_preview_20261214/ 写独立微信开发预览项目。只在 develop 模式接固定测试地址与批次，购物车独立，非开发模式保留模拟商品。仅用微信工具 cli preview，不是 upload、提审或发布。预览图与项目分开放 Git 忽略目录，禁入仓、禁记录码内容，不自动清理。不可盲目重跑或把工程当上线包。

## 2026-12-14 小程序与云端商品只读联调（限时，禁止盲目重跑）

- 本轮手动入口：在 D 盘项目根目录运行 `node storefront/v2/trial_mini_ssh.mjs <既有SSH身份文件路径>`。依赖 Node、OpenSSH 已信任的测试主机、下节已验私有目录及两端空闲的 11696。经 SSH 标准输入在云端内存运行 trial_mini_cloud.mjs；不写远程文件、版本指针、任务、配置或经营数据。只绑定两端 127.0.0.1；最长 30 分钟，断开后云端心跳回收。启动前检查目录权限、固定的 22 项程序摘要清单和 14 日展示清单，按请求验证图片。运行文件按摘要校验，商品清单和图片额外要求 0600。拒绝需求提交，不作公开访问、上传、备份或自动切换。与 mini_local.mjs 不同时运行。
- `node storefront/v2/trial_mini_probe.mjs` 仅在该连接已就绪时运行。通过 Node 模拟 wx 传输和存储，调用真实小程序接口适配器和加购逻辑；只读核对批次、分页、搜索、图片、规格和价格，另用一条合成请求验证表单拒收。真实缺货拦截与内存模拟有货试算分开，不操作微信账号。开发者工具的 outputs/xingban_mini_local 白名单源码已同步，保留原工具配置，仅「本机留存商品」走该连接。未做手机端真实验收。

## 2026-12-14 定时批次的腾讯云隔离验收（已结束，禁止盲目重跑）

- 回读：本次临时目录 /tmp/petstar-private-EqPD3M0R（0700），22 个白名单文件及 SHA256SUMS，展示清单与 3637 个 WebP 均为 0600。校验 326 组列表/筛选查询与 821 个规格详情，本机与远程两次结果一致；第二次无需传图。退出后已确认私有接收进程为 0、原 Nginx 仍运行。临时目录保留，不作为在线版本、备份或后续同步目标。重新上传、清理或对外提供须另行确认。

- 本轮仅 14 日新批次。storefront/v2/trial_private_send.mjs --daily --check 只在本机核验：trial_daily.mjs 对照 agent/state/storefront_daily_2026-12-14.json、owner_checked 指针、result、候选文件 SHA256、核验结论，再用 data.mjs 和 sync_transfer.mjs 生成 private-audit 展示投影，比对固定清单摘要。原 13 日手动入口独立保留。
- 远程仅在本轮授权下以 --daily 加新建私有目录、既有 SSH 身份路径运行。沿用 trial_bundle.mjs 白名单、自检与严格主机核对；trial_private_receive.mjs 按批次锁定摘要、只接收展示清单及 WebP，回读列表、详情、图片，重复发送只补缺图。只绑回环，结束关闭；不传原始候选、账户、原表、内部 ID、销量、成本、配置或顾客资料；不写线上版本、不开放端口、不改代理或定时任务，不自动清理。

## 2026-12-14 独立定时任务（本节优先）

- 店主已批准 Windows 任务 Petstar-Storefront-Sync，每天北京时间 02:30 在当前 Windows 交互用户会话执行 agent/storefront_sync.ps1，允许当天补跑。依赖本机 Node、Python、已登录的本店浏览器和 D 盘缓存；不依赖飞书登录、经营日结或财务状态。独占商城任务及美团导出锁，导出结束释放后者。storefront/v2/owner_sync.mjs --daily 用上海自然日独立去重，复用同一套私有目录、单次导出、列表交叉核对和图片回读。每个定时批次最多创建一次全部商品导出；失败不自动重提，不修改商品或账表、不发布。手动消息仍按原消息 ID 隔离。agent/state/storefront_daily_YYYY-MM-DD.json 仅存汇总，按日保留，不自动清理。禁止盲目重跑。任务退出 0 已通过、2 待复核、1 异常、3 忙。
- 飞书 agent/lark_event_bridge.ps1 恢复事件就绪标志以验收连接；agent/ensure_lark_event_bridge.ps1 排除 StorefrontJob，防止商城子进程被当成长驻监听。未改变授权、事件类型或日结排程。

## 2026-12-14 经营日结与商城分开（本节优先于旧的夜间共用流程）

- agent/run_sync_and_notify.ps1、work/sync_meituan_inventory.ps1：正常经营同步仍按原计划核账，昨日库存只保留财务自己的按日独占导出与恢复记录，不再启动商城进程。飞书 SendDailySummary 经 petstar_cli.py 用指定日期、night、SkipSync、ForceResend 只读重发；不调美团、不启动账表事务、不处理赠品、不覆盖夜间健康状态。后台繁忙不能答复已发送。
- agent/lark_event_bridge.ps1：仅从当前授权用户原始私聊文本接收「同步商城」（允许请帮我、现在、一下、商品/数据等有限整句变体），10 分钟内有效。商城同步状态只读；确认、群聊、模拟预览、模型动作、过期重放均不能授权。agent/codex_chat_bridge.py 不提供导出工具。按消息摘要独占新增 agent/state/storefront_request_<摘要>.json，隐藏子进程 StorefrontJob 再核身份、互斥执行；结果在同处 storefront_result_<摘要>.txt，经现有私聊回执发送；不自动清理。忙时拒绝并发请求，不补提；失联看下载历史，不盲目重跑。
- storefront/v2/owner_sync.mjs：仅监听器派发。依赖 Node、项目 Python、已登录的本机美团、现有图片缓存。work/meituan_inventory_export.mjs 独立目录独占登记后最多新增一次「下载全部商品」，链接经私有管道交给 storefront/v2/trial_sync.py、work/check_meituan_export.py，核对唯一任务指纹、时间、链接、本店、原表、完整分页商品和全部规格身份、分类及库存/原价/折扣/起购量；不以数量替代内容，不伪造平台全量声明。仅取公开展示图增量，不回写平台。
- outputs/customer_storefront_preview/owner_sync_<摘要>/ 私有保存当次请求摘要、脱敏导出凭据、候选及结果；上级 owner_cache.json 只引用可复用的图集缓存，owner_checked.json 仅在完整核对、回读且无异常时指向通过的候选。临时随机 .pending 原子替换，不自动清理。两者均非线上指针；禁止上传、发布、改账、暴露原表或下载地址。旧 shared_night.mjs 仍可单独消费已有批次，无权新增导出。未登记新定时任务。
- 离线回归：work/test_night_sync_recovery.ps1、work/test_storefront_command.ps1、storefront/test_sync_catalog.py、storefront/v2/owner_sync.test.mjs。只用模拟消息、导出、工作簿和私有临时目录；不发消息、不连后台。

## 2026-12-14 店主夜间验收可选全店图集回读（仅本机）

- D 盘项目下 `node storefront/v2/owner_check.mjs YYYY-MM-DD --night-audit --verify-images`。沿用下方只读验收入口和依赖；仅追加此参数才读全店图片，普通检查和夜间任务不变。
- storefront/v2/shared_night.mjs 将核验过的当批候选交给 owner_check.mjs 的 verifyNightImages，复用 data.mjs、sync_transfer.mjs 及 cloud_catalog.mjs 的本机展示投影和私有清单验证。在内存逐页对比列表、逐规格对比详情、按内容去重核对 WebP 指纹及大小。前后复查交接、结果与候选；文件损坏、读取失败、批次变化均不报通过。只输出汇总，不写文件、不联网、不发通知、不上传、不换版。图集通过不补签任务来源或全店范围。
- 回归：storefront/v2/sync_transfer.test.mjs、storefront/v2/sync_versions.test.mjs；覆盖重复图片、非默认规格、缺图、图片损坏、详情差异、检查中途批次变化和错误脱敏。

## 2026-12-14 店主夜间验收（本机只读，不启动任务）

- 在 D 盘项目目录执行 `node storefront/v2/owner_check.mjs YYYY-MM-DD --night-audit`，日期是业务日，不是执行日期。该选项单独使用。依赖 Node、本机原有 Python 运行时、storefront/v2/check_night.py 的日结及原表校验。
- storefront/v2/shared_night.mjs 的 auditNight 按日期读取 agent/state 下的 claim、matched、ready、最近健康日结及对应原表，核对唯一新增任务、时间、指纹、日结交接和规格总数。inspectShared 复核同批候选和结果；读取期间记录变化则停止。仅最近健康日结可完整验收，历史批次缺证据不可补签。
- 仅输出当前环节、数量和核验结论；未通过或未就绪返回非零。不得用它创建导出、重做日结、修改经营资料、发消息或发布，不把店主验收作为商城独立生成候选的前置条件。回归：storefront/v2/sync_versions.test.mjs、work/test_storefront_owner.mjs。

## 2026-12-14 既有夜间共享导出：独立回执与同批逐规格核对（待正常夜间实跑）

- 店主授权接入。原日结 agent/run_sync_and_notify.ps1 → work/sync_meituan_inventory.ps1 -ShareNightExport → work/meituan_inventory_export.mjs --night-day。依赖本机已登录的本店商家页与浏览器代理。work/meituan_export_evidence.mjs 在专用新标签的商品框架短时观察原提交，按门店、导出字段、响应任务号和新增下载记录核对；长编号以原文比对。沿用 agent/state 下 night_export_业务日 的 claim、matched、ready 文件及脱敏指纹。错店、重复提交或结果不明不补点；无独立回执不得凭下载历史补签。禁止为验收盲目重跑日结或补建导出，不保存原始请求、响应、明文任务号或链接。
- 原表就绪后独立启动 storefront/v2/shared_night.mjs。storefront/v2/trial_sync.py 复用 work/read_meituan_gallery.py 的同一次列表遍历，调用 work/meituan_snapshot_check.py 的 compare_values 对原表全部规格核对库存、原价、折扣价和起购数，不额外扫描。只在 outputs/customer_storefront_preview/shared_night_业务日_原表指纹/result.json 增加 offers 汇总；storefront/v2/owner_check.mjs 区分差异和无法核实，按规格去重。候选缺核对、存在差异、来源或明确全店范围不足均不放行。旧待核记录不追认，不凭数量或内容一致推断范围。
- 回归入口：work/test_meituan_export_evidence.mjs、storefront/test_sync_catalog.py、storefront/v2/sync_versions.test.mjs、sync_transfer.test.mjs、work/test_storefront_owner.mjs。仅离线模拟、历史记录只读预览；未增加调度、经营写入、飞书通知或自动发布。下次正常日结后核对独立回执、范围、同批数值与保旧状态。

## 2026-12-14 01:10 本店单次受控商品导出验收（已用完本次授权，禁止重提）

- 店主只授权一次。独立后台标签打开「下载全部商品」，保留原有 16 个字段，点击一次「新增下载文件」；仅会话内核对本次导出响应 data.taskId 与新增成功记录、提交门店与记录来源/目标门店、当前文件。只确认 1 次提交、1 个新任务；独立实测，不调用经营日结或修改其提交方式。不记录请求、响应、链接、原始任务号或登录信息。已关闭自建标签。
- 只读验收复用 work/check_meituan_export.py 的 remote_hash、storefront/v2/sync_catalog.py 的 read_batch、work/read_meituan_gallery.py 的 collect / compare_list、work/meituan_snapshot_check.py 的 compare_values。原表在内存复核，文件指纹一致。1085 个父商品、1363 个规格、850 个有效在售规格；四项数值对照商家列表均一致。不得据此回填夜间证据、写飞书、改美团、自动换版或发布。任何后续新增导出和日结接入均需先确认。

## 2026-12-14 店主在线逐规格核对（只读诊断，不是导出回执）

- 入口：D 盘项目下 node storefront/v2/owner_check.mjs YYYY-MM-DD --online。沿用健康日结、已授权本店后台、web-access、Python、历史下载与本机共享候选。work/read_meituan_gallery.py --compare-night 复用同一轮列表翻页，额外读取库存、原价、折扣价、起购数；图集预览的前后字段保持一致，必须达到预期图片数且连续两次顺序相同。普通采图不附加价格字段。
- work/meituan_snapshot_check.py 仅由核对端调用。12/13 起比对健康日结、ready、原表、结果与候选指纹，核对全体规格 ID 及父商品和在售分类，按规格统计四项数值差异与无法验证数。只输出汇总，不保存平台标识或链接，不把数值变化当成导出遗漏或自动发消息。错批、归属变化、图集未核实均须复查。不会因内容一致签发提交或全店凭证；不创建导出，不改调度、经营数据或线上版本。
- 离线验证：work/test_read_meituan_gallery.py、work/test_storefront_owner.mjs。完整检查仍依赖最新健康日结与可访问的本店历史，不能拿历史记录反推原提交；如需新增真实导出或更改日结采集流程须另行确认。

## 2026-12-14 KW4025 五条档与共享夜间导出核对（本机，未切站）

- 店主确认的 5 条档：storefront/v2/data.mjs 的 minimumOffer 仅在新批次具备完整联合指纹和有效多件折扣时按条计价；shop_index.mjs 按分换算盒价，cloud_catalog.mjs 校验起购数、条数及价格形态。不把包装原价当条价，不复用到同码 10 条档，失配仍拦截。v2/ui.js、cart.js 与 miniprogram/{source,basket,app}.js、pages/{home,catalog,cart}.wxml 展示起购量与盒价，按条增减，缺货不可加购。只读展示数据并操作本机购物车，不改变库存或结算。测试 mini.test.mjs、sync_transfer.test.mjs。
- 原有夜间任务调用 work/meituan_inventory_export.mjs：invokeReactFrameClick 仅在下载弹窗范围内读取商品数，打开历史页时不读取 Document.innerText。work/test_meituan_export_evidence.mjs 离线覆盖。既有任务负责创建导出及交接，商城只消费同批原表和公开图片；未改变提交、重试或放行条件。禁止单独重跑真实导出、伪造回执或修改交接记录。
- storefront/v2/shared_night.mjs 的 inspectShared 将原有来源判定拆成同店历史、提交回执和全店范围三个布尔值，必须全部通过。storefront/v2/owner_check.mjs、agent/notify_storefront_owner.mjs 按指定业务日只读核对候选与留存，提醒区分两版待核价数，同一份缺失证明只列一次。无 --send 不发消息、不更新回执。work/test_storefront_owner.mjs、storefront/v2/sync_versions.test.mjs 合成测试。无独立回执或全店范围证明仍保留原版；不改调度、不部署。

## 2026-12-13 v2 多件起购计价（本机开发，未更新云端）

- 同步读取：storefront/v2/read_source.py 只读已核验的商品下载原表，按起购数分开 shopDiscount 与 tierDiscount。check_night.py、sync_catalog.py 对比起购数、促销状态和多件折扣变化。沿用原共享候选入口；不另开导出、不改日结、数据表或计划任务。
- 展示与传输：data.mjs 的 assemble/ minimumOffer 仅在当批父商品和 SKU 完整、单买无替代、库存与价格凭据可靠时展示每件价及起购数；按规格独立计价，不按货号合并、不推断单买价。旧凭据不补算。包装与起拍单位冲突、无有效价格等仍入核价清单并阻止切换。shop_index.mjs、cloud_catalog.mjs 保留独立起购门槛，禁止多件档伪装单买或归组；列表不发库存数。
- 页面入口：v2/ui.js、ui.css、cart.js 及 miniprogram/source.js、basket.js、app.js、pages/{home,catalog,cart}。只读商品接口、用户本机匿名购物车键和数量；首次加购到起购量，之后逐件调整，少于当前起购量或超过余量不计价。不写库存、不支付。验证：data.test.mjs、mini.test.mjs、sync_transfer.test.mjs、storefront/test_sync_catalog.py。13 日下午样本仅本机内存重放，未重跑 SSH、修改留存或发布。

## 2026-12-13 腾讯云真实商品私有验收（已结束，重跑或清理须另行确认）

- 仅本次授权。普通账户通过已知主机校验，在新建私有目录 /tmp/petstar-private-6gGKZMjK（0700）存放 trial_bundle.mjs 生成的 22 个白名单文件、SHA256SUMS 和按 SHA256 命名的单份展示 JSON、3642 个 WebP（数据文件 0600）。SCP 后核实清单摘要及每个文件。未清理；不依赖临时目录作备份。未部署、未改 Nginx、未启动定时。
- 手动入口 node storefront/v2/trial_private_send.mjs --check 只做本机预检；用新私有目录及已有 SSH 身份文件路径代替 --check 时固定到本次指定实例，连续首发与复测。依赖 Node 24、OpenSSH、D 盘 13 日 16:39 手动候选及已核验图集。只发经 sync_transfer.mjs 的 preparePrivateAudit 投影、指纹固定的展示字段和图，含货架、展示库存及相对排序；不传内部 ID、原始销量、原表、成本、顾客资料、配置或凭据。shop_index.mjs 保留零销量为零，避免误进热销。
- trial_private_receive.mjs 仅接收固定摘要的 private-audit 版本；cloud_catalog.mjs 独立核验入口允许本批非单买规格无分组且双价为空。正式 checkManifest、prepareTransfer 仍拒绝此版本或缺价。按摘要一次返回缺图清单，二进制流只写不存在且校验过的图；既有文件损坏停止、不覆盖。全量回读后用 preview.mjs 随机回环端口对照搜索、分页、分类、详情及抽样媒体，随即停机，不生成切换记录。测试 sync_transfer.test.mjs；本批仅手动验收，不作为共享日结、夜间同步或发布凭据。

## 2026-12-13 腾讯云 SSH 独立合成验收（已结束，不可盲目重跑）

- 店主本轮授权：仅一次 SSH 隔离验收。先在指定实例以普通账号新建两个私有临时目录，`node storefront/v2/trial_bundle.mjs` 白名单增加 trial_ssh_probe.mjs，21 个文件经 SCP 传入程序目录后逐一核验 SHA256SUMS 并比对清单摘要。Node 24 运行 trial_smoke.mjs；无常驻进程、代理或配置改动。
- 本机手动入口 `node storefront/v2/trial_ssh_send.mjs <目标IPv4> <本机身份文件路径> <新程序目录> <新数据目录>` 仅内置模拟商品，经已有 OpenSSH 严格主机核验和 sync_transfer.mjs 的 sendPacket 标准流发送到 cloud_receive.mjs。远端 trial_ssh_probe.mjs 按命令在同一进程内通过随机回环端口读取 preview.mjs 搜索、双规格、价格、数量及图集，检查清单不可见，并按预期版本键回滚模拟数据后关停。不接受真实商品输入；不存凭据，不开公网端口，不改站点或 DNS。重跑须另行授权并使用新目录。
- 本轮临时留存：程序 /tmp/petstar-v2-aMIPX24w，模拟数据 /tmp/petstar-v2-trial-u9w3GF（3 份清单、2 张图、4 次版本记录含回退），目录权限 0700。无本轮运行进程；不得当作部署目录或直接用于真实业务。未主动清理，清理先确认。

## 2026-12-13 商城独立接收、当日核价和需求恢复（仅本机）

- `node --test storefront/v2/sync_transfer.test.mjs`：Node 内置模块运行，不连 SSH、不访问商家页。合成 ready → consume（注入固定读数）→ `sync_transfer.mjs` 的 transferChecked → shared_night.mjs 试选 → cloud_receive.mjs 子进程，标准输入输出逐张请求缺少的 SHA256 图，不传本机路径、内部商品/父键、月销量原数、成本、账号或原表。只接受已验证来源及数量、无锁、无异常的试选；读后复核记录。禁止绕开试选用 prepareTransfer 单独发送真实资料。
- 查询代码从 data.mjs 拆至 `shop_index.mjs`，本机及演练复用搜索、分类、排序与规格；`cloud_catalog.mjs` 检查白名单字段、规格关系、库存、单买价和有序 WebP 图。接收端 `cloud_store.mjs` 只接系统临时目录 petstar-v2-trial- 加六位随机字符，存摘要命名的图片、商品清单、随机暂存及凭据和递增版本标记；本机文件系统须支持硬链接。回读通过才独占追加版本，同日冲突、旧版写入和坏图拒绝。follow 供本机 preview.mjs 回环按请求检查更新；current 启动时可跳过损坏版，rollback 校验当前键后追加旧版本，不删历史。禁止直接开放或当成生产部署入口。trial_bundle.mjs 演练白名单由 16 增至 20 项，不含发送端或私有数据。
- 手动 `node storefront/v2/owner_check.mjs YYYY-MM-DD --candidate-prices` 独立于留存版 --prices 和 --online。只读当日 ready、result、candidate 和已有图集，candidatePrices 按来源、日期、摘要、待核集合及数量复核后调用原 price_report.mjs（依赖本机捆绑 Node artifact-tool），仅有待核项才在原 D 盘 v2_owner_price-* 目录新建私有 Excel 和检查图。不得用旧表代替，不自动通知、调度或写商品；sync_versions.test.mjs 模拟导出器测试，无实际清单输出。
- `node storefront/v2/trial_owner_wishes.mjs --temporary` 在新建系统临时试验目录用 node:sqlite 备份固定三来源合成库，校验摘要后恢复到另一独立试验库并检查完整性、内容和防重。无真实答案、迁移、清理、服务器写入或对外读取接口。

## 2026-12-13 店主分批核对、三来源需求及内测打包

- `node agent/notify_storefront_owner.mjs YYYY-MM-DD` 仍默认预览。自 12/13 业务日起，`storefront/v2/owner_check.mjs` 另经 `shared_night.mjs` 的 inspectShared 只读指定日 ready、运行锁、结果和候选，核对来源、摘要及数量；商城缺件、未结束、失败、缺价、缺图及归属异常独立于日结显示，不是换版证明。consume 对新批次记录待核价集合摘要用于等量换品去重，通知只含固定说明及数量。禁止自动重试、重跑日结或代发；原在线发送授权限制不变。测试：sync_versions.test.mjs、work/test_storefront_owner.mjs。
- `node storefront/v2/trial_owner_wishes.mjs --temporary`（Node 内置 SQLite）只在系统临时试验目录新建合成库；不带参数仍用原 D 盘演练库。owner_wishes.mjs 固定三份预审样本，网页两入口走 preview.mjs 回环，小程序心愿经进程内 tryMini 明确同意后使用同一校验、去重、needs.mjs 统计与只读回查。HTTP 拒绝伪造小程序来源。小程序 pages/wish.js、wish.wxml 复用 need_guard.js 的校验，仅会话暂存，不接收集服务。网页 needs.js 只认成功回执，超时保留输入，迟到响应不重置新内容，回归 needs_ui.test.mjs。无真实提交、详情路由、库结构变更或清理。
- `node storefront/v2/trial_bundle.mjs` 用 Node 内置模块从 v2 和 miniprogram 复制 16 个演练文件至系统临时目录 petstar-v2-trial- 随机副本，写 SHA256SUMS，启动前后核对清单和摘要，子进程执行 trial_smoke.mjs 合成回环后退出。无真实商品、私有配置、经营工具或数据文件，不上传、部署、改域名或替换旧站。

## 2026-12-13 夜间图片增量及隔离试选（替代下文「不刷新新图」）

- 仅原共享夜间入口 `storefront/v2/shared_night.mjs YYYY-MM-DD` 经 `trial_sync.py` 调用 `shared_gallery.py`。前日 ready 与 result、candidate 指纹匹配且下载历史匹配时只继承其图片缓存；没有合适的前日记录才使用已核对的 12/13 私有样本图，绝不用它代替当日商品表或提交凭证。原表、商家列表、分类与历史核对后才允许取公开图，不新增导出。保留原人工试算不取图的限制。
- 按规格、父商品、名称、原货号及规格归组隔离图片。完整有序来源摘要仅用于排队；新增/变化优先，轮查最多 5 个旧规格，合计最多 40 个规格，达到 160 次请求、已读 64 MiB 或 180 秒后不再启动新请求。调用 `work/read_meituan_gallery.py`、`work/meituan_gallery_cache.py`、`storefront/v2/sync_gallery.py`，依赖 curl、Pillow 和本机图集，按已有私有 gallery_fetch-* 约定落盘。只有两次稳定读取明确空封面且十个空图位才按撤图处理；失败保留同身份旧组，新的未完成组不推进指纹。候选记录 galleryCache 和统计，不记录 URL；图缺失、待重试、归属变化或缺证不得通过试选。
- 手动 `node storefront/v2/shared_night.mjs --trial-switch YYYY-MM-DD` 仅在内存试选，经候选及留存版回读检查；候选缺失、来源不足或核对异常保旧，退出 2。无浏览器请求、不写账、不实际换版、不上传。回归：`work/test_read_meituan_gallery.py`、`storefront/test_sync_catalog.py` 与 `storefront/v2/sync_versions.test.mjs`。小程序调试副本 `outputs/xingban_mini_local` 选择「本机留存商品」，仅开发者工具 local=1 可读本机 11696，非手机预览。

## 2026-12-13 共享夜间商品表（取代下文仅在健康日结中保存观察的限制）

- D 盘主目录的原 Night、Weekly、NightRecovery 仍走 `agent/run_sync_and_notify.ps1`。仅实际昨日夜间同步且未跳过库存、未试算时，在飞书在线预检前调用原 `work/sync_meituan_inventory.ps1 -PrepareNightOnly`。准备阶段不入财务事务，复用原导出互斥和本店浏览器，尽量附带价格、折扣、起购及分类。正常财务阶段用 -ShareNightExport 复核同一 XLSX，继续原写表、公式校验、回滚和通知。准备失败保留原库存阶段的恢复路径；shared_preparation 和 storefront_handoff 的 started 仅指派发，不代表商城成功。未新增计划任务。
- `work/meituan_inventory_export.mjs` 和 `work/meituan_export_evidence.mjs` 的 --night-day 使用私有 agent/state/night_export_YYYY-MM-DD.{claim,matched,ready}.json：提交前独占、成功任务脱敏指纹、下载完成后文件大小及 SHA-256。原件仍为 D 盘商品库存情况目录的业务日 XLSX。已占用且未就绪时仅可取回原门店、同任务指纹和时间的唯一成功项；未知提交或原表被替换需核查，禁止删标记重提。无原始任务号、链接、登录资料。手动导出不纳入。禁止盲目运行生产者。
- `storefront/v2/shared_night.mjs YYYY-MM-DD` 是仅限本机的独立消费者（后台派发或失败后单独补跑），依赖 Node、捆绑 Python、openpyxl、Pillow、原浏览器代理、已登录的本店商品页和本机基准。经 trial_sync.py --shared、check_night.py、work/check_meituan_export.py 只读校验原表、本店下载历史元数据、全量规格和分类；不再下载整表，不读取健康日结来决定是否运行。只对同身份、同父商品、同序来源复用 12/12 基准和 12/13 私有试跑增量图，不刷新新图。本机 outputs/customer_storefront_preview/shared_night_业务日_原表摘要/ 下 running.pending 独占，candidate.json 为私有候选，result.json 为最后写入的核对摘要：checked、review 或 failed；残留锁先核查进程，禁止盲删。成功及待核不自动覆盖。未签发交付凭证，不接触账表、不变更美团商品、不通知、不发布、不替换留存。仅替代此前关于本机夜间候选的限制，不改变其他试验和上线边界。
- 离线回归：work/test_night_sync_recovery.ps1（按告警内容区分两处配送费循环，不改账务行为）、work/test_meituan_export_evidence.mjs、storefront/test_sync_catalog.py、storefront/v2/sync_versions.test.mjs。真实跨日首次验收仍待 12/14 凌晨自然运行。

## 指定补货与历史订单利润复核（公开脱敏版）

- `work/backfill_confirmed_public.ps1`：从一次性补录脚本提取的离线预演，按稳定商品 ID、日期依次计算入库均价、指定订单成本差额及线下销售与赠品。手工运行 `pwsh -NoProfile -File work/backfill_confirmed_public.ps1`。
- `work/verify_box_cost_public.ps1`：按期初和销售流水核对整盒转单件的均价及剩余库存。手工运行 `pwsh -NoProfile -File work/verify_box_cost_public.ps1`。
- 仅依赖 PowerShell 7；两份公开脚本仅读取内置合成数据、输出核算结果，不访问平台、不读私有账本、不接受写入参数。真实单据、经营数据、事务记录及本机写入版不得公开；专项写入不可盲目重跑。

## 接手时的阅读顺序

1. `AGENTS.md`：必须遵守的业务边界、财务口径和操作规则。
2. `SYSTEM_MAP.md`：系统结构、功能入口和脚本用途（本文件）。
3. `README.md`：新电脑恢复、授权和验证流程。
4. `agent/README.md`：飞书消息桥、定时同步和日常运维细节。

如果代码行为和文档不一致，先停止真实写入，查明差异并同步更新代码、测试和本文件，不能凭记忆执行。

### 退款金额按商家结算复核

- 单笔售后已在美团财务「订单查询」核对到商家冲回时，用 `agent/refund_adjustments.ps1` 的 `Set-RefundMerchantSettlement` 按订单号和退款记录号单独保存商家冲回及其来源。顾客退款、原预计商家收入、商品数量和既有退货状态保持不动；后续订单同步只刷新顾客侧记录，不用顾客退款金额覆盖已核对的商家金额。没有财务凭证的退款不改变原有自动流程。本次在财务事务下仅校正指定订单收入、状态、备注和当月简账对应行，不重放库存、不修改美团、不重跑全量同步。离线回归：`work/test_refund_merchant_settlement.ps1`。
- `work/repair_returned_refund_20261204.ps1` 是 12 月 4 日美团 4 号单的专项纠正：默认只读预览；仅在店主确认一袋 KW1010 已回到可售库存、财务原收与冲回金额均有证据、且两个售后记录唯一匹配时使用 `-Apply`。保留已取消申请作证据但排除其收入、退货和确认提醒；仅更新有效售后、该订单与商品的成本、对应 SKU 的账面数量、12 月收入的目标行，并回读校验日结。不改美团、不发起退款、不新增已存在的配送费，禁止盲目重跑。`agent/refund_adjustments.ps1` 和 `work/sync_meituan_orders.ps1` 从后续回查中保留该核对结果；仅跳过同一已核对记录、同样撤销状态的旧提醒，不压掉其他状态变化。离线回归：`work/test_refund_merchant_settlement.ps1`。
- 本机已验收：该单商品成本 80→0、KW1010 账面数量 0→1，商家财务冲回 ¥97.91、净订单收入 ¥0.00，首次配送费仍为 ¥7.26；订单、商品、12 月收入与日结公式校验通过。原日结还有其他单待补成本，保留原来的未定稿状态。只读复查返回已纠正，不需再执行。

## 数据与代码边界

| 内容 | 位置 | 是否进 Git | 说明 |
|---|---|---:|---|
| 程序、测试和说明 | 本仓库 | 是 | 换电脑后从 GitHub 恢复 |
| 飞书经营账、SKU 主表、驾驶舱 | 飞书云端 | 否 | 重新授权后连接原表，不从 Git 恢复 |
| 工作簿绑定 | `work/*_meta.json` | 否 | 新电脑由 `.example.json` 复制后填写 |
| 运行状态 | `D:\PetstarData\state` | 否 | 幂等、待确认、事务、诊断；需单独离线备份 |
| `agent/state` | 目录联接 | 否 | 指向 `D:\PetstarData\state` 的兼容入口 |
| 美团登录态和店铺绑定 | 本机 Chrome / 本地状态 | 否 | 只使用已验证的“宠速星宠物用品店”Chrome 资料 |
| token、二维码、Cookie | 本机授权目录 | 否 | 严禁提交或输出 |
| 导出成品 | `outputs/` | 否 | 本地交付物，可另行备份 |
| 顾客找货独立发布演练包（第 5 阶段，接口草案） | `outputs/customer_storefront_preview/release_trial-*/` | 否 | 每次构建新目录；仅白名单运行文件与摘要清单，不是生产站点目录 |
| 问卷试验库及其附属文件 | `outputs/customer_storefront_preview/survey_persistence_trial/` 或系统 `tmpdir()` 下匹配的独立临时目录 | 否 | 仅合成答卷，不接商品或财务库；Git 忽略不等于操作系统访问权限 |
| 目标机问卷权限试验目录 | Linux `/var/lib/petstar-survey-trial/`（合成试验，不是正式库路径） | 否 | `runtime/` 仅运行账号 `petstar-survey`，`owner-export/` 仅店主登录账号 `ubuntu`；测试文件已清理 |

## 待开发方案

- 顾客找货第 5 阶段本地独立发布包（本地及回环转发验收通过）：手动用 Node 运行 `storefront/build_release_trial.mjs`，只读本地基础快照及可选的同源已审图集快照，复用 `public_release_rehearsal.mjs` 的对客投影；仅新建独立 `release_trial-*`，不覆盖旧包或已审 HTML。包内固定白名单只含顾客 HTML、问卷静态资源、回环 runner 及其运行模块和摘要清单，不复制原快照、审批表、数据库或店主导出。
- 手动从包内运行 `run_release_trial.mjs`（Node 标准库）：启动前核对可信本地包的固定文件清单和摘要，不一致即拒绝监听，保留上一版；只绑定 `127.0.0.1`，读取包内运行文件，问卷只写进程内存，不接库、无读取或导出答卷的路由。回环 HTTP 只模拟 HTTPS `.test` 顾客来源（不启 TLS）；以原始 `Host` 和问卷 POST 的浏览器 `Origin` 校验，任何 `Forwarded` / `X-Forwarded-*` 都不作为信任依据，代理不得改写浏览器 `Origin`。专项 `node --test storefront/release_trial.test.mjs`；本地验证不操作现有 Nginx、真实域名或公网。正式接入、部署和真实回收须另获店主确认。详见[第 5 阶段演练](design/customer_storefront_plan.md#第-5-阶段第二步本地独立发布包与回环转发演练)。
- 目标机隔离 Nginx 试验：以非 root 试验账号、独立私有 `TMPDIR` 和已安装的 Nginx 绝对路径运行 `PETSTAR_TRIAL_NGINX=/usr/sbin/nginx node --test storefront/release_nginx_trial.test.mjs`。依赖 Node 标准库和现有 Linux Nginx；测试只在独立临时目录构建合成包、写临时配置，启动自有的回环代理和 Node 进程，退出后只清理本次文件。不读取、修改或重载现有 Nginx；禁止连接公网、占用 80/443、接入生产数据或把此测试作证书验收。目标机实跑通过，旧站主进程与监听不变；不设环境标记时该测试默认跳过。见[开发计划](design/customer_storefront_plan.md#第-5-阶段第三步目标机隔离-nginx-实测)。
- 首版顾客入口口径：店主已确认链接及二维码可转发、接收者无需登录；问卷为可选入口，不提供答卷查询或明细下载。正式域名、实例备案资格、TLS、实际站点及问卷限流仍待验收。此决定只调整对客需求，不授权购买、提交备案、变更 DNS/Nginx、公开发布或开启真实回收。见[顾客访问口径与上线前置](design/customer_storefront_plan.md#第-5-阶段第四步顾客访问口径与上线前置)。
- 单一公网 IP 白名单直连内部试验（授权网络外部验收通过，真机扫码待验）：经许可核对并替换腾讯云 TCP `18481` 唯一试验规则来源，Ubuntu 仅临时放行相同的单一 IPv4（`/32`），先配置自动撤销计时器再放行。以专用私有目录的 `storefront/run_direct_trial.mjs` 副本启动 Node，先核对发布包，再用 `directTrial` 校验本机绑定、原始 Host/Origin 和 TCP 直连对端。合成答卷只写进程内存，HTTP 禁填真实资料，无读取或导出路径。进程最多 30 分钟；云规则需检查并手工撤除。禁止盲目重跑、扩大来源、不改 Nginx、80/443 或持久 UFW 配置。二维码仅在 Git 忽略的本地产物目录，实际出口及二维码不进 Git。见[单 IP 白名单直连试验](design/customer_storefront_plan.md#第-5-阶段第五步单-ip-白名单直连内部试验)。

- 顾客找货第 4 阶段本地试填：`storefront/survey_preview.mjs <已验候选页> [端口]`（Node 标准库、Vanilla HTML/CSS/JS）手工监听 `127.0.0.1`，只读已验 `reviewed_preview.html`；`POST /api/survey` 校验、规范化和判重。CLI 默认仅内存保存最多 200 份，退出清空，无读答卷 HTTP 入口；`count()` 只统计内存试填。
- 顾客找货第 4 阶段[本机合成答卷持久化试验](design/customer_storefront_plan.md)：手动专项测试或本机程序调用 `storefront/survey_store.mjs` 的 `openSurveyTrialStore()`（Node 内置 `node:sqlite`），仅通过 `startSurveyPreview(..., { trialStore })` 的第三个参数注入，CLI 无数据库参数。仅接受 `outputs/customer_storefront_preview/survey_persistence_trial/` 或系统 `tmpdir()` 直属的 `petstar-survey-trial-` 加 6 位字母或数字的已存在试验目录；不初始化外来文件、不迁移。测试直接回读试验库核对并发、丢回执后正常关闭重开和临时锁失败；入口 `storefront/survey_store.test.mjs`、`storefront/survey_preview.test.mjs`。不接真实答案，不联网、不部署、不启用定时或自动清理。
- 顾客找货店主试验报告：手动运行 `storefront/survey_owner_report.mjs --db <既有本机试验库路径> --from YYYY-MM-DD --to YYYY-MM-DD`（使用 Node 运行），只读汇总，按北京时间日期包含首尾；`--csv` 输出至标准输出，`--include-suggestions` 只能与 `--csv` 合用。CSV 只进店主私有文件，不进共享终端日志、Git 或顾客页；入口 `storefront/survey_owner_report.test.mjs`。正式运行账户权限、错误分类、目标机备份还原和部署尚未验收；本机合成库专项结果见下一条。
- 顾客找货第 4 阶段第三步（2026-12-11）：[异常退出与备份恢复验收](design/customer_storefront_plan.md#第-4-阶段第三步异常退出与备份恢复验收)。修复前已提交答卷强退后仍可去重，合成备份还原通过；未提交事务留下热回滚日志时，可写打开被只读预检的 SQLite `776` 拦截。诊断仅写新合成库及副本，原诊断证据保留。专项诊断禁止对既有库或正式库盲目重跑、手动删除原日志、联网、部署或接收真实答卷。
- 第三步补修：`storefront/survey_store.mjs` 的 `openSurveyTrialStore()` 仅在可写打开本机合成库且只读预检报 `776` 时启用可控恢复。依赖 Node 内置 `node:sqlite`，读取原库及日志，在系统临时目录写新探针来验证回滚后结构与完整性；重核原库和日志字节后才让 SQLite 原生恢复。每个恢复文件限 16 MiB，店主报告不触发恢复，不初始化外来库或空文件、不迁移。回归入口 `storefront/survey_store.test.mjs`。
- 目标机权限试验：经店主批准，通过 SSH 在目标 Ubuntu 创建密码锁定、无交互登录和无管理员组的 `petstar-survey`，手动用 Node 内置 SQLite 和四个非 root 身份核对合成库、回滚日志、备份、店主 CSV 的实际读取权限。父目录 `0711`，私有子目录 `0700`，合成文件 `0600`；只有对应账号能读取相应文件。仅新建试验身份和目录，合成数据已清理，不部署服务、不改防火墙、不接真实数据。一次性创建与验收禁止盲目重跑；见[开发计划](design/customer_storefront_plan.md#第-4-阶段第四步目标机权限验收)。
- 目标机备份还原试验：通过 SSH 手动以 `petstar-survey` 身份在既有私有 `runtime/` 下新建隔离目录，使用 `storefront/survey_store.mjs` 和 Node 内置 SQLite `backup()`，备份、还原均写新文件。完整性、合成答卷逐条对比及还原后去重通过，源库与备份不变。测试只清理本次新建物，不启动服务、不接真实答卷、不修改已有库或配置；禁止对现有库盲目重跑。见[开发计划](design/customer_storefront_plan.md#第-4-阶段第五步目标机合成库备份还原)。
- 目标机 HTTP 读路径试验：手动运行 `node --test storefront/survey_http_boundary.test.mjs`（Node 与内置 SQLite）。目标机用 `petstar-survey` 在私有试验目录复跑，只在随机回环端口提供顾客页面与合成提交，核对库、实际回滚日志、备份与 CSV 不可通过 HTTP 读取；退出只清理本次合成文件和临时模块。目标机 Nginx 已在使用，80/443 有监听；只读核对，未接入或修改 Nginx。不许将试验目录放入站点根目录或把此测试当成公网验收。见[开发计划](design/customer_storefront_plan.md#第-4-阶段第六步目标机回环-http-读路径验收)。
- 顾客找货第 3 阶段第十四步：用已核对的 12 月 11 日真实 XLSX 手工本地预检，经 `import_catalog.py` 的 `build_snapshot()`（Python/openpyxl）、`rehearse_gallery_sync.py`（Python/Pillow）、`public_release_rehearsal.mjs --review-preview`（Node）构建新候选。产物和 22 个无货号规格的店主核对清单仅写 Git 忽略的独立 `catalog_candidate_20261211-olnmu2iw/`；820 个列表结果，31 项审批图集按实际跨日快照承接。手机宽度离线通过，原文件不写，不联网、不写账、不定时、不部署；见[开发计划](design/customer_storefront_plan.md)。
- 顾客找货第 3 阶段第十三步：店主单次授权下手动测试本店「下载全部」及商品图片/规格图字段。提交门店、回执任务、成功记录、正常下载链接与落盘字节逐一对上；`storefront/audit_catalog_exports.py --dry-run`（Python/openpyxl 只读）验证 1,351 个规格覆盖凌晨版全部 1,329 个。图片列只有存在标记或少量规格图链接，不能批量提供主图/图集。仅在 Git 忽略目录保留原样文件；范围证据未绑定到可机器复核的成功记录，未签发凭证、未改商品库存或飞书、未替换顾客页、未启用定时。过程见[开发计划](design/customer_storefront_plan.md)；现场试验禁止盲目重跑。
- 顾客找货第 3 阶段第十二步：经店主允许的本店商家页手工只读复核，成功任务 12 月 11 日 00:03:04 的正常下载字节与本地凌晨库存原表 SHA-256 一致；当前「下载全部共 1081 个商品」是商品数，其范围未绑定至该历史任务。字段弹窗有商品图片、规格图和独立图文详情，实际列内容仍待验证。见[开发计划](design/customer_storefront_plan.md)。不保存下载地址，不发起新任务、不发凭证、不修改商家、飞书或顾客页，不启用自动换版。
- 顾客找货第 3 阶段第十一步：12 月 11 日凌晨真实导出使用 `storefront/audit_catalog_exports.py --dry-run`（Python/openpyxl 只读）、快照保护及 `storefront/public_release_rehearsal.mjs`（Node 标准库）手工验收，覆盖 1,324 → 1,329 个规格、31 项审批图集承接、同日异内容保旧及损坏页回滚。原文件和原顾客页不写，仅在 Git 忽略目录生成本机对照；参见 [开发计划](design/customer_storefront_plan.md)。本机日结报告 `new_export` 不等于找货页全店凭证。不运行旧库存写账入口，不联网、不定时、不上线。
- [顾客找货网页开发计划与讨论记录](design/customer_storefront_plan.md)：登记本地原型、首批取图、商品同步、5 题问卷、服务器内测和正式扫码上线的阶段状态、依赖、试验与验收口径；第 3 阶段本地同步、原表预检、成功下载凭证校验和第四步隔离下载收尾交付包均通过离线验收，真实下载来源尚未接通。第 2 阶段取图与审图仍未完成。
- 商品同步离线演练（第一步已通过独立验收）：手动运行 `python -B storefront/rehearse_catalog_sync.py <旧批JSON> <新批JSON>`（Python 标准库），只读两份既有本地商品快照，按规格 ID 汇总差异；批次接受、失败保旧和重跑只操作独立临时验收状态，持久产物仅为 Git 忽略的 `outputs/customer_storefront_preview/catalog_sync_rehearsal/report.md`。验证入口为 `storefront/test_rehearse_catalog_sync.py`；Python、Node 回归和真实两批演练均通过。无记录不作下架，试跑归组不作父商品证据；不改源快照、生产商品快照或经营数据，不访问美团、飞书或网络，不建数据库、不部署、不启用定时任务。
- 原始 XLSX 发布前预检：手动运行 `python -B storefront/audit_catalog_exports.py <旧批 XLSX> <新批 XLSX>`（Python + openpyxl 只读），按 `sku_id` 检查「商品下载」的读取完整性、前批覆盖及显式售卖状态。唯一持久产物为 Git 忽略的 `outputs/customer_storefront_preview/catalog_export_preflight/report.md`；`--dry-run` 只打印，专项入口 `storefront/test_audit_catalog_exports.py`。12 月 6 日 → 7 日每批 1,323 个 SKU（812 售卖中、511 已下架），无上下架变化；另用真实历史批次验证同货号两个规格一下一上及新增规格。前批缺席、未知售卖状态或关键字段异常只报停，不作下架、不改任何版本。结构及前批覆盖通过不证明平台全集，也不自动发布。不改 XLSX、商品快照或经营数据，不调用美团、飞书或旧库存写账脚本，不联网、不建数据库、不部署、不启用定时任务。
- 下载成功凭证离线检查：手动运行 `storefront/verify_catalog_delivery.py`（Python 标准库），读取本地可信 v1 凭证和正式导出字节，按独立输入的预期门店、业务日期和接受时间窗核对当次全量新导出及大小/指纹。失败退出，仅读不写，既不创建成功凭证也不执行原表预检、发布或计划任务。专项 `storefront/test_verify_catalog_delivery.py` 验证旧文件回退、半成品、时间边界、错店/错日及文件被替换；真实下载端尚未产出此凭证。
- 第 3 阶段第四步：隔离的下载收尾交付包（离线验收已完成，真实来源未接通）。`storefront/finalize_catalog_download.py` 提供 `finalize_catalog_download`，仅可信调用方在进程内调用，无 CLI。调用方须预置私有本地目录；Windows 使用运行账户 `LOCALAPPDATA` 下的私有子目录，由上层运行时确认 ACL。仅使用本次绑定的 `.partial` 和可信下载事件，按同店同日成对交付正式 XLSX 与 `receipt.json`，不覆盖已有交付。不访问平台、不运行旧飞书链 `work/sync_meituan_inventory.ps1`（读取阈值、写库存快照并可能建档），不改经营数据、不启用计划任务、不部署。
- 第四步最终验收约束已通过离线验证：可信调用端独立提供本次提交的 `expected_task_key`，不从待验下载证据回填；证据任务键须与之匹配，防止同一接受窗内重放另一任务的证据。真实接入前须用实际运行账户在实际目标目录验证私有 ACL 与同一文件系统内的目录原子改名；改名失败即报错，不生成成功包，不降级为非原子复制。归档结构检查不能替代原表内容预检；交付后仍须对同一 SHA-256 的正式 XLSX 做内容预检，通过才进入本地发布演练。
- 第四步离线验收（专项 `storefront/test_finalize_catalog_download.py`）：Python、Node 回归通过，覆盖同窗另一任务证据重放、Windows `LOCALAPPDATA` 边界和凭证 `chmod` 失败后的清理与原错误保留。12 月 7 日真实导出字节配模拟下载事件，成对交付、v1 回读校验和拒绝覆盖均通过，主助手也用实际历史字节配模拟事件复跑通过；已知旧任务、并发归属歧义、缺完成时间和截断 ZIP 均未产生成功包。离线通过不代表已取得真实平台来源证据。
- 旧链真实来源缺口（静态复核）：`work/meituan_browser_context.mjs:129–139,159–175` 验店名而非平台门店 ID，复用页导航后没有复核；`work/meituan_inventory_export.mjs:226–239,278–293,331–375` 有「下载全部商品」入口并验证字段，但没有同一任务的全量范围证据；`:398–435` 按时间和组合键近似挑选，可能接到旧任务或并发任务，不能证明唯一新任务。传入文件、并发复用和旧文件回退都不能签发一次新下载的成功凭证。
- 第 3 阶段第五步只读预查（12 月 10 日）：登录商家中心「门店授权」核实一间授权门店和平台门店 ID，可作独立预期值；「下载全部商品」的历史窗口只展示最近 10 条，既有成功任务文案为「下载搜索商品」，所查行没有可用任务 ID、门店 ID 或范围列。历史任务不签发凭证。本轮未提交导出、未下载、未改经营数据。下一步须单次隔离验证当次提交 → 同一任务 → 下载文件及门店、范围的关联，再验私有目录与原表内容；未能证明继续保留上一版。详见 [顾客找货网页开发计划](design/customer_storefront_plan.md)。
- 第 3 阶段第六步真实导出验证（12 月 10 日 18:46）：通过已登录页面只提交一次，独立门店 ID、提交回执任务 ID、成功记录 `id` 和可见下载链接已逐一核对一致；任务 `type=0` 且名为「下载搜索商品」，本次无明确范围证据，不认定全店。不重复提交、不签发凭证、不发布；保留顾客快照。无新增平台脚本、计划任务或飞书写入。
- 第 3 阶段第七步真实文件预检（12 月 10 日）：只下载上一步已生成的同一文件到忽略目录；使用 `audit_catalog_exports.py --dry-run` 与 12 月 7 日顾客页对应原表按规格 ID 对照。1,324 个规格覆盖旧批全部 1,323 个，新增 1 个在售、没有明确上下架变更；两批指纹读前读后一致。可作本地候选预览输入，不证明平台全店、不签发自动来源凭证、不替换顾客快照或改历史报告，不开定时或写账。
- 第 3 阶段第八步本地候选（12 月 10 日）：以同指纹 XLSX 和已核对的规格归组清单，在隔离目录运行现有 `import_catalog.py --variant-groups` 与 `preview.mjs --variant-pilot`，候选 HTML/JSON 只留在 Git 忽略的 `outputs/customer_storefront_preview/catalog_candidate_20261210_184616/`。目标数据 813 个在售规格、793 项列表；390px 浏览器验证新增、折扣、缺货过滤、分页和多规格，65 项回归通过。12 月 6 日主预览和 12 月 7 日多规格版指纹不变。无联网、飞书写入、平台库存修改、发布或定时。候选仅供本机查看，不可直接发布。
- 对客白名单及发布/回滚演练（第九步）：手工 `node storefront/public_release_rehearsal.mjs <旧批 JSON> <新批 JSON>`（Node 标准库和既有静态模板）。只读经过预检的本地快照，重建对客字段并在 Git 忽略的 `outputs/customer_storefront_preview/public_release_rehearsal-*` 新目录独立生成页面和校验报告；以整文件指纹和同目录原子改名演练切换、拒绝损坏候选和回滚。平台规格／归组 ID、隐藏批量档、报价核对备注、精确库存和未验收图片均不打包。12 月 7 日 → 12 月 10 日实测；回归 `storefront/public_release_rehearsal.test.mjs`、离线手机宽度通过。只操作本轮演练文件，不替换现有预览和快照、不发外链、不联网、不改账、不部署、不启用定时任务。
- 图集本地试跑：`storefront/catalog_gallery.py`（Python + Pillow）手动只读取在本机核对过的商家展示图清单和基础快照，以规格 ID、四位货号、规格三项拦截串图，输出独立的试跑快照；`node storefront/preview.mjs --photo-pilot` 校验快照指纹后生成独立 HTML，列表只用主图缩略版，详情按原顺序翻图。图源、清单和产物只留在忽略目录，未访问美团或飞书、未改账、未启用定时任务或部署。已用 KW1054 真实 4 张图完成手机宽度离线验收；回归入口 `storefront/test_catalog_gallery.py`。
- 多规格与图集审核本地试跑：手工运行 `storefront/import_catalog.py --variant-groups` 读取库存导出和已核对的规格归属清单（Python + openpyxl），由 `preview.mjs --variant-pilot` 生成单商品多规格预览。按规格保留价格、库存状态及起购数，未证实归属不按货号合并。`storefront/photo_review.py`（openpyxl 只读、Pillow）读取本地候选图集清单及规格快照，`build_photo_review.mjs`（捆绑的 artifact-tool）生成含首图、来源及张数的 Excel；填写后用 `photo_review.py --apply` 回读，绑定目标/来源规格与整组展示图版本，批准后挂首图和展示图，由 `preview.mjs --review-pilot` 输出独立预览。只读本地输入，产物只写 `outputs/customer_storefront_preview/`，不访问平台、不改账、不启用定时同步或发布。验证入口 `test_variant_sync.py`、`test_photo_review.py`。
- 12 月 8 日商家界面复核及全店图源方案见 [讨论记录](design/customer_storefront_plan.md)：核对同货号跨商品和同商品不同规格的证据，剩余样本 6 个图集现场加载、2 个待复查。此轮只读检查现有页面，未部署采集器、未新增图片或写美团。扩展按 40 个规格先行，规格与图像内容均通过后才分批扩大。
- 首批图集队列：`storefront/prepare_gallery_batch.py <选定规格ID JSON> <已有候选清单> <历史预览报告>`，手动用本地多规格快照与既有证据生成最多 40 个规格的本地清单及可交给 `photo_review.py` 的图集清单。不把历史预览当已保存图片、不按货号借图、不覆盖已生成的补录清单；只写忽略的找货预览目录，不访问美团或飞书。测试入口 `test_prepare_gallery_batch.py`。
- 首批图集按新快照复核：上述入口加 `--refresh-from <新快照 JSON>`，候选清单须传完整旧批。依赖本地快照、旧批及 `photo_review.py` 的图片核验；只在旧清单所在忽略目录新增带日期的清单和报告。改码、改名、规格或共用图来源变更单列复核并且不迁移图片；新快照未收录、隐藏或无有效货架的仅列报告，不据此判定下架。12 月 10 日实跑发现绿色 M 号宠物窝由 KW5018 改为 KW6023，隔离后其余 39 项身份不变；仅 KW1054 的 4 张图可审，未批准。专项回归 `test_prepare_gallery_batch.py`；不改 Excel、原快照或顾客页，不访问平台或启用自动采图。
- 独立图集审核：`photo_review.py <清单> --isolated-snapshot <预检快照 JSON>`（Python、Pillow、openpyxl 只读）在清单同目录生成审图输入，再用 `build_photo_review.mjs <依赖桥接目录> <批次目录>`（Node、捆绑 artifact-tool）生成嵌入首图的 Excel；回填时同样使用独立路径，不覆盖旧审核、快照或顾客页。12 月 10 日按一次性许可人工核验商家展示图，KW1010（5 张）、KW6017 沙发贴（7 张）、另一 KW6017 灰色猫包（3 张）在 `outputs/customer_storefront_preview/gallery_intake_20261210-nH8nCq/` 单独待审。审批绑定具体规格、来源和整组图片版本。该脚本只读本地，不自动取图、不发布、不跑定时、不写商家或飞书。
- 审批后的对客字段本地预览：在上述独立批次以 `photo_review.py --isolated-snapshot … --apply …` 读取店主决定、校验图集和身份并生成审批快照，再手工运行 `public_release_rehearsal.mjs --review-preview <同一基础快照> <审批快照>`（Node 标准库）。核对无图基础快照指纹和规格身份，按白名单重新构造网页数据，唯一 HTML 产物为批次内 `reviewed_preview.html`，不覆盖。12 月 11 日实用店主批准三组共 15 张，在离线手机宽度验收原顺序、重码隔离、缺货过滤、未批准的 KW1054 仍占位，以及无内部 ID、外链或脚本错误。普通构建仍拒绝带图；不替换默认快照、不联网、不写账、不启用采图或发布。测试 `public_release_rehearsal.test.mjs`。
- 本店美团低风险只读边界（12 月 11 日店主确认）：按 `AGENTS.md`，在本次任务范围内可直接访问已登录商家端，只读核对商品、规格并保存展示图到忽略的本地批次；写入、新增、删除及有较大影响的决定先确认。首批其余 5 个优先规格通过已见预览核对，实际取回 4 套商品图、19 张不同 JPEG，KW2099 两档为同商品并将 10 条档标成拟共用。清单和现有 `photo_review.py --isolated-snapshot` 验证产物在 `gallery_intake_priority_20261211-vUPMg8/`，待后续集中送审。不保存详情长图，不修改美团或发布，对客页不变；未设置自动采图任务。
- 首批余项图源核对（12 月 11 日）：只在本店商品列表与规格提示核对身份、读取高清展示预览，手工触发后写入 Git 忽略的 `outputs/customer_storefront_preview/gallery_first_batch_20261211-Y6nEho/`。21 个规格取回 91 张可解码、去重的原图，以现有 `photo_review.py --isolated-snapshot` 校验 18 个候选；错规格和超上限保留原图但不送审。此为阶段取证，不设置自动采图、不写美团、飞书或顾客页。集中审核另行生成。
- 首批集中图集审核（12 月 11 日）：同日补核 KW2126 洁齿棒与 KW6023 绿色宠物窝；将原 24 个待审规格、两项补图、KW2099 的 20 条拟共用档及原图完整的 KW1107 鸭梨犬粮合并为 28 项。图片复制后按指纹核验；用现有 `photo_review.py --isolated-snapshot` 和 `build_photo_review.mjs`（Python、Pillow、Node 及捆绑 artifact-tool）在 Git 忽略的 `outputs/customer_storefront_preview/gallery_review_first_20261211-zZWZIC/` 生成一张 Excel。此前 3 项审批不重送，缺可信图项不入表，不修改现有顾客页或后台。`catalog_gallery.py` 与 `public_release_rehearsal.mjs` 的单规格本地试跑上限同步设为 10 张，以接纳真实 9 张的犬粮整组；文件、像素与网页体积上限不变，不扩为全店采图或部署。
- 首批真实审批合并（12 月 11 日）：`photo_review.py --isolated-snapshot … --apply …` 只读已填 Excel、原图与基础快照，写独立审批快照；`public_release_rehearsal.mjs --review-preview <基础快照> <主批审批快照> [其他审批快照...]`（Node 标准库）可合并同一基础批次、互不重叠的已挂图规格，重叠或来源不一致时停，不按货号合并。生成主批次内 `reviewed_preview.html`，按字节去重内嵌图但保留每组顺序及 12 MiB 图片预算。实际回填 28 项加样本 3 项为 31 项、154 张详情展示图（含共用），390px 离线验证 168 个去重图像资源可解码。原表和预览不改，不写平台、不开定时、不部署。回归入口 `public_release_rehearsal.test.mjs`。
- 商品同步中的图集承接离线演练（第 3 阶段第十步）：手工运行 `storefront/rehearse_gallery_sync.py <旧无图快照> <新无图快照> <已审独立批次目录> […]`（Python、本地 Pillow、现有快照及审图校验模块）。校验旧审批来源指纹、审图核对码、现有本地图的字节与顺序，并对照新旧目标规格及明确共用图来源；只读基础快照和审批产物，写入 Git 忽略的新 `gallery_sync_rehearsal-*` 子目录，供既有 `--review-preview` 验收。实际 31 项审批配模拟下一批，27 项原样保留、4 项不沿用，390px 验收；`test_rehearse_gallery_sync.py`。没有真实新批次或全店覆盖证明，不用快照缺席断定平台下架，不改现有顾客页、不联网、不自动采图、不启用定时或部署。
- [`storefront/index.html`](storefront/index.html) 是样本静态入口。全店版手工运行 [`storefront/import_catalog.py`](storefront/import_catalog.py)（Python + openpyxl）只读指定本地美团「商品下载」工作表，校验后替换最小化快照。默认不使用对货表；`--photo-workbook` 调用 [`storefront/product_photos.py`](storefront/product_photos.py)（Pillow）仅作可选本地试配。正式图源优先验证美团本店商品接口授权，并未接入。再运行 `node storefront/preview.mjs --full` 生成全店单文件 HTML 与店主价格核对表，产物只写 `outputs/customer_storefront_preview/` 忽略目录。搜索覆盖快照，每页 30 项；四位货号首位 1–6 直接显示「X号架」，其他显示待确认；不展示批量价或后台导出说明。原始导出、图片匹配用内部码、库存数量、成本、订单和客户数据不打包。离线测试见 `storefront/README.md`。不得调用经营工具、改账、开启计划任务或对外发布；活动条件、图片授权、问卷、定时同步和部署另行验收。

## 本轮维护登记

- 2026-12-13 商城开发试跑：在 D 盘主目录手动运行 `node storefront/v2/trial_sync.mjs YYYY-MM-DD [等待秒数]`，0–600 秒后进程内仅执行一次（不注册任务）。`trial_sync.py` 通过私有管道组合最近健康日结、同日原表、历史下载和已授权美团本店商家页的只读全店核对；依赖现有 web-access、Python、openpyxl、Pillow 与本机基准图。需先核对 Chrome 连接。检查同批规格身份、归属、分类及图序，结果不完整时不组装；完整时仅内存投影原表字段和能继承的旧图。共用 `sync_versions.mjs:verifyCatalog` 检查分页、库存、图片、规格可达性，另回读留存；待核返回 2，执行失败非零。无论退出码均不代表交付、最新图片已下载或发布。不触发日结、新建导出、签发凭证、写账、推送或覆盖商城。回归：`storefront/test_sync_catalog.py` 与 `storefront/v2/sync_versions.test.mjs`。
- 2026-12-13 需求存档演练更新（替代下方单条试样入口说明）：`node storefront/v2/trial_owner_wishes.mjs` 用 Node 内置 SQLite 及两条预审合成样本在回环启动两次 `preview.mjs`，注入仅供演练的 recordFixture；每轮新建既有私有目录 `outputs/customer_storefront_preview/survey_persistence_trial/wish-demo-<uuid>.sqlite`。只存独立随机键、日期、来源与预审品牌和商品需求，不关联顾客，无到期清理。手动 `node storefront/v2/owner_wishes.mjs [起日 止日]` 在本机交互终端只读最近一轮样本，以北京时间日期过滤，禁止重定向。普通预览和小程序不存原文，不开读取接口，不使用真实资料或生产库、不改表结构、不迁移、不部署。

- 2026-12-13 15:14 店主授权完成 Windows 入口切换，取代下方“工作副本”阶段：本机 `D:\pet_store\website` 为主目录。11 个 Petstar 任务仅修改执行参数和使用旧项目路径的工作目录，比对触发器、账号和任务设置。9 个有定时触发器，2 个历史授权任务无触发器，不手动运行。整点结束后改入口，不重复跑账。沿用 `agent/run_hidden_scheduled_job.vbs` 及 `run_hidden_watchdog.vbs`，后者经 `ensure_lark_event_bridge.ps1` 检查 `lark_event_bridge.ps1` 和 `codex_chat_bridge.py`。旧进程已退出，D 盘监听私聊唯一订阅，沿用既有 `D:\PetstarData\state` 消息去重和恢复机制。禁止同时启动 C 盘副本、覆盖配置或重放消息。不要用全量注册脚本做路径替换。
- 同步由本机 Windows、已授权商家 Chrome 资料与飞书执行，不依赖网站进程。库存原表在 `D:\market-research\宠速星\商品库存情况`；图集程序按项目目录定位 `outputs/customer_storefront_preview`，后续必须从 D 盘启动。本次没有新增全店图片定时任务、自动发布或服务器登录态。C 盘旧图片未删除，旧审核目录仍不具备读取权限。上次迁移条目为历史记录。
- `node storefront/v2/trial_owner_wishes.mjs`：按店主要求演练经确认不含个人信息的商品需求原文无固定到期日。只接受内置已核对合成商品文字，依赖 Node SQLite、`survey_store.mjs`、`needs.mjs` 与 `need_guard.js`，每次仅新建 `outputs/customer_storefront_preview/survey_persistence_trial/wish-trial-<uuid>.sqlite`；用独立随机标识模拟重试，关库后只读比对原文。无真实输入、网页读取接口、生产库或定时清理，不打印文字、不上传。正式回收需另验匿名化、告知、私有权限、备份及个人信息处置。

- 2026-12-13 开发工作副本迁入 `D:\pet_store\website`，保留 Git 历史及未提交内容。复制时对 6,719 个文件逐项做 SHA-256 比对，重建了 `agent/state` 及两处印刷产物依赖联接；经营状态仍位于同一个 `D:\PetstarData\state`。旧输出 `outputs/customer_storefront_preview/shop_review_20261212-vornm395` 无读取权限，未迁入。C 盘原件仍被 11 个 Petstar 计划任务和旧工具引用，未迁移系统配置、未删除或停用原项目。禁止双开经营任务、启动第二个飞书监听或直接覆盖两侧文件；切换前须另获确认并核对后续变化。
- 2026-12-13 私域需求试填保护：`storefront/miniprogram/need_guard.js` 纯本地规则，由小程序 `pages/wish.js` 和 Node 网页预览 `storefront/v2/preview.mjs` 共用。小程序仍不发请求；网页 `/api/survey` 对心愿或品牌中常见联系方式返回 422，`needs.js` 提示修改。只限合成资料，规则不能保证识别全部个人信息。`needs.mjs` 在内存存放选项、固定标签、填写标记和进程内随机密钥生成的去重摘要，按 UUID 判重，不在答卷集合保留自由文本，服务关闭时清空。试验包需同时包括 need_guard.js，不依赖外部服务。无读取路由、无真实顾客数据持久化或部署。手动验证 `node storefront/v2/trial_smoke.mjs` 及 `node --test storefront/v2/mini.test.mjs`。

- 2026-12-13 私域需求本机合成验收：用 Node 运行 `storefront/v2/run.mjs` 的交互预览（含 `--open-local`、`--preview-saved`、`--preview-sync`，沿用各模式原有数据与依赖），在同一终端输入 1 回车。仅经营者进程读取本次网页试填内存，`needs.mjs` 统一 UUID 大小写，按固定品类词统计快速求购与需求表心愿，分开显示常购选项、偏好及未匹配数量。同份同类只计一次，不按人数或销量解释。无明细输出、无 HTTP 统计或下载入口、不落盘、不接微信或飞书，不收真实资料、不部署。`node storefront/v2/trial_smoke.mjs` 用合成问卷及心愿在临时回环端口验证来源合并、重试、冲突、品类计数与隐私边界后关闭。

- 2026-12-13 商城店主提醒：`node agent/notify_storefront_owner.mjs YYYY-MM-DD` 仅预览；`--online` 同原 `storefront/v2/owner_check.mjs` 只读比对该店原表、下载历史及图集（Node、本机 Python、已授权商家页与原浏览器连接）。预览不调用飞书、不写回执；有待核项退出 2。只在另行授权后用 `--online --send` 通过 Windows 本机命名管道互斥，核对现有飞书 CLI 默认应用、用户与 `agent/state/lark_user_identity.json` 一致后由经营机器人单人私聊。仅发固定异常摘要及数量，不传商品明细、凭据或表格。核对失败、无成功消息回执或无法保存状态返回错误，不自动重试；发送后保存失败要先查私聊。独立 `agent/state/storefront_owner_notice.json` 仅原子记录业务日、异常摘要和事件摘要，同异常跨日静默、变化再报、完整检查恢复报一次，拒绝旧日覆盖。没有新增定时任务、顾客接口、经营数据或平台写入、发布或自动换版，禁止从网页或财务任务触发。
- `storefront/v2/data.mjs` 在内存生成缺价规格身份摘要，不改变核价表或顾客字段；`sync_versions.mjs` 回读同时统计非默认规格缺图；`owner_check.mjs` 增加日期不匹配、规格歧义及缺图检查，图集问题分布和核价清单变化参与去重。仅检查留存商品，不代表校验或发布新批次。离线回归 `node --test storefront/v2/*.test.mjs work/test_storefront_owner.mjs`，飞书、发送状态及异常转换使用模拟数据。

### 2026-12-13 跨批规格归组、下架与货号复用保护（本机候选）

- 复用 `work/read_meituan_gallery.py --with-categories`（仍要求可信交付和采集批次），依赖已授权的本店 Chrome、web-access、Python、openpyxl 和 Pillow。商品列表核对通过后，分类块增加全表规格到父商品指纹的私有映射 skuParents，含已下架项；随首批本地图集清单绑定日期与原表指纹，不额外读图。只读本店，不新增导出、不记录登录信息或将映射提供给顾客。
- `storefront/v2/sync_catalog.py` 经 sync_gallery 校验分类块和交付绑定，验证映射覆盖全部原表规格。Node 的 `data.mjs` 仅按同批父商品将可单买规格合并，重复或空标签分列；`run.mjs --check-sync` 带可信交付链及上述图集批次可看 variants 汇总。缺少归属时单独的原表检查不是归组验收。`sync_versions.mjs` 对新日期的 `--save-sync` 强制完整归属，上一版本已有映射时拒绝跳批和旧规格换绑，回读包含非首选规格的详情及覆盖率。只写既定本机私有版本目录，不动原基准。旧版本没有映射时不可追溯核验之前的父商品关系。未接入定时换版、飞书或部署。
- 回归：`node --test storefront/v2/*.test.mjs`、`python -B -m unittest discover -s storefront -p "test_sync*.py"`、`python -B work/test_read_meituan_gallery.py`、`python -B work/test_meituan_variants.py`。真实列表与夜间原表只做内存试算，不作为交付凭证。

### 2026-12-13 微信开发者工具：真实多规格与购物车

- 手工运行 `node storefront/v2/variant_preview.mjs <核对文件名> --mini`，依赖下方核对文件、已封存的基准及图集，覆盖校验通过后由 `mini_local.mjs` 的 serveMiniCatalog 绑定 127.0.0.1:11696。端口占用时拒绝启动，不自动切换或停止进程。开发工具使用「本机留存商品」（local=1）。恢复时先停止该预览，再运行 `node storefront/v2/mini_local.mjs`。不改封存数据、微信设置、每日任务和线上服务。
- `storefront/miniprogram/pages/catalog.wxml`、`app.wxss` 在详情中分开可滚动内容和价格/加购区域，多于四个规格时缩短图集展示高度。同步这两个文件至本机验收副本。只读商品接口，加减仅更新模拟器本地购物车，不下单、不改库存、不上传。回归入口 `node --test storefront/v2/mini.test.mjs storefront/v2/variant_preview.test.mjs`，布局另在模拟器验收。

### 2026-12-13 美团父商品与单买规格归组（独立本机验收）

- 手动运行 `python work/check_meituan_variants.py --business-day 2026-12-12`。依赖 openpyxl、Pillow、`check_night.py`、`read_meituan_gallery.py`、已授权 Chrome 本机代理。只读健康日结原表、本店商品列表和封存基准。全量规格身份、在售分类核对成功后，按列表父商品 ID 分组；活跃成员、原始货号、名称、规格、价格、库存、起购数或分类变化的整组不动。只新增 Git 忽略的 `outputs/customer_storefront_preview/variant_check_<sha256>.json`（基准指纹和本机规格关系，不含登录信息或图片地址）；不覆盖、不自动清理。不得新建导出、编辑美团、写飞书、签发凭证或接入计划任务。
- `node storefront/v2/variant_preview.mjs <核对文件名>` 只读该文件、对应留存版和本机图集，内存合并后核验分页、规格及详情；加 `--serve` 用 `mini_local.mjs` 的 serveMiniCatalog 在 127.0.0.1 随机端口提供独立预览。默认微信联调服务、封存版、腾讯云不变，禁止按名称或货号猜测归组、替换基准或直接上线。离线测试：`python work/test_meituan_variants.py` 和 `node --test storefront/v2/variant_preview.test.mjs`。

### 2026-12-13 微信模拟器：图集顺序、模拟规格切换与分页

- `storefront/miniprogram/pages/catalog.js` 打开详情后按请求实例区分切换、关闭和重开；依赖 source.photo 取得回环临时图片，整组按原顺序结算后一次展示可用图，避免首图错位和旧请求覆盖。商品信息先显示，图集需等本组请求完成。只读商品，不写后台。
- `storefront/miniprogram/sample.js` 仅给两份合成猫粮指定规格关系，`storefront/v2/trial_smoke.mjs` 的模拟详情保留样例规格。手动在微信普通编译验证切换，「本机留存商品」验证图集与翻页；`node --test storefront/v2/mini.test.mjs` 检查重复触底、图集乱序及关闭后迟到的响应。仅更新本机验收副本的对应源码，不以名称或货号推断真实归组、不改留存版和微信配置、不上传或发布。

### 2026-12-13 星伴宠物生活馆本机验收副本

- `storefront/miniprogram/source.js` 的 photo、thumbnails 供首页、商品和购物车页面在本机模式使用。仅将固定回环的门头、已校验商品键的缩略图和按序图集通过 wx.downloadFile 读取为微信临时文件，进程内最多复用 64 个路径或请求，失败移出缓存，商品键不符不回填。图集仅打开详情后取，点图用临时路径预览。不放宽回环服务同源策略、不持久化图片、不打包商品。手动回归 `node --test storefront/v2/mini.test.mjs`。本机模拟器已验证首页商品图、搜索、详情首图、加减和金额，非真机或正式发布。
- 店主已允许仅在该副本的 `project.private.config.json` 设 `setting.urlCheck=false`，通过微信开发者工具「本机留存商品」调试 127.0.0.1:11696，取代下方首次拦截时的待确认状态。仅本机测试，关闭该选项可恢复校验，不复制到源码、其他项目或发布环境，不更改微信公众平台或服务器。模拟器购物车试算后恢复初始数量。
- 微信开发者工具实测：重新登录后可打开项目，普通编译显示模拟首页；切至本机留存商品时微信返回 `url not in domain list`。回环接口独立读取成功，不代表模拟器已接入。未改域名校验、未上传，后续调试设置需另行确认。
- `outputs/xingban_mini_local/` 仅存本机微信开发者工具导入副本，根目录为 app.js/json/wxss、业务 JS、package.json 和工具配置，pages/ 为四页 JS、WXML。只从 `storefront/miniprogram/` 按此清单复制；仅副本的 project.config.json 配置店主提供的 AppID，工具私有文件留在本机。源码更新后需同步白名单源码并核对，保留本机配置，不自动清理或提交副本。手动用开发者工具打开该目录，选择「本机留存商品」（local=1）访问 mini_local.mjs 回环服务。无需密钥，不改安全设置、不上传、不发布。

### 2026-12-13 微信开发者工具本机验收入口

- `storefront/miniprogram/project.config.json` 是小程序源码目录的本机导入入口，预设“本机留存商品”编译条件（pages/home，local=1），未预填 AppID；本机项目配置与开发者私人配置由同目录 .gitignore 排除，不将身份或授权入库。只允许读取已启动的本机回环商城，不改客户端安全设置，不预览上传、不发布。微信编译模板与样式检查后，`app.wxss` 调整详情弹层图片与关闭区及首页卡片高度，首页、目录和购物车的 wxml 按比例完整显示商品图。开发工具实际验收记录见商城计划。

### 2026-12-13 小程序本机留存版联调

- `node storefront/v2/mini_local.mjs` 手工只读恢复既有版本，通过 v2 回环预览服务在 127.0.0.1:11696 提供商品、详情、门头和图片。微信开发者工具启动参数 local=1 才接本机数据，`miniprogram/source.js` 只读固定来源；默认仍为模拟数据。保留商品页键，分开存放两种模式的本机购物车，需求仅试用。不得把整包原表、图片、精确库存写入代码或上传，不改美团、旧站或任务。

- 双击 `storefront/v2/open_mini_local.cmd` 选用捆绑 Node（或本机 Node）启动上述服务，端口占用时退出，不替换进程。手工 `node storefront/v2/check_mini_local.mjs` 需该端口空闲，用 wx.request 替身对真实回环 HTTP 分页、分类、搜索、门头、缩略图、图集及试算检查，结束关闭服务；`mini.test.mjs` 离线验证乱序、规格、降级和分开存储。模板与样式可使用本机微信开发者工具附带的 wcc/wcsc 检查，未替代微信客户端验证。旧版“仅模拟商品”说明仅适用于默认模式。

### 2026-12-13 私域商城并行开发与内测边界

- `node storefront/v2/owner_check.mjs YYYY-MM-DD`：店主手动检查业务日日结和本机留存版本，依赖 Node、本机捆绑 Python 和既有核对入口；默认仅本机。`--online` 在原表通过健康检查后串行只读复查已有历史与商品页，依赖已授权商家页及原浏览器连接。输出异常及变更摘要，有待核项返回非零；不创建美团导出、不发布、不替代日结、不发送飞书消息。仅显式指定 `--prices` 时调用 `price_report.mjs` 原有 artifact-tool 工作簿生成器，限留存版与业务日相同、无回退且有缺价时在原私有输出位置新建表。不是当日原表差异报告，不自动写回价格。
- `storefront/v2/preview.mjs`、`needs.mjs` 只接收本机合成需求，汇总仅在服务进程内可用；`storefront/v2/trial_*` 用虚构商品在回环验证新版，不上传真实数据或更改系统配置。微信原生首版 `storefront/miniprogram/app.json` 使用同一合成样例；仅开发工具试用，无账号、交易和库存写入。

- 本机 `storefront/v2/run.mjs --open-local` 的交互终端输入 1 查看本进程需求的去重计数、常购品类和偏好，不显示自由文字。微信开发工具导入 `storefront/miniprogram/`，四页仅使用 `sample.js` 的虚构商品。试算按规格在微信本地存数量，心愿只在内存，不发送；没有正式 AppID、用户系统、支付或真实数据接口。
- `node storefront/v2/trial_smoke.mjs` 只在 127.0.0.1 随机端口做一次合成网页验收并关闭。依赖同目录网页白名单、上级 miniprogram 中的 sample.js 与模块声明。腾讯云独立临时目录 `/tmp/petstar-v2-AVI97j59` 留存试验文件，无常驻服务，无系统设置变动，不得直接对外开放，清理须确认。回归 `node --test storefront/v2/*.test.mjs` 使用桌面预览器配置的 PETSTAR_STOREFRONT_PYTHON；小程序测试仅模拟事件和存储，不代表微信编译通过。

### 2026-12-13 凌晨库存原有下载链的来源记录

- 约定：只沿用已有日结导出，`work/meituan_inventory_export.mjs` 和 `work/meituan_export_evidence.mjs` 在同一页面核对提交前后任务、门店、可用的独立提交返回值及全店界面计数；`work/sync_meituan_inventory.ps1` 在完整 XLSX 落地时补充字节数、SHA-256、完成时间。只通过既有 `inventory_sync.catalog_evidence` 保存摘要，不新增目录或任务，不记录原始编号、链接、请求响应、认证资料。平台全店证明、界面提示、列表核对三者分离，缺证不签发商城凭证。禁止为补证重提导出、改经营表结构或自动上线。

- 触发与降级：由原有日结入口调用，依赖原商家浏览器会话、本店商品页面和已加载的下载历史。只在提交前做稳定性检查；进入提交或跟踪阶段后 Node 不自行从头重试，外层日结重试策略不变。缺独立回执时，唯一的新候选仍可供原库存流程使用，不能作为商城已核验文件；明确跨店、回执不符或无回执且多候选时不任选。复用、回退或摘要生成失败不补造证明。
- 只读回查：`storefront/v2/check_night.py --business-day YYYY-MM-DD` 读取健康日结和原表，检查日期、大小、指纹，并分别报告提交编号匹配、界面数量一致及平台明确全量范围；`work/check_meituan_export.py` 同参数按实际文件内容对应的历史行核对任务指纹。不回写日结，不自动签发或切换。离线测试入口：`node --test work/test_meituan_export_evidence.mjs`、`work/test_check_meituan_export.py`、`storefront/test_sync_catalog.py`；不调用真实下载入口。

### 2026-12-13 商城 v2 既有文件核对和异常图序复核

- 手动 `python -B work/check_meituan_export.py --business-day 2026-12-12`（填日结业务日）。依赖已授权 web-access、curl、Python 和本机 v2 原表模块。仅在自建后台标签打开本店已有历史，读取次日列表中同店的成功商品下载，按行核对任务、门店、时间及唯一文件链接。只通过标准输入交给 curl 限定 HTTPS 主机、限大小、禁跳转读取；仅内存计算指纹，与固定库存目录原表前后 SHA-256 及 `check_night.load_night` 结果对照。只返回候选数、匹配数、唯一时间及健康标记。未匹配、多个匹配或未健康退出 2，输入或读取异常退出 1。仅限当前可见历史，不能作为独立提交回执或全量范围证据，deliveryVerified 恒为 false；不创建导出、凭证或新文件，不记录链接和登录信息，不接日结或定时。离线回归 `work/test_check_meituan_export.py`。
- `work/read_meituan_gallery.py` 扫描、健康日结对照、指定批次采集时，对本批目标异常槽位限量打开缩略图预览（单次至多 4 件，浏览器可能读取图片），只点取消。仅当 9 槽或 10 槽内部空位的非空资源与已加载预览逐张、同序、同域同路径，首图一致，前后商品身份和图序未变时才接受；仅归一化 HTTP/HTTPS。预览无佐证不替换，无法关闭或期间变更停止读取。测试 `work/test_read_meituan_gallery.py`。无商家或飞书写入、无商城发布。

### 2026-12-13 商城 v2 日结原表与商品列表对照（只读）

- `work/read_meituan_gallery.py --compare-night YYYY-MM-DD`：以日结业务日读取 `storefront/v2/check_night.py:load_night` 已核验的健康新导出及分类基准，使用原有本店独立后台标签一次只读遍历，核对全量规格、货号、在售商品和分类。仅输出汇总，不将列表范围当作下载凭证，不写平台、账表、计划任务或在用商城；不发起下载或保存登录信息。依赖本机 web-access、Python、openpyxl、Pillow。

- 同批分类：`work/read_meituan_gallery.py --with-categories` 仅与已有可信 `--delivery` 及 `--batch` 同用。通过 `storefront/v2/read_source.py` 的可选内存身份表核对所有规格（含下架），左侧树各页必须相同，按分类 ID、级别、父编号、标签名、有效状态与数量核验在售多分类。完整才随首批私有图集清单写入分类树、在售路径及绑定摘要。后续 `--gallery` 需包含该清单；`sync_gallery.py` 验摘要、拒绝重放到异批或重复附带，`sync_catalog.py` 校验路径全集并使用页面分类顺序，原表有分类时要求逐项一致，无列才补充；回放基准不接受新分类块。摘要用于检查一致性，不是授权或平台签名。测试：`work/test_read_meituan_gallery.py`、`storefront/test_sync_catalog.py`、`storefront/test_sync_gallery.py`。

### 2026-12-12 商城 v2 同批次图集接入（仅本机）

- 约定：`gallery_fetch-*` 新采集的清单绑定商品业务日与同一原表 SHA-256，原始图片不进入版本记录。与基准组不同的图片由采集端在同目录按内容指纹生成 `<sha256>.webp`，图集顺序和缩略图按规格关联；目录受版本引用，不得清理或公开。使用 `storefront/v2/sync_gallery.py` 离线核对同批身份和内容，不写美团、飞书，不启用定时或部署。

- 入口：`work/read_meituan_gallery.py --batch N` 沿用原有受限只读采集和条件请求，使用同一组 `--delivery`，每批最多 40 个可见规格。Python 依赖 Pillow、openpyxl 和原校验模块。清单带导出日期、原表指纹和按序展示摘要。只有新旧图序及身份完全相同才直接指向基准，其他组在该批内复用已转换资源。无可靠图片输入时记失败，不将缺图当作撤图。
- `storefront/v2/run.mjs` 的 `--check-sync`、`--preview-sync`、`--save-sync` 可在原参数后重复带 `--gallery gallery_fetch-xxxxxxxx`。固定回放仅兼容已核验指纹的旧补图批次 `--replay --gallery gallery_fetch-vwjc2wc0`，不可用该入口覆盖已留存的同日基准。正式后续批次须有凭证。由 `sync_catalog.py`、`sync_gallery.py` 校验身份、原件和图序；`data.mjs` 及 `public_release_rehearsal.mjs` 读取并校验 WebP。历史仅保存私有文件引用，`sync_versions.mjs` 逐日保留同身份上次成功组，明确空组才撤图，变码或换规格不继承；已有增量时拒绝跳过中间交付。已存同日版本仍不可改写，须先核对 retry、unread 再留存。恢复时依赖原批次展示文件及基准。测试：`storefront/test_sync_gallery.py`、`storefront/v2/sync_versions.test.mjs`。不回写平台、不开定时、不替换现有预览或云端。

### 2026-12-12 商城 v2 跨日商品版本（本机隔离）

- Node + Python（openpyxl、Pillow，同下方日更依赖）：`node storefront/v2/run.mjs --save-sync --replay` 从固定原表建立 12 日基准，真实后续批次将 `--replay` 换成从基准至目标日的完整可信 `--delivery` 链。只允许历史前缀相符、日期递增或同日同内容重试。先写临时目录，回读指纹、分类、商品分页与库存后改名为日期目录。同日不同内容或已损坏的最新记录阻止写入，不自动覆盖。检查用 `--restore-sync`，本机临时端口预览用 `--preview-saved`；二者无需重新导出，检查从最新到最旧，跳过损坏版本并报告，均不可用则失败。测试 `storefront/v2/sync_versions.test.mjs`、`storefront/test_sync_catalog.py`。
- `v2/data.mjs` 对留存及可信日更读取已核验的 `gallery_delta-1ei237th/reviewed.json` 和分类基准，复核内容绑定；旧 `--check-sync --replay` 仍保留 785 项有图的历史对照。共享图集或基础快照损坏时无法独立恢复；不得清理。原始非四位货号变化不沿用旧图。此入口仅承接同身份的基准图，不等于已采集或切换当日新图。不连接平台、云端或修改在用页面。

- `storefront/v2/sync_versions.mjs` 通过 `run.mjs` 手工保存和恢复。目录约定：Git 忽略的 `outputs/customer_storefront_preview/sync_versions/` 仅存私有候选数据，日期目录中为内容 SHA-256 命名的 JSON；`.pending-*` 只作本次暂存，恢复时忽略。已校验的基础图集由各版本共享，不复制原始图片、原表或凭证，不自动清理。不得将此目录公开或作为定时上线入口。

### 2026-12-12 商城 v2 凌晨库存复用核对（手动、只读）

- `python -B storefront/v2/check_night.py --business-day 2026-12-11`（传实际日结业务日，并非下载当天）：只读 `agent/state/last_healthy_night.json`、固定库存目录同日原表与 12 月 12 日商城分类基准。依赖 Python、openpyxl、Pillow，复用 `sync_catalog.py:reference_batch/read_batch`。限定本次健康新导出，校验文件路径、前后指纹、日结行数、全部规格集合和在售字段差异，只输出汇总；失败非零退出。成功只指对照完成，deliveryVerified 始终为 false，不签发凭证、不作为自动更新入口、不触发导出、飞书、定时、切换或部署。回归 `storefront/test_sync_catalog.py`。

### 2026-12-12 商城 v2 商品列表图序与跨批缓存

- 非四位货号补图：`work/read_meituan_gallery.py:selected_rows` 读取 `storefront/v2/sync_catalog.py:reference_batch` 或通过可信交付校验的 `candidate(..., gallery_codes=...)` 同批原表；只在私有进程内核对原始编码，规格 ID、品名、规格和编码须相符。两侧均空且规格身份完整时才允许无货号匹配；不根据品名或货号借图、不写货架，原始编码不进清单、商城或日志。变更货号与特殊图序不自动覆盖，测试 `work/test_read_meituan_gallery.py`。
- 一次性 12 日本机验收数据（不可盲目重跑）：在上述忽略根目录下，`gallery_fetch-vwjc2wc0` 仅含原先空图的 36 项；原索引读取受限，使用 `gallery_delta.py --seed` 从核验原图重建独立 `gallery_delta-3_p57pc0`，以 12 日分类基础和 `shop_approved_20261212/reviewed.json` 生成 `gallery_delta-1ei237th/reviewed.json`。只用 v2/run.mjs 的本地文件参数在 127.0.0.1:11695 预览；原入口、腾讯云、定时和经营数据不变。未参与本批的 785 项承接旧图，不是当日重新下载。

- `python -B work/read_meituan_gallery.py --scan` 仅查元数据。默认使用固定 12 日分类批次，可传与下方商品日更相同的 `--delivery` 链。用 `--batch 1` 代替扫描参数才采集实际图片（规格 ID 排序，每批 40，可重复传不同批号，共用一次扫描），`--previous gallery_fetch-xxxxxxxx` 可按顺序给出对应批次的旧缓存目录名。通过本次内容指纹写 v2 清单，用 `gallery_delta.scan` 逐组回读。未匹配或失败写为不完整，采集部分失败退出 2，不能当作删图；全失败不生成可复用索引。测试 `work/test_read_meituan_gallery.py`、`work/test_meituan_gallery_cache.py`、`storefront/test_gallery_delta.py`。

- `work/read_meituan_gallery.py` 手动只读；Python、Pillow、openpyxl、curl、已授权 web-access 代理。通过独立本店商品列表标签逐页读取当前页面已加载的商品、规格和展示图序，不打开图片编辑、不提交或更改美团。与本机 v2 无图快照按规格 ID、品名、规格、货号核对。不等同于全量下载凭证。仅在指定采集时读取公开图片；不得自动发布、改计划任务或写入经营系统。
- 结构：`outputs/customer_storefront_preview/gallery_fetch-<随机后缀>/` 为忽略目录下每次独立的小批采集，按 SHA-256 命名本批原图，`gallery_manifest.json` 为 v2 有序清单，`index.json` 最后写入，保存内容指纹、响应时间和原图引用，不存普通链接或登录态。只复用校验通过的原图，旧批次和未完成目录不自动清理，清理前须确认引用与目标。

### 2026-12-12 商城 v2 展示图增量读取（独立只读）

- `work/meituan_gallery_cache.py`：仅由本店已核实规格的采集端在内存调用 `read_gallery`，按预览顺序通过 curl 读取允许的公开图片，Pillow 校验。通过调用方提供的 SHA-256 本地内容索引、上次响应时间及条件请求复核；版本按实际内容计算，不把地址当不可变版本。只回传有序指纹和本次校验结果，不输出或持久化链接、登录态。禁止当作全店范围或规格绑定证据，禁止自行清空图集、操作商品、接管定时任务或发布。离线测试 `work/test_meituan_gallery_cache.py`。

### 2026-12-12 商城 v2 商品日更候选（手动本机，不是在线定时任务）

- 入口 `node storefront/v2/run.mjs --check-sync --replay`，只输出统计；换成 `--preview-sync` 仅启用随机端口回环预览。固定读取 12 月 11 日全店试验和 12 日分类批次；不冒充每日交付。正式文件检查可用 `--delivery <可信回执> <正式XLSX> <业务日> <时间窗开始> <时间窗结束>` 代替回放，按日期递增传完整批次链。依赖 Node、Python、openpyxl、Pillow。进程只读本机文件，执行时不写磁盘业务数据。
- `storefront/v2/sync_catalog.py` 复用 verify_catalog_delivery 的独立门店、全量范围、日期、时窗、完成状态、字节绑定和 audit_catalog_exports 的全规格校验；由同批原始字节生成商品快照与单件价、库存数量、月售及分类。没有店内分类列时仅同身份承接，无法判定归入待分类；缺旧规格、状态或价格异常、倒序和明显覆盖异常拒绝。仅通过子进程管道交给 `storefront/v2/data.mjs:loadSyncCandidate`。只承接固定初始图集中目标及来源规格未变的展示图，不依赖旧临时索引；不等于已读取美团新图。
- 验证 `storefront/test_sync_catalog.py`、`storefront/v2/data.test.mjs`。不签发或伪造下载凭证，不向顾客发送内部记录，不连接美团、飞书、云主机，不触发经营任务或切换在用商城。下一步仍须解决下载端实证、每日成功版本保留及图片来源验证。

### 2026-12-12 v2 图集改为单向跟随美团（取代下方人工审图、锁图规划）

- 店主明确取消后续人工审图、图片锁定及改图页面。仅对本店完整且确认规格归属的展示图执行。历史审批和回放保留；不由同货号猜测归属。依赖与入口沿用下节 `storefront/gallery_delta.py`；参数 `--baseline <上次基线> --snapshot <当日无图快照> <本地批次目录...>`。先加 `--plan` 按版本去重生成需要读取的槽位 downloads.json，再用 `--previous-view <上一版 reviewed.json>` 自动生成 v2 图集快照、下一版 baseline.json 和非空变更日志。只在忽略的 gallery_delta-* 新目录写文件，不替换运行中页面。读图失败只保留相同目标和来源身份的旧组。验证 `storefront/test_gallery_delta.py`。
- v2 清单扩展：images 与可选 versions 等长、按主图在前排列；仅可靠不可变资源版本可用其 SHA-256 作键，无可靠标识则为 null、需重新取图。命中缓存的文件槽可为 null。images=null 或 complete=false 为读取失败；只有 complete=true 且 images=[] 才清空。禁止将普通 URL、登录态、详情图写入清单。不联网、不启定时、不更改美团、飞书或服务器。真实完整版本来源、每日采集和切换仍待验证。

### 2026-12-12 商城图集差异检查与本机入口更正（历史记录）

- 11693 是驻留旧进程（24/821 有图），不停止、不覆盖。双击 `storefront/v2/open_preview.cmd` → `run.mjs --open-local` 优先回环 11694，忙时临时端口；不同端口购物车隔离。新地址实查 785/821 有图；`storefront/v2/check_browser.mjs` 使用本机 Playwright/Chrome 加验 1051、1053、1067 的图片解码和详情图数。只读本机，不部署。
- `storefront/gallery_delta.py`（Python、Pillow、openpyxl）手动离线检查，`--seed` 从固定指纹的基础、旧已审快照、批准凭据、25 批清单和两批早期图集重建本机基线，仅适用本次审批。用 `--baseline <baseline.json> --replay` 回放本次原图；或 `--baseline <baseline.json> --snapshot <同批无图快照> <完整本地批次目录...>` 比对已采集的当日有序 v2 清单及原图。按规格与来源核验、分块 SHA-256，不把缺证据当删图。仅在忽略目录 `outputs/customer_storefront_preview/gallery_delta-*` 新建私有基线或非空 changes.json。锁图仅识别基线 locked 中的规格，不提供管理页；差异清单不是批准证据。测试 `storefront/test_gallery_delta.py`。不替换图、不改商城数据、不连美团或飞书；自动采集、定时、消息及公开发布未启用。

### 2026-12-12 全店图集批准（仅 v2 本机验收，优先于下方旧说明）

- 店主在对话中明确授权当次 761 行全部「挂这张」。原 XLSX 保留空白，不把空白默认当同意。仅本次执行 `storefront/apply_shop_review.py --owner-approved-761`，不可盲目重跑。用 Python、Pillow、openpyxl，读取固定指纹的原表、基础快照和旧批准，直接校验 25 批原图和清单，不依赖旧私有合并目录。重新生成每组预览，核对表中身份、来源与整组图序核对码及首图字节。任何不一致均停止。仅在忽略目录 `outputs/customer_storefront_preview/shop_approved_20261212/` 独占新建 `approval.json`、`reviewed.json`，不改旧审批、旧表、飞书、美团或服务器。
- 本地 `storefront/v2/open_preview.cmd` 通过 `run.mjs` → `data.mjs:loadShop` → `public_release_rehearsal.mjs:projectReviewedCatalog` 校验后按请求返回缩略图或图集单张图片。之前 24 项版本可用 `loadShop({previous:true})` 回归；旧单文件预览仍限制图集大小。验证入口 `storefront/v2/data.test.mjs`。全店批准仅覆盖本次图片及来源，不授权今后新增或变更的整组图片。不启用定时同步，不自动以美团新图覆盖已审批版本。

### 2026-12-12 商城展示图扩样（本机待审，不接入商城）

- 实际交付：`build_photo_review.mjs` 的预览完成，但工作簿导出两次无响应，已停止本轮两个导出进程。改用只限本批的 `storefront/export_shop_review_fallback.py <合并目录>`（工作区 Python、openpyxl、Pillow，手动一次性入口，不可盲目重跑）。仅读合并输入，用独占新建方式写 `outputs/customer_storefront_preview/宠速星商品图集审核-20261212.xlsx`，不覆盖任何已填表。回读全部 761 行、首图字节及锚点、规格、核对码、空白决定和下拉选项通过，表格不进仓库。无自动审批、同步或上传。

- 收口：商家商品列表 22 页及例外复查，25 批 761 个候选（包含 31 个缺货项），排除 36 个无有效货架的规格、24 个原有可见审批和隐藏起购档。合并 `shop_review_20261212-vornm395/review_index.json` 保存批次指纹与缺图行，`photo_review_input.json` 保留首图和整组核对码。导出渲染只取前 12 行，工作簿不截短，不输出核对码。回收时必须用原始清单和图片重算后逐规格验证，不可直接用缓存挂图。

- 全店集中审图入口 `storefront/prepare_shop_review.py`（仅 12 月 12 日批次，不可盲目重跑）。手工指定一个或多个本地批次，读取下述快照、图片和清单，复用 `photo_review.review_rows` 绑定规格和整组图。每批只新建私有 `checked_rows.json`，合并时复核来源、指纹及重复规格。显式 `--combine` 才创建 `shop_review_20261212-<随机后缀>/`，保存合并输入、目录索引及缺图项。再以 `build_photo_review.mjs` + 工作区 Node 依赖按既有格式生成一张审核表；每行独立留空，首图代表整套。合并目录和审核表留在忽略目录，不自动清理，不回写原图、审批、经营系统或网站。

- 触发方式：店主人工作业，限本店已登录的美团商品列表、查看全部规格、预览商品图片。只读取可见展示图，核对列表缩略图和首图的对应关系，按主图在前的原序保存，取消关闭。排除详情长图、链接与登录信息。不开定时、不保存后台改动、不上传、不触碰飞书或顾客服务。
- 本批唯一基准为 `outputs/customer_storefront_preview/shop_cart_20261212/` 里的 `category_base.json` 和 `category_review_all.json`。同名多规格以规格浮窗编号、名称、规格、货号核对；单规格按在售快照中的唯一同名同号定位，仅作候选。排除已有图片、隐藏档和无有效货架项。改号重审，不把一致的图像指纹当审批；跨规格拟共用需明确来源，不能由货号推断。
- 私有产物放在同级 `gallery_check_20261212-<随机后缀>/`。每目录最多 40 个规格，`gallery_manifest.json` 为 v2 身份和有序本地图，`checks.json` 为逐规格图像 SHA-256、改号与多规格核对记录，原图文件名按首次保存的规格编号和序号生成，复用须查清单，不由文件名反推归属。不覆盖或自动清理。以 Python、Pillow、openpyxl 运行现有 `storefront/photo_review.py:review_rows` 离线核验；跨批再查重复、图数和内容。只在集中审核后才可另行生成审批快照，禁止把私有文件放到顾客网页或 Git。

### 2026-12-12 商城店内分类实测（本机 11693，优先于下方旧说明）

- 本店商家页人工确认全店入口，仅在原选 15 项上增加「店内分类」后提交一次下载（12:43:38）。`outputs/customer_storefront_preview/shop_cart_20261212/` 隔离保存原表、只读页面分类顺序 `category_tree.json`、候选与图集复核结果；此处沿用 Git 忽略约定。不得公开原表、审核材料、下载链接或站点登录信息。此次手动验收不签发全店自动同步凭证，不修改现有库存导出脚本、商品或库存。
- `storefront/v2/prepare_categories.py` 是该批次专用离线入口，**不可盲目重跑**。仅手工以 Python（openpyxl、Pillow）读已核对原表、归组、分类树、12 月 10 日已审基础与两批审图证据。调用 `import_catalog.py` 与 `rehearse_gallery_sync.py` 校验规格及共享来源。新建 `category_base.json`、`category_review_all.json` 和 `category_photo_check_all.json`，仅同内容可复用；不得覆盖历史产物或以货号单独配图。旧批次回归用同目录 `recheck_11_base.json` / `recheck_11_full_review.json`，原始目录不可读时仍校验旧指纹、旧版展示结果与图片。
- 双击 `storefront/v2/open_preview.cmd` → `run.mjs --open-local` → `data.mjs:loadShop`。仅 Node 回环 11693（占用时另选），手动指定文件入口不变。按批次校验源表、快照和分类树；`read_source.py` 校验分类路径和个数。`preview.mjs` 使用 `category`、`subcategory`、`q` 和分页参数；`home.html`、`ui.js`、`ui.css` 展现非空一级、二级分类。详情按规格取，购物车不跨地址迁移；不替换腾讯云、不开定时、不写飞书或经营库。
- 回归：`node --test storefront/v2/*.test.mjs`、`v2/check_browser.mjs`，实机调试截图保存在忽略的 `outputs/customer_storefront_preview/shop_categories_20261212/`。仅本机合成试填。

### 2026-12-12 私域商城与本机购物车（v2，非下单系统）

- 桌面双击入口改为优先 11692（下方旧版 18482 保留给手动启动），占用则显示备用地址。原始输入遇 Windows 权限错误时，`run.mjs` 仅可读取已固定 SHA-256 的 `outputs/customer_storefront_preview/shop_cart_20261212/shop_preview.json`。该本机样本由 `node storefront/v2/local_sample.mjs` 在已核验的 Node/Python 环境一次性生成，需已有同名验收目录，独占新建、不可盲目重跑。只含展示字段、规格页面键、排序相对值、经核实的数量和已审图集，无原始 ID、真实销量或任何答卷；不提供整包下载，不进 Git，不可作为同步来源或生成价格报告。原始输入哈希失败不得回退。
- 仍由 `storefront/v2/open_preview.cmd` 或 `run.mjs` 手动启动本机 Node 服务；`read_source.py`（openpyxl）、`data.mjs` 只读已绑定批次和审批快照。店主指定本店单件售价采用同批有效数字折扣，低于原价才划线比较，没有折扣用原价；不计算起购档、券或多件价。月售仅用于排序，SKU 仅在内部转换为跨排序稳定的页面键。无可核定价格不计入购物车。
- `preview.mjs` 白名单提供 `home.html`、`catalog.html`、`sheets.html` 拼入的弹层、门头原稿本地资源 `sign.webp` 和 `ui.js` / `ui.css`。每次读 5 条；浏览时跨分类联动，关键词检索只加载匹配结果。现有分类为本地归类，不冒充美团全店分类。
- `cart.js` 随首页/列表载入，仅在同源浏览器 localStorage 存门店版本键下的规格键和数量。读取商品详情核价、按分累计，库存不足、下架、价格未知和读取失败不计入。未开放购物车写接口，不建用户、不跨端识别、不付款、不下单、不锁库存。禁用存储时当前页临时使用。共享浏览器不能区分个人。
- `needs.html`、`needs.js`、`needs.mjs` 处理五项任选需求与缺货求购。仅同源 POST 到本机 `/api/survey`，内存试填，关闭即失效；不存真实资料、不展示私人微信码、不向第三方引流。沿用下列测试入口；`check_browser.mjs` 仅对回环预览使用 Playwright/Chromium，截图写指定本地验收目录。未改美团、飞书、数据库、定时任务、腾讯云或旧发布包。

### 2026-12-12 顾客找货移动端改版（本机验收）

- Windows 双击 `storefront/v2/open_preview.cmd` 可重新打开本机预览。它优先使用捆绑的 Node/Python，以 `v2/run.mjs --open-local` 读取同一已核验批次并打开默认浏览器；只绑定回环，端口占用时不替换原服务。预览随启动窗口退出，不写系统配置、不注册自启动服务，也不改变云端访问边界。
- 手动 `node storefront/v2/run.mjs` 读同批美团商品导出、基础 JSON 和已批准图集 JSON。`v2/read_source.py`（只读 openpyxl）及 `v2/data.mjs` 按规格核验，`v2/preview.mjs`（Node 标准库）仅绑定 `127.0.0.1`，将首页、分类找货、列表与详情分开提供；商品接口每页 5 条，完整图集只由详情打开，延用本机匿名合成问卷。
- 可核实的单买折扣显示到手价和原价，只有原价时直接显示；单买价无法核实不报价。独立回环版允许在详情显示同批核验的库存数量，列表只提供库存状态；禁止扩大到已有公网或旧发布包。现有图集没有重新采集、归组不按货号推断。
- `v2/price_report.mjs` 手工调用捆绑的 artifact-tool，仅对无可靠单买价的规格生成店主 Excel，写入忽略目录 `outputs/customer_storefront_preview/v2_owner_price-*`，不由任何顾客路由提供。`node --test storefront/v2/*.test.mjs` 跑数据及 HTTP 测试；`v2/check_browser.mjs` 手工用本机 Chromium 走实页，只写指定截图目录。范围、样本限制与本机验收见开发计划。不读经营资料、不写商家/飞书、不修改数据库或服务器，不启用定时和公开发布。

### 2026-12-09 Codex 常驻版本校验与旧干预草稿补齐

- `agent/codex_chat_bridge.py` 在启动时以已加载脚本及动作 schema 的 SHA-256 标识代码版本。飞书调用或现有看门狗执行 `--ensure-runtime` 时，通过现有启动锁复查；旧进程收到正常退出请求后再启动新版，只有新指纹吻合才算就绪。服务忙时不强制终止，不清空消息缓存、不改用户授权、计划任务或经营表。离线专项由 `work/test_codex_chat_bridge.py` 覆盖。
- `work/repair_intervention_draft_inventory_20261209.ps1` 是当前旧草稿的专项恢复入口（PowerShell 7.5+）：显式指定草稿号和完整订单号；默认只预览，`-Apply` 必须提供预览指纹。只允许未过期未执行的活动草稿、已知零配送费和原文确认库存已恢复的两步计划；在现有队列锁内保留写前备份、原始动作和队列顺序，只追加同单 `RestoreInventory`、更新预览并回读校验。不重放旧确认，不写正式飞书账表或美团库存，禁止盲目重跑。
- 本机验收：旧 Codex 常驻进程已正常退出，新进程返回新版指纹；待确认 `3827BDE5` 已从两步补为三步，监听器缺项校验和签名回读均通过，仍未入账。离线用独立队列验证只读预览、错误指纹与错单拦截、写前备份和保留其他草稿及原到期时间。

### 2026-12-08 干预单组合预览和 Codex 用量限制

- `agent/codex_chat_bridge.py` 将 `usageLimitExceeded` 和明确的用量耗尽提示纳入原有持久化冷却；`agent/lark_event_bridge.ps1` 在飞书消息账本记录延后提示已发送或入队。同一原消息只提示一次，保持可重放，不把限额当作资料不足或要求重发；成功仍按正常流程回复。
- 飞书组合预览按完整平台订单号及操作顺序展示登记后的干预分类，不影响其他订单或单独的配送费补录。明确由店主恢复库存时，结构化计划须包含 `RestoreInventory`，只登记飞书「干预订单」的处理状态；把事实仅放进备注的旧草稿不可直接执行，补齐后沿用原队列项并重新预览、确认。不代替用户确认，不修改美团库存、订单或商品数量。
- 主入口为飞书消息监听及已确认重试工作进程，依赖现有冷却、消息账本、回执队列和确认队列；仅在收到消息、重放或确认时触发。本轮离线验证入口：`work/test_codex_chat_bridge.py`、`work/test_lark_event_bridge.ps1`、`work/test_message_failure_retry.ps1`；不写正式账表。

### 2026-12-06 线下 1 号单成本补齐

- `work/repair_kw1054_offline_cost_20261206.ps1` 只用于已入账的 12 月 6 日线下 1 号单。默认预览；`-Apply` 先校验 SKU 身份、同商品ID最新补货及旧缺成本状态，再事务写入 KW1054 的核对状态及依据、线下订单与当月收入对应两行的成本和备注。既有实收、到账、配送费、库存、移动均价及历史基准成本不变。保留公式、回读验证，不重记订单、不重建整月、不更改美团；不可盲目重跑。
- 本机已完成并回读：实收 ¥34.00、配送 ¥0.00，KW1054 ¥6.3333 与 KW4020 ¥13.04 合计成本入账 ¥19.37，本单利润 ¥14.63。原提醒源于补货更新均价后仍保留建档的「缺少成本」状态，本次没有放宽其他 SKU 的成本保护。

### 2026-12-08 已登记补货的补货前零库存纠正

- `agent/rebuild_cost_snapshots.ps1` 重放时只识别原补货备注中同时匹配稳定商品 ID、事件批次号的补货前零库存标记。数量只从指定批次开始归零，不改 SKU 初始化库存、历史销售身份或已冻结历史成本；无标记的批次不变，标记不完整、重复、身份不合或用于初始化前则停下。适用于既有小时/日结/手工成本重算入口，不触发额外重算。离线验证 `work/test_replenishment_opening_count.ps1`。
- `work/repair_kw2089_opening_count_20261208.ps1` 是店主授权的原批次一次性校正，默认预览、`-Apply` 才写。依赖原 12 月 6 日事件批次、SKU 商品 ID、飞书用户授权和财务事务；只修补货记录第 116 行的前后数量、补货后均价和核对备注，以及 SKU 成本主表第 169 行的当前数量和均价。保留 15 盒 ¥179.13 的原采购与付款、效期待补、折叠碗档案和历史账；写后回读及公式校验，不改美团，不可盲目重跑。
- 本机已提交并回读：该批期初 0 盒、期末 15 盒、移动均价 ¥11.942/盒。采购与付款均仍为 ¥179.13，同号折叠碗及其他字段和原公式未变；两处公式校验通过，重放离线用例 9 项通过，未启动全量重算。

### 2026-12-08 补货重码不再循环提醒

- `agent/lark_event_bridge.ps1` 将 SKU 成本主表的确定性重码预览失败判为待补充：可靠回复后，同一飞书原消息不再重放，草稿保留；限流、读取失败及事务忙仍可重试。提示不暴露脚本堆栈，不由助手猜测同号商品。离线入口 `work/test_message_failure_retry.ps1`。
- `work/stop_kw2089_replay_20261208.ps1` 只针对已得到店主确认的三条旧失败消息，默认只读，`-Apply` 在原消息锁及处理账本锁内追加停止重放状态，保留失败历史和所有草稿，不读取凭据、不写飞书、不修改计划任务；不可用于其他消息。
- 本次店主在 Codex 明确确认 12 月 6 日蓝氏猫条 15 盒、¥179.13、效期待补，以及 12 月 7 日 KW3007 线下单 ¥7。以 `record_finance_event.ps1` 已有安全定位、事件幂等和账务事务分别登记；补货仅触碰目标商品和批次，不合并 KW2089 档案。只有独立回读与公式校验均通过，才从原待确认队列移出相应两项并保留其他草稿。不重放旧确认、不改美团库存。
- `work/close_confirmed_drafts_20261208.ps1` 依赖两个已提交的原事件事务；默认只读，账表回读完成后才允许 `-Apply`。仅在待确认锁内核对并移除 `6E4F5750`、`A48CD7C4`，备份原队列并验证其余草稿内容与相对顺序未变，不触发执行、飞书发信或重放；不可用于其他草稿。
- 验收：3 条旧消息停止后经过 2 次真实后台重放，新增同类失败 0；09:52 仅重载本项目监听器，新监听器正常就绪，计划任务不变。补货记录第 116 行只匹配一批，成本主表第 169 行数量 16、移动均价 ¥12.2981，同货号折叠碗成本及数量不变。线下订单第 34 行及 12 月收入第 32 行各仅一笔、利润均 ¥4。公式校验通过，两笔草稿已结，¥4 骑手红包仍待确认。

### 2026-12-06 补货同步成本核对状态

- `agent/record_finance_event.ps1` 的单笔 `Replenishment` 和 `BatchSkuMaintenance` 在原两段确认及全局事务内执行：仅对已唯一定位、有平台商品 ID、原状态为「缺少成本」且补货前成本账明确为 0 的 SKU，在正数实际采购金额和可核实的整件或拆零换算依据均存在时，把状态改为「默认整件」或「已自动换算」。有效状态和移动均价原子写入并回读，不填历史基准成本。
- 自动建档的默认换算 1、空库存数量、旧库存仍有数量、换算冲突、其他核对状态、零采购额或同时改绑货号均不自动解锁；单笔已存在的批次不触发状态改写。只读取和更新当次的补货记录与目标 SKU，不补跑旧单、不批量清标记、不重算历史账、不改美团。飞书预览和回执提示实际的状态变化；原补货效期、付款与公式校验路径保留。
- `work/test_replenishment_sku_reference.ps1` 通过内存表执行单笔与批量分支，验证整件、拆零、证据不足护栏、预览零写入、同批更新和单笔重放，不访问正式表。

### 义乌杰杰 11 月 26 日补货与指定线下单

- `work/record_yiwu_replenishment_20261126.ps1` 为店主确认的一次性补录。依赖原始附件哈希、SKU 表头解析、现有飞书用户读写及全局事务；默认只读预览，`-SourceCheck` 离线列出已核对采购源行，`-Apply` 才登记。固定校验 33 条、55 个采购单位和 ¥601.72，按具体商品 ID 定位 32 个 SKU，本批换算仅写补货记录，KW5018 已有的 1 个不重复计数。只更新相关 SKU 的当前均价和数量，并补齐 12 月 5 日指定线下 1 号单及 12 月收入对应行的成本；不改原实收、原配送费、基准成本、默认包装、美团或其他历史订单。保留批次号、原有公式与回读校验；专项不可盲目重跑。
- 本机事务已提交并回读，补货记录第 83–115 行全部对应附件，采购和付款均为 ¥601.72；32 个 SKU 当前成本/数量按商品 ID 核对，KW5018 为 1 个、¥4.98。指定线下 1 号单及 12 月收入成本 ¥7.50、利润 ¥5.00，订单和补货公式校验通过。同号不同规格的冲突标记保留。

### 退款状态与退货处置自动跟进

- `work/meituan_order_extract.mjs` 按售后记录号识别待处理、已关闭、完成和证据冲突；商家同意和商家已收货本身都不等同退款成功，顾客撤销也不等同整单取消。关闭证据保留供同步核对，不依相同 SKU/金额合并不同售后。矛盾或缺少强证据不自动改账。
- `agent/refund_adjustments.ps1`、`work/sync_meituan_orders.ps1` 只在同一记录有明确取消且没有已核实的商家冲回或人工处置时，冲销先前误计的申请；保留原始记录与审计原因。原记录有新完成证据或已核实金额冲突则重新提醒，不能遮蔽。
- `work/meituan_refund_finance.mjs` 复用已绑定的美团店铺浏览器，每轮最多只读核对两笔候选，按订单号查询并匹配日期、当日单号、唯一正向订单流水及唯一反向退款流水。列表只有「商家已收货」时，还需财务入账时间晚于对应申请，才能认定退款完成。未返回、费用拆分不明或多笔无法唯一归属时保留待核对，不用顾客退款额估算商家冲回，也不猜测售后运费。已有人工核对额保持不变；不自动改平台账。
- `agent/refund_notice_followup.ps1`、`agent/run_sync_and_notify.ps1`、`agent/lark_event_bridge.ps1` 按订单、售后、SKU 和数量保存实际发送的退货处置提示。精确续接「可售入库 / 退回报损 / 未退货」后，在财务事务内重新检查唯一待处理记录并更新对应成本和账面数量；歧义不执行。同样状态不重复发送；禁止修改美团退款、平台库存或把“已收货”自动当作可售入库。
- `agent/finance_transaction.ps1` 为退款本地状态捕获写前快照，并和表格一起回滚。只在本地运行状态保存提醒回执，不把真实经营记录写进 Git。验证：`node work/test_meituan_refund_extraction.mjs`、`work/test_refund_merchant_settlement.ps1`、`work/test_refund_notice_followup.ps1`、`work/test_finance_transaction.ps1`；对已处理示例已分别只读核对美团订单页与财务页，没有重写真实订单。

### 2026-12-01 干预扣款跨月联动与推广费独立补抓

- `work/sync_meituan_orders.ps1` 按完整订单号比较干预记录写前/写后，费用单独从空变为已知也会传出订单号、日期和所属月份。已有增量同步在同一财务事务中刷新受影响月份并审计，不扩大到全量历史；`agent/record_finance_event.ps1` 从唯一原订单带入扣款、刷新所属月份后逐单回读，未知仍留空。
- `agent/run_scheduled_job.ps1` 的 23:55 推广任务跨午夜补启动时仍取原经营日期；`work/meituan_promotion_extract.mjs` 和 `agent/sync_promotion_expense.ps1` 只读既有推广后台，近 7 日回查区分已结算消费、正常无消费和证据不足。有效流水覆盖目标日且没有消费才确认 ¥0；接口失败、缺少覆盖证据、金额不明或未结算不当成零元，禁止用次日累计回填历史。
- `agent/promotion_recovery.ps1` 为 `agent/run_sync_and_notify.ps1` 提供按日期的待补、冷却和更正回执；整点同步提交后一次最多跟进一项，日结不会仅因推广缺失重跑整套。历史核实为零只存读取状态，日结显示 ¥0.00，不写零元支出、不发单独更正；正数与账表回读一致后才发更正。经店主明确确认，可用 `Save-PromotionOwnerConfirmedZero` 核实一个指定的已结束日期，不得覆盖已核实的非零金额。状态只在本机 `agent/state/promotion_expense/`，不含凭据；不修改计划任务配置、美团订单、库存或投放。
- 离线验证：`work/test_promotion_recovery.ps1`、`node work/test_promotion_history.mjs`、`work/test_cross_day_orders.ps1`、`work/test_daily_profit_details.ps1`。
- `work/repair_intervention_ledger_fee_20261130.ps1` 是 11 月 30 日美团 3 号单专用恢复，默认只读预览；`-Apply` 仅在两个源表均确认 ¥4.16 且派生金额为空、来源待识别时，以财务事务补该费用行并回读和校验 11 月费用汇总/驾驶舱。不会触碰其他订单、收入、库存或推广；不可盲目重跑。
- 本机已完成该专项恢复：11 月支出第 129 行回读 ¥4.16，公式校验通过；11 月 30 日已核实干预费用 ¥13.72，且店主确认未开推广，已按该日登记核实状态 ¥0，不改支出表。

### 2026-11-28 退款驳回提醒和回复续接

- `agent/refund_notice_followup.ps1` 为飞书同步和私聊共用的提醒回执入口。读取最近已实际发送的退款通知及结构化平台观察；短回复只在唯一订单和退款记录时续接，有歧义列候选或要求完整订单号。仅本机 `state/refund_notice_acknowledgements.json` 保存按订单号和平台退款记录号区分的回执，不改经营工作簿、美团、退款处置或利润。
- `agent/run_sync_and_notify.ps1` 区分「商家驳回且未发现退款」与不明状态、处理中、已退款待核商品处置；被店主确认的同一零退款驳回不再提示。后续平台证据变化仍走原有自动复查和财务链路，不屏蔽申诉、其他记录、正数退款或实际退货待确认。依赖现有同步结果和消息入口；离线专项 `work/test_refund_notice_followup.ps1`。

### 2026-11-28 飞书补货效期追问

- 2026-12-01：飞书先在当前草稿内识别「确认，补充效期」和「补充效期，确认」；未匹配、指错编号、没有对应补货或询问下一笔时只回告队列，不生成新账务。排队提示不让用户误以为裸「确认」可执行后面的项目；同一会话、订单和实际操作字段一致的干预草稿不因备注措辞不同而重复入队。不同补货批次不按同 SKU、数量或金额盲目合并。一次性经店主确认合并 11 月 30 日 KW4102 草稿与同一干预单的重复项，只改本机待确认队列，保留原编号及原队列备份，无飞书账表、订单或库存写入。
- 确认交互补齐：本批效期区分「有日期（直接给出或按生产日和保质期计算）」「无到期日」「效期待补」。未提效期仍追问，店主明确先留空可登记；两种留空的含义记录在补货记录备注，不清空 SKU 已有最早效期，不改表结构。追问和「缺什么」以当前待确认项为准；单笔补充效期并明确确认可沿用同一编号及原数量/金额执行，不从旧聊天猜测对象，不绕开事务或幂等校验。旧队列只在新消息明确确认时按原补答证据恢复，不自动重放。
- 飞书私聊仍由 `agent/codex_chat_bridge.py` 理解补货，再用 `agent/lark_event_bridge.ps1` 校验同一请求中每一项的本批到期日、完整生产日与保质期，或店主明确确认无效期。缺失时在原待确认队列保存原动作和消息日期，只追问，不开始写账；效期答复不重解释数量、金额或采购日期，补齐后仍走原两阶段确认及幂等事务。
- `agent/codex_response_schema.json`、`agent/petstar_cli.py` 与 `agent/record_finance_event.ps1` 透传本批到期日或无效期；单笔和批量沿用补货记录现有日期列、SKU 成本账和公式校验。明确无效期留空，不清除已有商品的最早日期。不变更已有最早效期、隐藏库存批次、自动扣批、日结规则、美团或历史账；新品沿用首批建档口径。人工专项未扩展强制门槛。触发仅限飞书实际补货；验证使用离线 `work/test_lark_event_bridge.ps1` 和 `work/test_replenishment_sku_reference.ps1`，不访问正式表。

### 2026-12-07 增量成本快照失败与事务核对

- `agent/rebuild_cost_snapshots.ps1` 在任何元数据或飞书表头读取前准备事务清理入口，保留原始错误，不再由未注册的 `Close-CostTransaction` 掩盖。脚本自有事务失败时尝试回滚并释放锁；加入父事务时由父流程回滚；失败提交仍交给错误处理，不伪报已回滚。读取和写入范围、触发入口及成本算法不变，不改飞书授权、计划任务、草稿或美团。离线回归：`work/test_cost_snapshot_failure.ps1`。
- 17:00 小时事务仍须单独核对后恢复：已有 12 段订单汇总、订单商品及干预订单的写前快照；18:00–21:00 计划任务飞书只读预检失败，不以桌面读表成功代替后台验证。禁止直接重跑旧专项或全量回滚；恢复前检查源表版本和实际差异，恢复后回读及公式校验。同号的蓝氏主食猫条和 TPE 折叠碗按各自平台商品 ID 保留，不合并成本；待确认补货须核实具体商品后沿用精确 SKU 路径。
- 本轮只读比对 37,485 格，源表版本始末一致，最近编辑为本次同步期间的 17:05:55。原始差异中的 11,190 格只是同值数字的表示差异；实质差异 1,088 格（订单汇总 3、订单商品 1,085，干预订单 0）。未回写、未关闭事务、未重放草稿，不改变后台授权；这仅是定向恢复的预审结果，任何版本变化都必须重新核对。
- `work/recover_hourly_20261207.ps1` 是店主批准的单次恢复入口，默认只读预览；`-Apply` 必须同时匹配事务指纹、源表版本、已审核的两表差异及双锁。复用飞书当前的用户身份和事务定向恢复入口；只写有实际差异的原始值，内容清空仅限写前快照中为空的格子。回读全快照、核验公式后才关闭事务；干预订单仅只读。不得用于其他事务、盲目重跑，或改动 SKU、草稿、美团和计划任务配置。
- 已按批准范围恢复两表 1,088 格。首次写入完成后回调的变量被事务函数本地变量遮蔽，未提交终态；修正后以 `-VerifyApplied` 独立回读，不再写飞书。37,485 格零实际差异，七段公式通过，原事务转 `rolled_back` 并保留快照。该入口不可再用于补货、线下单或重跑其他历史。
- 22:24:38 启动原小时任务复验，22:25:30 仍在飞书只读预检停止、任务退出码 1、无同步数据提交。对照桌面读表成功、Windows 账号和会话相同，但两种进程可用凭据状态不同；未重新授权或修改任务配置。原事务已关闭，后台授权尚未验收；两笔原草稿仍在队列。

### 2026-11-25 飞书授权缺失和小时事务恢复

- 16:08 简账刷新返回飞书 `token_missing`，原事务在恢复订单汇总时也失去写入权限；17:00 真实后台只读探针仍失败。屏幕提示误把错误详情中的 `auth login` 匹配成「重新登录美团」，不代表美团登录失效，也不能仅由 `missing` 断言凭据如何丢失。
- `agent/run_sync_and_notify.ps1` 优先区分确定缺少飞书用户授权、飞书暂时读表失败和美团/Chrome 登录问题；用户卡片与文本不再原样展示飞书 CLI 登录引导及身份详情，待恢复时明确暂停新写入。`agent/lark_event_bridge.ps1` 两个确认失败出口只在已确认回滚时说「已全部回滚」，待恢复的事务不会误报无半成品。未改计划任务、登录权限或经营核算口径。
- `work/recover_hourly_20261125.ps1` 专用于当日 16:00 的旧同步事务。默认只读对比 20 份实际写前快照；`-Apply` 须经店主明确同意、飞书只读探针及源表版本校验通过，且核对结果须与已审查范围及数量一致。16:01–16:06 的飞书版本记录与订单脚本的历史块重写一致；发现更晚版本立即停止，防止覆盖其他编辑。它在同步及财务互斥锁内只恢复有差异的格子，保留相同格，验证回读和公式后才关闭原事务。`agent/finance_transaction.ps1` 定向恢复必须同时提供已对比范围和校验，普通事务仍使用原回滚流程。专项不可盲目重跑，不涉及其他事务、美团订单/库存、原待确认业务事项和全量重建。离线回归：`work/test_sync_failure_guidance.ps1`、`work/test_finance_transaction.ps1`。
- 同一后台登录环境的实际只读探针先确认用户授权缺失；经店主同意使用临时任务重新授权，18:15:44 再探针 `ready/valid` 且实际读表成功。`-VerifyApplied` 仅用于此事务的首次写后回读范围被同名变量遮蔽的情况；不调用任何账表写入，完整回读和公式均相符才仅更新本地事务状态，保留原始快照。必须等正式小时任务状态确认，不能仅凭桌面读表成功视为同步恢复。
- 本轮定向恢复写入 2,168 处差异；独立复核对比 34,730 格、剩余差异 0，两处公式检查通过，原事务转为 `rolled_back`。复核本身没有写飞书，也没有重放待确认项 `E18DFFCC`。原小时任务 18:20:31 启动，18:33:22 完成，Windows 任务返回 0、新事务已提交；只同步变化订单及 2026-11 简账，公式、完整性审计及利润回读通过，无降级、未改美团订单或库存。已按店主同意仅移除本轮临时诊断任务，正式任务原样保留。

### 2026-11-17 干预分类纠错及撤销后的零成本保护

- 店主确认2026-11-16美团3号3402391430051537057为姐姐的干预单，5号3202391603486436114为黄慧娴的干预单；恢复3号有效登记、保留原撤销审计与5号登记，剔除3号虚增自然收入并计平台扣款5.87元，0元配送费不变，不改美团库存。
- `agent/record_finance_event.ps1` 撤销有效干预前预览该单零成本占位；撤销后仅清除此单的零占位快照，再通过原有指定订单增量入口按销售时点重建。正常自然单的零成本不清除，试吃/零成本规则仍生效，无法定位成本保持待核对而非把收入当利润。`agent/intervention_record.ps1` 提供只读范围计划；`agent/codex_chat_bridge.py` 明确单独提供另一个订单号不能推出旧订单不是干预单，必须先澄清。
- 专项 `work/restore_two_interventions_20261117.ps1` 默认只读；`-Apply` 仅在既有财务事务内恢复3号有效记录、刷新11月派生账并保留非目标订单原成本精度，逐单比对并公式校验。不可盲目重跑，不执行全量成本重建或平台操作，提交成功后才按账表重发11月16日日结。相关离线入口 `work/test_withdrawn_intervention_costs.ps1` 不访问经营表。
- 已恢复：事务TX-20261117-095904-5C56A884于10:01:09提交，3号有效登记新增到第126行、姐姐，平台扣款5.87元/自配送0元；第124行撤销审计及第125行5号黄慧娴原登记保留。3、5号均不在11月自然收入，其他订单收入/成本/配送费/利润比对未变；未操作平台库存，未重建成本快照。11月16日经营毛利117.96→25.79、经营费用3.79→9.66、经营利润114.17→16.13。与截图116.46的额外2.29差异为5号平台扣款已在后续同步补齐，不能只减截图中的3号收入。
- 27项专项（含真实撤销分支的内存预演/写入/范围保护）、33项轻量同步、16项自配送、73个PowerShell入口和消息桥契约通过；外部测试写入0。消息解释规则版本升为2026-11-17.1，已通过原ensure-runtime机制隐藏加载，新进程25024、缓存0，不重启事件监听器、不改任务配置或凭据。
- 原日结重发入口第一次因整点同步占用跳过，未冒充发送成功；待同步结束后，以 `run_sync_and_notify.ps1 -Date 2026-11-16 -Mode night -SkipSync -ForceResend` 于10:04:24实际发送更正卡片，sent=true、无卡片错误、无待核对成本，毛利25.79－经营费用9.66＝利润16.13。同步/成本/月账重建跳过，赠品修正0格。恢复已完成，不可再以新事件重复补记。

### 2026-11-16 六项进货成本纠正与10—11月定向核算

- 店主明确指定KW1090/KW1107=17.78、KW1108/KW1091=22.23、KW1048=6.12、KW1114=24.44元，并授权调整2026-10和2026-11涉及这些商品的已登记销售成本与利润；收入和首次配送费不变，不修改其他商品、月份、采购付款或平台库存。
- 专项入口 `work/correct_six_sku_costs_20261116.ps1` 默认只读检查SKU身份、订单商品及线下/赠品记录；`-Apply` 仅在预览证据完整后通过既有财务事务备份、写入、回读及公式校验，定向修改相关月份收入表目标订单的E列成本，利润/日合计/驾驶舱由原公式联动。保留月表已有小数分成本，仅叠加指定商品成本差额；禁止调用整月重建。不可盲目重跑；不使用全量成本重建，不猜测同货号多规格的成本，不把干预单购买商品计入自然销售成本。依赖原有飞书用户身份、工作簿绑定和账本锁，不变更授权或计划任务。
- 只读定位确认KW1107本次仅为SKU主表1164行、商品ID51185971714的霸弗牛肉成猫500g；4行商品ID51185971723的2kg犬粮保留51元及原冲突状态。指定6档案共涉及8笔美团自然单、1笔线下单，3笔干预单购买成本保留0；KW1114那笔销售原成本24.44元已正确。`work/test_six_sku_cost_correction.ps1` 离线覆盖44项身份、月份边界、增减成本、数量、零成本真实单、干预/取消保护、线下单及月表小数分保留检查，零外部写入；72个PowerShell入口及运行契约检查通过。
- 首次事务TX-20261116-152604-11020B2A在整月派生账重建后被“非目标订单金额变化”保护拦截，已于15:33:55全部回滚。只读查明旧10月收入中无关订单3402325102401332481保留成本20.976元，而订单汇总显示20.98元；整月重建会把该精度差带入月表。专项改为仅写目标E列，保留其他SKU/其他订单的小数分成本，不修改通用简账逻辑，不扩大为历史精度清理。
- 已完成：事务TX-20261116-154403-193DD45F于15:47:48提交，22处写前快照；6个SKU档案、7笔美团商品成本及1笔线下单成本已更新，收入表只写8处目标E格。订单原收入、配送费、其他商品快照、非目标订单金额和库存逐项比对未变；源表、10/11月收入及驾驶舱公式校验成功。10月成本增加1.87元、利润减少1.87元；11月成本净增加12.36元、利润减少12.36元。11月15日美团1号3202389680435550906成本0→17.78、利润18.26→0.48；线下OFF-20261115-5A6EB76B成本24.44→17.78、利润4.56→11.22。完整纠正明细仅保存在忽略的本机state/six_sku_cost_correction_20261116_<事务号>.json，不上传经营数据或凭据；此次已完成，不应再次补记或全量重跑。

### 日结和小时通知只提醒未解决的配送、退款事项

- `work/delivery_fee_extract.mjs`、`agent/delivery_fee_policy.mjs` 与 `agent/sync_delivery_fees.ps1` 复用现有浏览器、麦芽田技术服务流水和订单汇总。只对已有人工确认标记、麦芽田仅一笔有效完单、其他平台无实付或未结清派送的订单做已确认金额核对。唯一流水与配送、小费合计一致则不提醒；结算页暂未返回该单时，若眼下可证实的扣费未超过人工金额，后台复查，不重复催录。新金额冲突、赔付、多笔完成及无法识别配送记录仍提醒。不凭字段名估算溢价，只影响提醒和复查队列，不覆盖人工金额。
- `work/sync_meituan_orders.ps1` 在退款观察记录带上平台与入账订单状态；`agent/run_sync_and_notify.ps1` 在日结卡片、文字及小时通知生成前过滤已经整单取消且账表排除、售后记录已判为完成但无可用金额和商品明细的无须改账项。原始售后证据照常留存和复查；真正的处理中、识别失败、已扣款待退货确认仍提醒。通知写明账上现状以及是否需要手动核对，不改收入、成本或库存口径。
- 回归入口：`node work/test_delivery_fee_sync.mjs`、`work/test_fast_sync_policy.ps1`。预览不写飞书、不补发历史卡片、不改平台状态。

### 麦芽田技术服务费随配送核算

- 两边都有正数时，只有同一美团订单、麦芽田唯一完单且无额外扣款、青云聚信只读配送历史仅有一笔完成运单、同为美团跑腿且金额一致、完单相差不超过30秒、无独立扣款或运单冲突迹象，且麦芽田有一笔能对应到该订单的已结算技术服务费，才按麦芽田配送实付加技术服务费计一次。青云聚信同趟显示值不再另加；证据不足或账上已有更高/不同的人工费用时不改账，继续复查。只在双边正数候选单上额外读取青云聚信单轮配送历史，不修改配送平台。
- `work/sync_meituan_orders.ps1` 在保留麦芽田自动入账金额时一并带回已结算的服务费标记，避免订单更新后把已入账的服务费当成另一平台可覆盖的普通配送费。
- `agent/run_sync_and_notify.ps1` 将仍未解决的逐单配送费冲突单独通知，不再在日结重复列出。按订单与稳定的扣款证据去重，成功发送后才在 `agent/state/delivery_fee_alert_receipts.json` 保存回执；变化的实付、运单或待核原因可再次提醒，待查队列和跨日补录更正不受影响。不改小时/日结计划，也不批量重算或补记历史。离线回归：`node work/test_delivery_fee_sync.mjs`、`work/test_delivery_defaults.ps1`。
- 指定订单的补录已完成，订单汇总和月度账表回读、公式校验均通过。正式读取路径只读复测识别两边是同一趟，确认保留已入账金额、不再列入待核对。订单和实收利润明细留在飞书账表；不以新事件重跑补录。

- 2026-11-20 起，现有小时、跨日及日结配送费入口在麦芽田有唯一、可自动确认的配送实付时，只读核对「麦芽田钱包 → 流水明细 → 财务结算 → 技术服务」。`work/delivery_fee_extract.mjs` 使用已绑定 Chrome，按结算日期读取明细、校验笔数与总额，按完整美团订单号匹配唯一已完成扣款；`agent/delivery_fee_policy.mjs` 按实付与技术服务费相加，不硬编码单价、不按派单次数、不使用 `premium_fee`。复用配送费列和原事务，备注留存技术服务费金额和结算日期，不另外列经营支出。
- 费用未结算或查询不完整时，不估收技术服务费，继续在七日窗口复查；已记录的正数费用不因缺证据而调低。重复或冲突继续保护原值；不绕过人工金额、小费、附加费等原有保护。不改计划任务、平台订单、库存，不全量追补历史。回归入口：`node work/test_delivery_fee_sync.mjs`。

### 2026-11-16 取消重发的实际配送费用识别

- 主入口仍为小时/夜间 `agent/run_sync_and_notify.ps1` → `agent/sync_delivery_fees.ps1` → `work/delivery_fee_extract.mjs`。青云聚信多轮发单时追加只读 `/api/pc/delivery/progressTrack`，由 `agent/delivery_fee_policy.mjs` 校验轮次、运单身份、完成状态、实付、取消费及附加费；仅一笔完成且其余取消费用明确为0时，采用该笔实付，不再仅因发单次数大于1拦截，不相加已取消运单的报价。
- 多笔完成、非0取消费/小费/附加费、人工金额冲突及缺失/重复/不完整证据继续保护原值并复查；不把赔付或二次配送费用并入首次配送费。麦芽田保留现有详情核对与冲突保护；无正数默认自配送、已知正数不得清零及干预单不自动查询的口径不变。
- 回归入口 `work/test_delivery_fee_sync.mjs` 覆盖实际的“完成7.33元＋多轮取消0元”结构、取消报价不入账、异常金额/身份/历史、请求失败及人工金额保护；离线模拟只读接口，无经营表或平台写入。既有PowerShell配送测试及运行契约检查仍须通过。无需修改计划任务或授权；本轮不重算历史账、不重复补录已人工修复的订单。
- 验证结果：118项Node配送、25项PowerShell配送、20项零费默认、33项轻量同步、27项夜间完成边界、23项订单状态测试及71个PowerShell入口/运行契约检查通过。通过正式浏览器序列化读取路径，对2026-11-15订单3302389813279749611进行只读预演：两平台查询成功，模拟原费用0时识别青云聚信完成实付7.33元，待查队列为空；预演不写经营表、不持久化队列、不重发日结，关闭自建标签页。下次现有小时任务自动加载。

### 2026-11-15 红包费用说明分号校验修复与指定补记

- `agent/record_finance_event.ps1` 的 `Get-OperatingExpenseState` 只在下一条带日期的月度事件条目前拆分备注，保留项目说明中的中文/英文分号；兼容同一备注中其他现金支出、老板取款等既有事件边界，不改变金额、费用分类、幂等事件或事务回滚规则。离线入口 `work/test_operating_expense_notes.ps1` 模拟真实写入/回读、重复识别和跨表保护，不访问飞书。
- 恢复范围仅待确认项651EF1E3的2026-11-15新增骑手红包2元，复用原事件及财务事务，先预览、后写入、回读和公式校验，成功后才关闭原待确认项；不能覆盖原有红包或重复补记。只影响11月支出及相关月度费用，不重算商品成本、历史订单或平台库存。
- 配送只读核实：截图中的3302389813279749611在青云聚信有两次发单、当前完成派送实付7.33元，保持原费用冲突保护；店主随后明确取消赔付目标为3402390191190582549。后者青云聚信订单/配送跟踪实付0元，麦芽田日志11-15 21:06为“全部取消配送”，但当前详情/日志无实际赔付款证据；顾客端配送费2元及派送报价不得当作取消赔付。店主于11月16日确认暂按取消赔付0元处理，不新增赔付支出；以后若出现实际扣款凭证，再按真实金额补记。两订单不得混淆，不把赔付与红包合并。浏览器操作仅查询并关闭本轮新建标签，不取消或更改平台订单。
- 23:51:39已用原事件成功补记红包2元，11月支出第66行回读一致，第63行原有2元保留；未调用成本重建或月度收入重建，既有公式校验成功。已用原队列工具确认事件成功后关闭651EF1E3并保存备份，后续只读确认该项不在队列。专项35项、费用汇总12项、日结明细34项与71个PowerShell入口/原运行契约通过；专项补记已完成，不得再以新事件重复登记。

### 2026-11-15 经营日结毛利及利润计算明细

- `agent/run_sync_and_notify.ps1` 的日结卡片、文字兜底及跨日更正共用分项明细：经营毛利=线上与线下扣佣后收入－商品（含订单赠品）成本－首次配送费；经营利润=经营毛利－推广费－补单费用－骑手红包－售后追加配送费－其他经营费用。数字直接来自目标日月份收入/支出读取，不额外查询浏览器、不重建成本或历史账。日结有金额或费用待核对时才标记利润暂估；正常零元推广不会单独触发。
- `agent/expense_accounting.ps1` 仅增加骑手红包的展示子合计及剔除红包后的其他费用，保留原有费用分类和总额，确保红包不重复扣除；采购/取款等排除规则不变。缺少成本/费用或推广抓取失败保留待核对、暂估提示，旧快照缺少明细时兼容现有格式，不编造分项。
- 依赖既有飞书读表/通知入口，新增展示没有经营表写入或计划任务配置变更；使用现有 `-SkipSync -ForceResend` 可按当前账表重发样例，不调用成本重建或库存同步。专项离线入口 `work/test_daily_profit_details.ps1` 验证读取、分类拆分、卡片/文字/跨日三种展示及零成本、负利润、待核对场景，不访问正式账表。
- 已验收：明细专项34项、费用汇总12项、跨日27项、临期卡片11项、轻量同步33项、夜间完成27项通过，70个PowerShell文件及原运行契约通过。10:49:59使用现有只读摘要路径成功重发11月14日Card 2.0（非文字兜底，无卡片错误）：经营毛利362.61－228.59－36.07=97.95，经营利润97.95－30.09－10.47－7.00－0－0=50.39。同步、成本重建、月账刷新与审计均跳过；赠品核对更新0格，本轮未改经营表、库存、授权或计划任务。

### 2026-11-15 配送取消误判与跨日订单日结补齐

- `work/meituan_order_extract.mjs` 将订单取消与配送取消分开识别，保留原始状态证据；只有明确整单取消才排除收入。`work/sync_meituan_orders.ps1` 在旧取消单恢复有效时，只清除该单取消产生的零成本占位，普通已成交零成本仍冻结；输出受影响日期供日结更正。
- `agent/run_sync_and_notify.ps1` 小时/补录同步只读当天和前一天，沿用跨月分段、差异写入、指定订单成本初始化和相关月份刷新，不扩大为全历史重建。补齐过去日期订单或配送费时，提交后用该日期最新收入/支出发送简短更正；费用/成本未齐仍标暂估，失败不回滚已提交账目。依赖原有已绑定Chrome、飞书用户授权、财务事务及通知入口；禁止操作美团订单/库存。
- 本轮恢复目标仅2026-11-14美团9号单3402388953856956469及11月派生账表，采用现有轻量同步入口和事务，先核实状态、商品身份和配送费，写后回读及公式校验；不可为求完整而全量重跑成本或修改其他历史单价。恢复结果须另行登记，不凭离线测试报告真实成功。
- 离线验证入口 `work/test_meituan_order_status.mjs`、`work/test_cross_day_orders.ps1`，覆盖配送取消/整单取消、跨日跨月窗口、取消零成本占位恢复、真实零成本冻结、旧日期更正与不变数据不重发；仅模拟内存数据，不访问正式账表。
- 已验收：订单状态23项、跨日26项、轻量同步33项、默认配送20项、夜间完成27项、退款12项及Node配送64项通过；69个PowerShell入口/运行契约通过。真实轻量补记事务 `TX-20261115-101320-8EF32D4E` 于10:21:37提交，10:22:02完成，变化订单仅3402388953856956469、相关月份仅2026-11，未执行全量重建或库存导出。
- 写后回读：订单汇总第506行及11月收入第55行，已完成自然单、收入39.87、成本20.34（KW3058/3055/4087/4013各1件，分别12.50/1.70/2.30/3.84）、麦芽田实付配送4.65、单笔利润14.88。11月14日9笔有效单=7自然+2干预，订单利润97.95－经营支出47.56=50.39；对比旧日结35.51增加14.88。指定公式与11月完整性审计通过，跨日日结更正文本已成功发送。原完成记录保留历史事实，不篡改旧通知；后续重发按更新后的账表读取。本轮补记已完成，无须重复执行专项恢复。

### 2026-11-14 无骑手配送费默认自配送、停止逐单重复提醒

- 主入口仍为每小时及00:00的 `agent/run_sync_and_notify.ps1` → `agent/sync_delivery_fees.ps1` → `work/delivery_fee_extract.mjs` / `agent/delivery_fee_policy.mjs`。依赖原有已绑定Chrome、两家配送平台只读查询及飞书账本事务；无正数实付时默认自配送0元，不再生成业务待核对或逐单催补消息。连接失败保留原金额和本机诊断，后台重查；金额冲突仍告警，禁止用查询失败清除已知正数。
- 当天自然单每小时继续检查，昨日0元订单跨日再查，未完成配送/查询失败保留复查队列；默认自配送标记不等于人工锁定，后续正数可补入。读取订单汇总、干预订单及相关月收入，仅通过原事务修改自然单配送费和来源备注、刷新受影响月份，不改变订单分类、不改美团库存。
- `work/sync_meituan_orders.ps1`、`agent/record_finance_event.ps1` 的干预记录零配送费使用自配送默认；`agent/sync_daily_ledger.ps1`、`agent/expense_accounting.ps1` 和日结快照使用相同口径，兼容旧支出表中0元配送费的待补录来源，不把平台扣款或商品成本空白当0。历史已填正数保留，不全量倒改经营数据。
- 验证入口 `work/test_delivery_fee_sync.mjs`、`work/test_delivery_fee_sync.ps1`、`work/test_delivery_defaults.ps1`、`work/test_expense_accounting.ps1`；默认专项执行真实通知分支、配送写入/回读循环及新增干预单分支，全部使用内存表和模拟查询，不访问真实经营表。`work/test_self_delivery_confirmation.ps1` 补入11月10日已增加的预览错误分类依赖，避免离线用例遗漏依赖而误报。无新增计划任务、凭据或全局依赖，脚本在下次任务调用时加载；本轮不重发旧日结、不重建历史账。
- 本轮离线验收：Node配送64项、PowerShell配送25项、默认配送20项、费用汇总12项、自配送确认16项、轻量同步33项及夜间完成27项通过；68个PowerShell文件语法/BOM及现有运行契约通过。真实经营表写入0，未读取凭据、未重启监听器或调整Windows计划任务；下一轮真实整点同步的外部查询结果尚未验收。

### 2026-11-10 信息缺失消息停止循环重试

- `agent/lark_event_bridge.ps1` 区分确定性预览校验失败与临时故障；信息不足在回执送出或可靠入队后记为 `needs_clarification`，同一原消息不再重放，新消息仍正常处理。网络、限流及读表故障保留重试。只说“没有收入”而缺少实际交付信息时不能执行实际履约动作，更不能据此清零商品成本。
- `work/stop_no_income_replay_20261110.ps1` 默认只读；店主授权 `-Apply` 后，仅在既有消息锁和账本锁内追加固定消息哈希的待补充状态，保留失败证据和缓存，不删除消息、不改账、不动其他待确认项，不可盲目重跑。`work/test_message_failure_retry.ps1` 通过真实入口和模拟回执离线验证分类、去重、临时故障重试，禁止访问真实飞书。
- 已验收：23:44:52仅将原循环消息追加为 `needs_clarification`，保留18次失败记录；只读复验显示已停止且零新增写入。23项专项、既有消息桥回归及67个PowerShell入口/运行契约通过；23:48:11仅重载本项目Live监听器及其所属事件消费子进程，新监听器28180，事件服务running且仅1个消费者。23:48重放不再执行该旧消息的失败预览；未更改订单收入、成本、库存、任务计划或凭据。后续补充必须作为新消息处理，不能把本次停止当作退款已记账。

### 2026-11-09 同商品拆行识别及KW5024指定订单补记

- `agent/record_finance_event.ps1` 的实际履约定位仅允许稳定商品ID、规格、售价一致的原订单多行合并数量；缺失ID、多规格或售价不同仍拒绝。显式定位符使用同样检查，预览不修改原始行。`work/test_order_actual_sku_identity.ps1` 负责离线回归，不访问飞书。
- `work/recover_kw5024_order_20261109.ps1` 是店主授权的一次性补记入口（默认只读预览，`-Apply` 才执行，不可盲目重跑）。固定核验2026-11-08美团5号单3402379981240466045、商品ID51185971728及主表第657行，复用现有财务事务、SKU成本修改及订单赠品入口；原购56片保持销售额，多交付24片作为无额外收入的赠品，合计80片按0.3725元计成本。只修该订单和11月简账；禁止改收入、配送费、其他历史订单或美团库存。写后回读成本、利润和公式，失败走既有回滚，成功记录幂等结果。
- 拆行数量对比按同一商品合计，不逐行把55、1与合计56错误比较；保留原商品后追加新商品的收入分摊也遵循同样口径。离线测试修正了否定断言参数与外层预览变量同名造成的递归，33项订单身份/履约及23项赠品测试正常完成；66个PowerShell入口和运行契约检查通过，外部测试写入为0。
- 正式补记事务 `TX-20261109-002333-4FD24ED1` 于2026-11-09 00:29:40提交；订单汇总第476行及11月收入第33行成本29.80元、利润0.58元，实收36.75元、配送6.37元保持不变，原商品销售额39.20元不抬高。公式校验和只读幂等复验通过；只在成功提交后以既有队列工具关闭已恢复项 `0A6966C8`，未重复添加赠品或执行旧实际履约80片预览。旧队列维护工具为无BOM脚本，本次使用PowerShell7执行，不改其文件或原运行任务。

## 主运行链路


```text
飞书消息
  -> agent/lark_event_bridge.ps1
  -> agent/codex_chat_bridge.py（理解和生成结构化动作）
  -> agent/record_finance_event.ps1（预览/确认/确定性执行）
  -> agent/finance_transaction.ps1（事务、回滚、幂等）
  -> 飞书经营表 + agent/state

Windows 计划任务
  -> agent/run_scheduled_job.ps1
  -> agent/run_sync_and_notify.ps1
  -> 美团只读提取 + 订单/成本/简账同步 + 完整性校验 + 飞书通知

每天 10:00
  -> agent/send_daily_traffic_suggestion.ps1
  -> 飞书关键词库 + 最新库存快照 + 最近 30 天自然订单（仅作参考）
  -> 飞书私聊一条“引流款运营建议”
```

同步采用三级路径：每小时只处理变化订单；每天 00:00 回看最近 7 天退款、核对全部有效补单，并只修相关订单/月份；每周一 00:00（周日晚结束后）先做全历史只读审计，只有审计失败或显式 `--full-rebuild` 才允许全量重建。证据不完整时停止写入并告警，不得自动扩大范围。普通补货只更新补货记录和 SKU 当前成本，不能自动倒改历史订单和简账。

指定订单或月份刷新若发现旧版数据把正数人工配送费只保存在月度收入表、而订单汇总仍为 0，`agent/sync_daily_ledger.ps1` 会在同一经营事务内按完整订单号把金额回写到订单汇总并增加“人工确认配送费”来源标记，然后继续当前操作。无法唯一定位订单时仍停止；不得静默丢弃或改写存在金额冲突的配送费。

## 当前功能登记

### 2026-11-08 自配送确认兼容自然单与真实预览

- `agent/record_finance_event.ps1` 的旧 `ConfirmSelfDelivery` 动作复用 `SetOrderDeliveryFee` 的订单定位和写入分支，金额固定0；按实际记录区分自然单/干预单，禁止为录自配送而新增干预单。自然单只更新该单配送费与人工确认来源，保留商品成本，沿用既有事务和所属月份刷新，不改平台库存。
- `agent/lark_event_bridge.ps1` 对自配送确认执行真实只读预览，不再合成“成功”结果；预览及完成回执按实际订单类型描述影响范围。旧待确认项仍可重试，未知订单/已取消自然单须在预览阶段拒绝，不清理或替换其他待确认项。
- `agent/codex_chat_bridge.py` 明确普通自配送优先生成通用配送费动作（金额0），旧动作保留兼容。离线测试使用真实执行分支、内存账表与模拟CLI，不写正式经营表。恢复范围仅 `61AD3C2C`／订单 `3402378304070746079`，执行后回读配送来源、所属月利润及公式，成功后才关闭原待确认项。
- `work/test_self_delivery_confirmation.ps1` 以内存账表、真实执行分支及模拟CLI验证自然/干预单、0元保护、未知/取消自然单拒绝、只读预览及回执类型。16项专项、25项PowerShell配送、54项Node配送、66个入口契约与消息桥回归通过，测试未访问真实经营数据。
- 已恢复：事务 `confirm-61AD3C2C-20261108004104` 于00:43:08提交，00:43:11回执并关闭原待确认项；订单汇总第469行及11月收入第28行回读一致：实收25.32元、货物成本14.90元、配送0元、利润10.42元，自然单类型和商品成本未改。原备注保留并增加人工确认配送费0元标记，两处对应公式校验成功。不可把本次确认当作新增订单或再次扣费。
- 生效步骤：只重启本项目的Live消息监听器及其所属事件消费子进程以加载新预览代码，不停止RetryPending、同步或其他应用，不修改任务计划/凭据；重新验证事件健康后交付。专项修复已完成，无需重放原请求。
- 生效验收：00:45:29仅重载旧Live进程8728及其2个所属消费子进程，新监听器32108隐藏运行；只读事件健康为running、active_consumers=1、user/bot均ready，重放仅跳过既有已处理消息，没有执行额外经营修改。计划任务配置未改；店主随后已明确同意提交并推送GitHub，仅发布本轮代码、测试和说明，不纳入运行状态、授权或经营数据文件。

### 2026-11-06 后台授权恢复与夜间完成状态修复

- `agent/check_lark_user_access.ps1` 为临时Windows只读诊断任务入口：固定当前用户授权目录，读取驾驶舱A1单元格，再读取本地授权状态；只保存安全分类和运行环境，不登录、不复制或输出凭据，不写经营表。临时任务须经店主同意创建，清理另行确认。
- 例行同步以实际最小读表验证用户权限，状态查询仅取本地元数据，不先执行额外的 `auth status --verify` 网络校验。读取失败仍停止经营写入；不得把维护窗口成功当作真实计划任务成功。
- 夜间恢复区分“业务待核对”和“技术步骤未完成”：前者保留飞书提醒但不触发整轮重跑；推广未取得、库存降级、配送查询失败等技术问题仍允许恢复。独立完成记录不被白天小时同步覆盖；正式完成与失败边界须经离线测试和真实后台验证。
- `agent/runtime_paths.ps1` 的共用完成策略由 `run_scheduled_job.ps1`、`ensure_lark_event_bridge.ps1` 同时使用；`run_sync_and_notify.ps1` 只为成功、非预演、未跳过订单/库存且无技术缺口的夜间结果写 `last_completed_night.json`。保留旧健康记录兼容，不用小时结果或人工核对警告推断夜间失败。看门狗还识别正在执行的原生PowerShell同步，避免重复启动。
- 2026-11-06 13:01真实临时任务 `Petstar-Lark-Diagnostic-20261106` 以小时任务相同Windows用户/交互会话运行，最小读表退出码3、用户状态missing、注册表可见条目2个，确认后台尚未恢复。此任务只按店主授权做诊断，未重新登录、未复制token、未改经营数据；等待店主再次同意真实后台授权及本轮临时任务清理，禁止自动删除其他旧授权任务。
- 本地CLI日志可确认01:52的一次 `auth status --verify` 调用刷新接口得到HTTP400，但未留存服务端业务错误码，不能断言是账户切换、普通过期或某个特定平台错误。官方v1.0.98 `internal/auth/uat_client.go` 的不可重试错误分支会清除该代失效凭据；这解释了可能的missing路径，不等于已证明具体拒绝原因。移除重复联网校验可减少无谓刷新，不能承诺平台永不撤销授权。
- 验证：23项授权顺序/夜间完成边界专项、24项全天调度、15项夜间恢复、65个PowerShell入口及消息桥回归通过，真实账表写入0。新增专项为 `work/test_lark_night_completion.ps1`，使用内存响应与临时状态文件，不读取真实凭据；真实小时同步和新一轮夜间完成记录仍需授权后验证，当前不报告恢复成功。
- 店主本轮已明确同意重新发起后台飞书授权，并允许验证结束后清理 `Petstar-Lark-Diagnostic-20261106`。临时授权任务 `Petstar-Lark-Reauthorize-20261106` 复用现有桌面授权脚本和小时任务同一交互用户，仅在本机临时目录保存短期申请及安全结果；打开官方确认页后等待店主点击，再做后台只读探针及正式小时同步验证。不读取或复用11月5日过期申请，不复制维护窗口凭据，不修改原定时任务计划。
- 本次13:35已打开官方确认页，后台授权轮询13:35:42提前退出（安全分类 `authorization_command_failed`、退出码3），不能报告授权成功。当前申请有效期600秒；若店主在有效期内完成确认，使用同一临时任务及申请 `-Resume` 续接，不盲目重复申请。新任务和诊断任务保留至验证结束；本次仅诊断任务已获清理许可，其他旧任务不得删除。
- 15:22店主告知已授权后，实际任务记录显示14:08:27及15:02:24小时同步已成功（非预演、非跳过、真实最小读表通过），故不再续接13:35的过期申请。临时诊断脚本15:23出现CLI退出码0但解析阶段报错，修正范围仅安全诊断封装，不因该误报重新授权或清除凭据；修复后再回读后台探针，完成后仅清理已获准的诊断任务。
- 临时诊断的误报已最小复现为Windows PowerShell后台默认编码与CLI的UTF-8输出不一致；补齐输出编码设置后，15:30:17实际后台探针成功（读表退出码0、user ready/valid），并加入离线防回归。该问题仅在本轮新增诊断工具中，不能据此否定14/15点正式同步，也不能将其误作凌晨授权missing的根因。等待手动启动正式小时任务复验，夜间完成策略仍只有离线验收，尚未等待下一次午夜。
- 最终验收：15:31:53主动启动原 `Petstar-Hourly-Sync`，15:34:21完成、任务退出码0，非预演、非跳过，实际用户读表通过，当天1单及配送查询完成、配送待查0单，无变化轻量路径未重算成本/简账。下一次16:00，全天触发器未改。唯一业务警告仍为历史补单 `3402374350443155017` 的配送确认字段缺失，未据此猜费用或擅改订单；结果 `recovery_required=false`，不触发技术性整轮补跑。
- 27项授权/完成记录专项（含真实Save-RunState临时状态写入及编码防回归）、24项调度、15项夜间恢复、65个PowerShell入口契约通过；离线测试不访问真实凭据和经营表。夜间完成策略尚未经历下一次真实午夜，只声明离线验证完成。
- 按店主明确许可，仅清理本轮 `Petstar-Lark-Diagnostic-20261106` 临时任务；脚本及安全诊断结果保留可供重新创建。未删除临时授权任务、11月5日旧任务、授权文件或任何凭据。
- 发布边界：店主随后明确确认将本轮改动提交并推送GitHub；仅纳入上述程序、离线测试和说明，不上传运行状态、授权申请、日志、工作簿绑定或任何凭据。授权拒绝的具体业务错误码缺失，无法证明是账户切换或普通令牌到期；减少重复联网检查不能替代平台最终授权，也不能保证永不需要人工重新授权。

### 2026-11-05 私下退款与同货号多规格实际履约修正

- `agent/record_finance_event.ps1` 的 `SetOrderActuals` 优先使用该订单商品行的稳定商品ID定位成本主表，不再仅凭重复KW拒绝已明确规格的订单；显式SKU定位符仍需核对主表身份。同一订单同号多规格、已知原ID无法唯一匹配或主表定位失效时停止，不按相同成本猜规格；缺少原ID的旧记录仅沿用原有唯一货号匹配，不放宽重复货号限制。
- 调整范围为店主明确指定订单的最终实收、实际交付商品、该单成本账及所属月份简账；保留未指定的原配送费，不改SKU单价、美团商品库存或其他历史订单。不新增一笔退款经营支出，避免收入调减后重复扣款。
- 实际履约结果补齐标准 `date` 字段，确保后续简账只刷新订单所属月份；执行器失败同时输出结构化业务原因，避免原生stderr只留下脚本行号。
- `work/test_order_actual_sku_identity.ps1` 以内存主表和原订单验证身份优先、冲突拒绝、零/缺失成本边界及预览路径；不得向飞书写测试数据。真实补记使用既有事务入口，先预览后执行并回读公式及订单利润；原失败消息仅在成功补记后停止重试。
- 已完成验收：23项专项、23项赠品、8项补货、33项轻量策略、24项调度、54项配送及消息桥/63个PowerShell入口运行检查通过，正式无效规格预览也能透传业务原因且零写入。原失败请求由后台恢复为 `A5446878`，店主确认后使用既有RetryPending执行；事务 `confirm-A5446878-20261105112104` 于11:29:15提交，成功回执11:29:18，待确认队列清空。16:05再次回读11月4日美团3号单 `3402373820497768164`，KW4025按商品ID51180062747实际交付5条、KW4152保留1瓶，最终实收11.96元、货物成本9.44元、配送5.60元、利润-3.08元；订单汇总与11月收入第16行一致，后续小时同步未覆盖人工履约修正。不改平台库存，不额外重复登记退款支出，不可把此历史补记当作新退款重复扣款。

### 2026-11-05 全天每小时同步

- `agent/configure_petstar_scheduled_tasks.ps1` 将普通小时触发器扩展为01:00—22:00，23:00复用原补录提醒、00:00复用日结入口，覆盖全天24个小时而不设置同刻重复同步。新增 `-HourlyOnly`，默认预览，`-Apply -HourlyOnly` 仅更新既有小时任务触发器并回读验证；不重装看门狗、提醒、推广、周审计或授权任务，不修改账户/登录方式/密钥。
- `agent/run_scheduled_job.ps1` 的Night/Weekly/NightRecovery在成功完成前一日日结后，串行调用当天轻量同步（SkipInventory、Silent），周一先完成该轻量同步再执行周审计，避免周审计延误凌晨新订单；23点原Reminder不变。失败保持真实退出码，不带半成品继续写入，不把小时同步升级成全量重建。
- 00:20/00:40恢复改读 `last_healthy_night.json`，当前日轻量同步覆盖 `last_run.json` 不会让已成功日结重复重建。`work/test_all_day_schedule.ps1` 通过假任务接口和实际调度分支离线验证24小时覆盖、跨月日期、执行次序、失败中断及健康日结判断，外部经营写入为0。
- 运行仍依赖本机开机、Chrome已授权且平台已登录；关机时本地任务无法执行。配送未结算继续待查，补录后仅刷新相关订单/月份，不能承诺00点拿到未来才结算的骑手费用。
- 安装验收：2026-11-05仅更新小时任务的22个触发器，原账户、执行入口和设置保持不变，其他9个任务XML对比无变化。10:23:45实际启动后台小时任务，10:26:12同步成功，任务退出码0、下次11:00。24项离线调度、15项夜间恢复、25项PowerShell及54项Node配送、23项赠品、8项补货、33项轻量策略和消息桥回归通过；62个PowerShell入口可靠性检查通过。午夜复合入口的执行顺序已离线验证，尚未等待真实午夜触发。

### 2026-11-05 夜间事务恢复与跨日配送费复查

- `work/recover_night_transaction_20261105.ps1` 仅恢复 `TX-20261105-000009-CD6BC333` 的写前快照，默认预览，`-Apply` 才在同步锁及经营写锁内回滚；不恢复其他事务、不改平台数据、补货或历史成本。必须先确认当前授权可用，恢复后校验快照与核心公式；专项恢复入口，不可盲目重跑。
- 本轮核对2026-11-04第6单及23:45第7单配送费：夜间库存步骤失败在配送费复查之前，待查队列并不代表费用已经入账。恢复与补同步仅以实际平台配送实付为准，不把待完成/查询失败当0元。
- `agent/runtime_paths.ps1` 新增 `Initialize-PetstarLarkUserEnvironment`，供计划任务及直接同步入口统一清除宿主路由标记并选择当前Windows用户授权目录，只影响子进程环境，不读/复制token。看门狗夜间恢复统一走仓库内计划任务入口，不再从旧Hermes专用脚本绕行；现有Windows任务无需重装。
- `work/sync_meituan_inventory.ps1` 与 `agent/sync_sku_master_by_identity.ps1` 的失败路径改为关闭/加入既有事务后抛出原异常，避免嵌套脚本 `exit` 吞掉根因；本地工作簿JSON显式按UTF-8读。失败仍回滚，禁止带半成品提交。
- `agent/sync_delivery_fees.ps1` 与 `agent/delivery_fee_policy.mjs` 每小时除当天全部自然单和持久待查队列外，额外发现前一天零/未知且未人工确认的费用；只加一个日期，不扫描全历史。费用后结算/前次任务中断均可续查。跨日补录仅刷新相关月份，在提交成功后发费用更正提醒；未知费用继续警告“非确认免费、利润可能偏高”，不能猜实付或改平台数据。
- `work/test_night_sync_recovery.ps1` 离线验证授权环境一致、嵌套错误透传、UTF-8读取及看门狗统一入口；配送Node/PowerShell回归覆盖跨日无队列补查及人工值保护，均不写真实经营表。
- 2026-11-05恢复记录：原事务09:28完成回滚；额外回读校验遇到字典/对象表示差异误报，已修正校验器并加回归，未据此改业务值。随后09:46补日结事务 `TX-20261105-093027-AACB38C0` 提交、11月一致性审计与公式校验通过，只初始化新订单成本并刷新2026-11，无全量重建。补齐23:45第7单 `3202374541264510287`：配送5.60元、利润约7.65元；店主确认第6单 `3402374350443155017` 自配送0元，独立事件09:47提交且未重算商品成本。当天订单利润16.81元，经营支出4.75元，净利润12.06元。
- 尚未解决的授权边界：09:48实际启动 `Petstar-Hourly-Sync`，后台仍返回用户凭据missing；同一Windows用户、相同授权目录，后台可见注册表条目2个，维护环境3个。统一入口本身不能证明真实后台可用，禁止宣称自动恢复；待店主同意后在真实桌面/任务环境授权，再实际运行任务验证。不复制token、不盲目重装任务或放宽权限。
- 更正与验证：只读重发不应把 `@($null)` 产生的空项当作跨日补录，已加空项/订单号/日期保护并验证（14项夜间专项、54项Node配送、25项PowerShell配送、61个入口可靠性及23项赠品回归通过）。09:53重发的11月4日日结无警告、净利润12.06元；两单费用来源均已回读确认。
- 店主已同意真实后台重新授权，临时任务 `Petstar-Lark-Reauthorize-20261105` 以当前用户交互登录、普通权限运行既有 `agent/authorize_lark_desktop.ps1`，请求/结果仅放本机临时目录，不纳入仓库或运行状态备份；已在桌面打开官方授权页、不展示授权详情。等待店主完成后必须再次实际启动每小时任务；验证后清理本轮临时任务及临时授权文件，原有同步任务保留。
- 授权帮助脚本增加 `-Resume` 续接原短期申请，原生stderr等待提示不得中断Windows PowerShell 5.1，失败仅保存安全错误分类（无凭据原文）。15项专项离线测试包含真实本地CMD stderr夹杂stdout JSON用例。首次授权任务提前退出，当前申请仍有效，等待店主在已打开页面完成后续接轮询；尚无后台授权成功结论，不自动重复创建授权申请。
- 上述“尚未恢复”状态已于2026-11-05 10:03更新：店主完成页面授权后，10:00真实Windows小时任务运行成功（LastTaskResult=0），最小读表验证成功，无变化轻量路径未重算成本或简账。跨日复查确认6号单人工自配送保护、7号单5.60元，待查0单。旧临时授权辅助结果文件仍可能显示先前失败，不能据此反复续接已过期申请；以实际后台授权读表及任务结果为验收依据。
- 调整前时段曾为09:00—22:00普通整点、23:00补录提醒并同步、00:00前一日日结，00:20/00:40仅日结失败补跑；此旧安排现已被上方“全天每小时同步”登记替代。配送实付未结时仍明确暂估、继续跨日追查，不承诺00点一定取得最终骑手实付。

### 2026-11-04 赠品具体规格定位与待确认恢复

- `agent/record_finance_event.ps1` 的 `AddOrderGift` 使用纯计划函数 `New-OrderGiftPlan`，接受普通KW/CSX或查询返回的 `sku_ref:行号:商品ID×数量`；安全引用逐次复核行号与商品ID，未知成本继续待核对，不以重复货号猜规格。赠品显示仍为当前KW，已定位的商品ID保存在原备注栏的系统标记中，不新增列、不改SKU单价或平台库存。
- `agent/rebuild_cost_snapshots.ps1` 优先按赠品备注中的稳定商品ID归属成本账，已存在该标记时不得退回可能改绑的KW；旧赠品无标记时保持原匹配规则。指定订单赠品确认后只更新该单及实际涉及SKU、所属月份；待同步赠品只暂存，预览不得触发成本或账表写入。
- `work/test_gift_sku_reference.ps1` 通过真实纯计划函数和内存表覆盖重复规格、失效引用、零/未知成本、数量、身份保留及幂等预览边界；禁止向飞书写测试数据。待确认恢复只允许新增该赠品预览及发送通知，保留既有干预待确认队列，不代替店主确认经营写入。
- 原失败消息已由既有重放机制于2026-11-04恢复为队列第2项 `0B8A6C14`，仅含 `AddOrderGift`，安全定位仍为主表第163行及商品ID51181657345，赠品成本1.40元；恢复当时第1项 `4022CA2B` 干预请求未执行、未覆盖，飞书通知已只读回查到。后续队列正常推进，最终核对时赠品已是当前待确认项；本轮未代替店主确认任何经营写入。普通“确认”仍按原先进先出规则处理。
- 23项赠品规格专项、批量补货安全定位、消息桥和运行可靠性离线回归通过；真实 `AddOrderGift -DryRun` 返回正确规格及1.40元，赠品记录与主表第163行前后只读比对一致，目标赠品仍为0条。未执行真实赠品记账，等待店主在飞书确认；当前订单类型以实时订单表为准，不沿用旧对话的自然单成本推算。
- 注意旧 `work/test_gift_order_formula.ps1` 会向正式订单汇总Z1:Z3写公式后清空，不属于离线测试；本轮尝试在CLI访问阶段失败、未发出写入，不得扩大权限盲目重跑。后续验收用零外部写入的纯函数回归及 `-DryRun` 前后只读比对，真实赠品入账仍需店主另行确认。

### 2026-11-04 已确认规格的批量补货安全定位

- `agent/record_finance_event.ps1` 的 `BatchSkuMaintenance` 补货项目接受查询返回的 `sku_ref:行号:商品ID`；逐次复核行号和商品ID，明确定位后不再按重复KW猜行，也不删除、解绑或修改其他同号档案。只读一次主表及补货记录，写入范围仍仅为目标SKU与新增补货行。
- 店主明确确认“快照已初始化的数量就是本次尚未登记的补货”时，可先用 `SetCostBookQuantity` 将对应补货前数量纠正为0，再在同一原子事务登记补货。不得把已初始化3盒再加成6盒；无此确认不得擅自纠正数量。普通KW不唯一、定位符失效或附带冲突CSX仍停止写入。
- `work/test_replenishment_sku_reference.ps1` 使用内存表及真实执行函数验证重复货号、指定新规格、旧行不变、数量纠正、成本计算及失效引用；不访问飞书、不修改经营数据。
- `work/record_confirmed_replenishments_20261104.ps1` 是本次6笔采购231元的专项恢复入口，默认只预演；`-Apply` 才在全局事务中将两款新盒装补货前数量纠正为0并登记6笔。依赖既有执行器、事务及飞书用户授权；校验旧罐装不变、最终各3盒、采购/付款总额231元和新增行格式，不改历史订单、简账或平台库存。成功提交后才标记原失败消息已恢复，防止后台重复处理。日期、SKU与事件键已固定，不可盲目重跑或用于其他批次。
- 已于2026-11-04恢复并提交本次经营事务：补货记录第55～60行，采购和付款均为231元；新盒装KW4171/4172各3盒、当前成本各约7.1167元，KW1033/1018各39.705元，KW1013/1034各27.37元。旧罐装第591/592行未变；原失败消息仅在提交成功后标为完成。KW重复状态仍保留，未擅自改号或清除冲突标记；8项内存回归、消息桥与运行可靠性测试通过。

### 2026-11-03 配送费配置编码修复与定向补同步

- `agent/sync_delivery_fees.ps1` 统一以UTF-8读取本地工作簿绑定、干预种子及配送待查队列，避免Windows PowerShell 5.1把无BOM中文JSON按系统代码页解析。读取失败仅报告文件用途，不回显配置原文或链接。
- `agent/run_sync_and_notify.ps1` 对配送费步骤区分本地数据、浏览器连接、登录和其他查询失败；不能把程序异常一律说成平台登录过期。每小时继续复查当日自然单，人工费用保护不变；2026-11-14起无正数实付采用默认自配送0元，技术失败保留原值并后台重试，不逐单催补。
- `work/delivery_fee_extract.mjs` 已以2026-11-03目标订单的详情及麦芽田页面 `data-detail-goods-template` 核实：“配送费用”直接取 `delivery.send_fee / 100`，非零 `discount_fee` 不应再次扣减或单凭其存在阻断入账。保险、报损、小费、多次派送、金额不一致仍待核对；回归包含387分配送费与38分优惠仍记3.87元，禁止错记3.49元。
- `work/test_delivery_fee_sync.ps1` 增加无BOM中文JSON、中文路径、损坏JSON安全报错及主流程提示分类回归；不得用虚构订单写飞书。
- `work/repair_delivery_fees_20261103.ps1` 为仅限本次日期的专项补同步入口，默认只读，`-Apply` 才加入全局事务写自然单配送费并刷新2026-11；写后比对全部既有订单商品成本未变、收入表费用/成本/利润一致。禁止盲目重跑，不用于其他日期；不运行全量重建、不改美团或配送平台数据。
- 首次专项核对因“汇总显示到分、收入保留小数”比较口径不同而触发安全回滚，已改为收入表同列前后原值比较，禁止降低金额精度来通过校验。12:00例行任务已于12:06自动完成真实配送费写入、仅刷新2026-11，两个平台查询和公式校验成功、成本重建未运行；不要再盲目重跑专项写入。离线回归47项Node费用用例、25项Windows PowerShell费用用例及运行可靠性检查通过。

### 2026-11-03 待办事项清单

- `work/ensure_todo_sheet.ps1` 在现有经营驾驶舱工作簿新增“待办事项”，四列为“日期 / 待办事项 / 状态 / 备注”。默认预览，`-Apply` 才创建和初始化空表；已有人工内容不覆盖、不删除。日期采用真实日期格式，状态为“未完成 / 已完成”。
- `agent/todo_store.ps1` 为待办专用读写及纯计划函数：新增只写一行，完成只改状态格；聊天消息ID幂等、写前快照、回读、公式校验均复用全局轻量事务，不调用商品成本或任何经营简账刷新。完成前必须唯一定位，查询返回绑定行号及内容哈希的 `todo_ref`，过期/同名/缺对象先澄清，禁止批量猜测完成。
- `agent/codex_response_schema.json`、`agent/codex_chat_bridge.py` 增加 `todos` 只读查询及 `AddTodo / CompleteTodo` 白名单。`agent/lark_event_bridge.ps1` 仅对纯待办动作直接执行并回复；与记账混合的消息要求拆分，本轮不扩大财务动作权限。聊天日期以原消息在Asia/Shanghai的日期为基准，未指定默认当天；表格手填日期留空持续提醒，状态留空按未完成。
- `agent/run_sync_and_notify.ps1` 的23:00补录文字提醒读取当前待办表，展示当日、历史遗留及无日期的未完成事项，未来事项及已完成事项不列出；读取失败明确提示，不能当作零待办，也不反向回滚已提交账目。现有任务时间不变，不增加新定时任务。
- `work/test_todo_store.ps1` 离线验证日期、状态、重复/过期定位、幂等、轻量写入及提醒；`work/test_lark_event_bridge.ps1` 验证纯待办直写、混合请求隔离及锁忙重试，使用独立测试事务锁，避免与真实整点同步相互阻塞；`work/test_codex_chat_bridge.py` 验证动作契约和手填状态不使用旧查询缓存。飞书上不创建虚构待办用于测试。上线需受控重载空闲消息监听器，恢复机制保留未处理消息；不修改密钥、登录态或Windows任务配置。

### 2026-11-03 可手动维护的搜索关键词库

- `work/ensure_keyword_library.ps1` 在现有经营驾驶舱工作簿创建 `关键词库`，四列为“启用 / 搜索关键词 / 商品品类 / 关联货号（选填）”；默认预览，`-Apply` 才建表和初始化。只给空表填种子，已有内容只校验、不覆盖。初始化从店主已提供的品类/品牌词出发，品牌词核对最新在售有库存商品后才启用；关联货号默认空，不猜商品。结构创建失败不删除工作表，可幂等重跑。
- `agent/keyword_library.ps1` 为纯读取解析、关键词匹配与轮换函数；`agent/send_daily_traffic_suggestion.ps1` 每次未发送的10点提醒从飞书读取已启用关键词，不回退写死词。按最近推荐历史轮换关键词，再选关联在售有库存商品；近期销量仍只作参考。关联货号填写后优先按货号限定；缺词、格式错误或无法关联商品时发明确运营检查提醒，不用无关商品冒充匹配。
- 日常只读 `关键词库`、库存快照、近期自然订单；只发正常商品展示/库存/价格检查建议，不安排补单人员或虚假交易，不修改订单、库存、SKU成本或账表。关键词只在成功发送后进入原有90天去重历史；预演不发消息、不占用下一次提醒。
- `work/test_keyword_library.ps1` 离线覆盖启停、手动新增、同词去重、品牌/品类与货号匹配、零销量商品及轮换；`work/test_runtime_reliability.ps1` 覆盖10点入口和词库依赖。现有 Windows 任务无需重装。
- 2026-11-03 已在原工作簿创建 `关键词库`（sheet `uIOSdE`）：13个初始词，启用12个；城市理享猫砂暂未核实到在售有库存商品而停用。已回读首/中/末行、样式、列宽、启停下拉和冻结表头，公式检查成功；10点入口 `-DryRun` 从飞书选词、匹配商品成功且未发消息、未写推荐历史；27项离线词库测试及160项可靠性契约通过。

### 2026-11-03 配送费逐小时复查

- `agent/sync_delivery_fees.ps1` 接入现有整点/日结事务：每次检查目标日全部有效美团自然单，不以费用已为0或曾查询过为跳过条件；跨天仍待发配送/待完成/冲突订单进入 `agent/state/delivery_fee_pending.json` 继续追踪，明确自配送或转为干预单后退出。
- `work/delivery_fee_extract.mjs` 通过现有 web-access CDP 在自建后台标签页只读查询麦芽田、青云聚信，按日期批量分页，并按完整美团订单号与店铺匹配；不输出顾客资料、Cookie、token，不发单、取消、付款、加价或修改配送。
- `agent/delivery_fee_policy.mjs` 负责候选选择与金额裁决：麦芽田优先、青云兜底；正数只接收完成配送的明确实付；两边正数冲突、重复记录、多次完成派送仍待核对。2026-11-14起无正数实付默认自配送0元，不生成待核对提示；默认值可被后续实付补齐，人工值及实际履约覆盖优先。页面/授权失败保留原费用、后台重试，不阻断订单统计或逐单催补。
- 写入只涉及指定订单汇总配送费及来源备注，由现有事务回滚保护、公式校验及回读验证，再刷新受影响月份；不重算商品成本、不改库存、不处理干预单费用或自动登记售后追加配送费。只读预演不会写账或持久化待查队列。
- `work/test_delivery_fee_sync.mjs` 和 `work/test_delivery_fee_sync.ps1` 为离线测试入口；不得用虚构订单向飞书写入。
- 已通过两个平台真实已登录页面的只读预演（6.78元、4.51元，与现有人工金额一致，零账表写入），以及 Windows PowerShell 5.1 / Node 离线回归。下次现有整点任务自动加载，无须修改 Windows 计划任务；尚未用真实费用变更执行写账验收。`sync_delivery_fees.ps1` 单独运行默认只读，`-Apply` 必须加入主同步已有事务，不能单独写完费用后遗漏月份刷新。

### 2026-11-03 补单日期误报修复

- `work/sync_meituan_orders.ps1` 的补单日期补救只比较本地自然日，保留已有时间，不再先用本次抓取的时分覆盖日期再当成异常修正；真正缺日期或日期跨天错误仍按订单汇总补救。
- `work/test_fast_sync_policy.ps1` 离线重放实际补单更新/补救代码，覆盖文本日期、带时分、Excel小数日期、缺失日期及真实跨日错误；同一天无日期修复、无费用/库存变化、无假变更月份。日期真修复重跑不重复提醒。
- 本轮只改同步判断及测试，不回写历史日期、不改手工配送费（包括已确认的4.51元）、不运行账表重建；下次计划任务自动加载新脚本。

### 2026-11-02 经营费用统一来源

- 经营毛利 = 自然及线下订单扣佣后收入 - 货物/赠品成本 - 首次配送费；经营利润只减月份支出表经营费用一次，不另减干预订单总成本。
- `agent/expense_accounting.ps1` 为费用分类、待核对与月份汇总的共用入口；普通费用录入及简账同步只刷新受影响月份。月度结算 G 为经营费用合计，N 为推广费，O:R 分别为补单费用、售后追加配送费、其他经营费用、费用核对状态，均由支出明细生成。
- `work/update_dashboard_calculation_details.ps1` 部署口径并回填已有月份费用汇总，使用同一事务和回读验证；只改汇总与驾驶舱，不改历史订单、成本、退款或补货记录。
- 首次配送费仍写订单；售后追加配送费使用 OperatingExpense，保留原订单号，不覆盖首次配送费。自然/线下赠品并入订单；干预单实际赠品保留营销赠品支出。采购付款和老板取款不进入经营费用，未知费用显示待核对，重复的补单费用须告警。
- `work/test_expense_accounting.ps1` 离线测试分类、未知值、重复项和防重复扣费；禁止连接飞书。
- `agent/query_business_data.ps1`、`agent/run_sync_and_notify.ps1` 的经营利润查询/日结同用费用分类，`work/audit_finance_integrity.ps1` 只读比较支出明细与 G、N:Q 派生汇总，差异交由现有相关月份修复路径处理；不得因证据不完整自动扩大重建。`agent/codex_chat_bridge.py` 运行版本升为 `2026-11-02.1`，下次调用会自动加载售后费用新规则。

| 功能 | 主入口 | 读取/写入范围 | 使用说明 |
|---|---|---|---|
| 飞书对话记账 | `agent/lark_event_bridge.ps1`、`agent/codex_chat_bridge.py`、`agent/record_finance_event.ps1` | 读飞书消息；确认后写指定经营表 | 所有修改先预览，用户回复“确认”后原子执行；同一消息内多笔普通补货使用批量原子路径；店主明确纠正补货前成本账数量时，先执行 `SetCostBookQuantity` 再执行对应补货，整组原子确认，纠正值只作为移动平均成本旧数量，不修改美团库存、历史订单或简账；明确指定线下历史单修正 SKU 成本时，按只读查询返回的 `OFF-` 订单编号唯一定位，并原子重算该线下单成本/利润及所属月份；若用户给出的成本与 SKU 主表当前成本一致，则主表完全不动，只修目标线下单，不要求伪造平台订单号；同一待确认项先改 SKU 成本再登记线下单时，预演按前序新成本计算后续线下单；补充说明若没有形成可执行动作则保留原待确认计划，旧版遗留的零操作空计划会自动清除并按当前消息重建；Codex 在普通回答或待确认预览阶段返回 429 时，原消息都保持未完成并按 1—15 分钟递增冷却，由看门狗重放自动恢复，飞书只发送幂等的延后提示；Lark CLI 1.0.98 下公式区域拆开逐一校验 |
| 美团订单同步 | `work/sync_meituan_orders.ps1`、`work/meituan_order_extract.mjs`、`agent/order_item_identity_mappings.json` | 美团只读；写订单汇总/商品/干预数据 | 绑定唯一 Chrome 店铺；每次抓取及失败重试先回到第 1 页再完整分页；跨月日期范围先按自然月拆分读取，全部片段成功后才统一写账，避免月初最近 7 天退款回看被单月提取器拒绝；退款状态区分处理中/已完成/已关闭/无法识别，处理中或证据不足时不改账、保留观察结果并飞书提醒，后续同步继续追踪；店主确认“同商品其他规格未设置货号”后，可按商品名＋规格严格映射当前 KW/商品 ID，仅在平台货号为空时启用；公式校验使用 Lark CLI 1.0.98 支持的连续区域；每次按完整订单号用已存订单汇总/商品自愈历史干预单自动字段；不得修改美团订单或库存 |
| 美团库存同步 | `work/sync_meituan_inventory.ps1`、`work/meituan_inventory_export.mjs` | 美团只读导出；写库存相关飞书表 | 导出器默认字段保持稳定，附加字段通过环境变量请求 |
| 成本与利润 | `agent/rebuild_cost_snapshots.ps1` | 写订单成本快照和公式结果 | 历史快照默认冻结；只有明确指定订单才改历史成本；Lark CLI 1.0.98 下将多个公式区域拆开逐一校验 |
| 每日经营简账 | `agent/sync_daily_ledger.ps1` | 写月份收入/支出及驾驶舱来源数据；必要时把旧月表孤立的人工配送费原子归一到订单汇总 | 新单、退款、补单和赠品变化只刷新受影响月份；配送费来源分叉可安全自愈；补单平台扣款未知时留空并标记待识别；Lark CLI 1.0.98 下非连续公式区域逐一校验，禁止写成0或因校验参数格式回滚有效数据 |
| 推广费 | `agent/sync_promotion_expense.ps1`、`work/meituan_promotion_extract.mjs` | 美团只读；正数写经营支出，确认零元只保存日期状态 | 日结前读取当天累计消费；近 7 日补查。正常无消费显示 ¥0；证据不足时待补并重试，不阻断订单同步，不得猜金额 |
| 退款补偿 | `agent/refund_adjustments.ps1`、`agent/run_sync_and_notify.ps1` | 写已完成退款调整及对应成本；读取并提醒未完成/无法识别状态 | 按退款记录 ID 幂等；只有平台明确完成且金额大于 0 才调整收入；退款后商家预计收入归零时标记全额退款，否则标记部分退款；处理中或无法识别时不改收入、成本、库存并发送去重提醒；退回库存只冲回实际退回商品成本 |
| 实际履约修正 | `agent/record_finance_event.ps1`、`agent/order_actual_overrides.ps1` | 写指定订单的本地实际商品、最终收入和配送方式覆盖，再只刷新该单及所属月份 | 不修改美团库存；原商品数量不变且仅新增一个私下加购商品时，可按“最终收入－原商家收入”确定新增商品成交额；用户未提配送时确认执行沿用订单当前配送费；多个新增/替换商品仍须明确金额分摊 |
| SKU 主表维护 | `agent/sync_new_skus.ps1`、`agent/sync_sku_master_by_identity.ps1`、`agent/sku_master_schema.ps1` | 写 SKU 成本主表 | 写入前检查重复 KW 和商品身份冲突；普通补货遇到旧同号档案时，仅在“有商品ID且平台状态为售卖中”的候选恰好一个时定位该行，其他情况继续停止，且不会自动删除旧档案 |
| 赠品与干预单 | `agent/reconcile_pending_gifts.ps1`、`agent/intervention_record.ps1`、`agent/record_finance_event.ps1` | 写赠品、干预订单及其关联订单成本/月份 | 赠品成本计入订单成本，缺成本保持待确认；新增、撤销干预单及指定订单的履约/退款状态修改只调用订单级增量成本刷新，只写该订单、实际涉及的 SKU 行及所属月份，禁止为单笔确认重写 `SKU成本主表` 整列或刷新无关月份 |
| 经营数据查询 | `agent/query_business_data.ps1` | 只读飞书 | 供 Codex 回答经营、库存和待确认问题，禁止写入；SKU 查询返回绑定“主表行号＋美团商品ID”的内部 `action_code`，货号重复时必须用它安全定位，禁止裸商品ID或重复KW猜行 |
| 定时任务 | `agent/configure_petstar_scheduled_tasks.ps1` | 修改 Windows 计划任务（仅 `-Apply`） | 默认只预览；新电脑必须显式安装 |
| 驾驶舱月份选择 | `agent/update_dashboard_month_selector.ps1` | 写驾驶舱 `H1:I1` 月份选择、相关月度公式；`J` 列保存并隐藏系统当前月毛利 | 用户可切换历史月份；库存/同步状态仍显示当前值；定时通知始终读取隐藏的当前月毛利，不受用户选择影响；月份选项只在跨月时维护 |
| 每日引流款运营建议 | `agent/send_daily_traffic_suggestion.ps1`、`agent/keyword_library.ps1`、`agent/traffic_suggestion_rules.json` | 只读飞书关键词库、最新库存快照和最近 30 天自然订单；仅写本地去重历史并向当前授权用户发飞书私聊 | 每天 10:00 按飞书启用词和近期推荐历史轮换，再匹配在售有库存商品；明确关联货号时不改荐其他货号；近期销量只作参考。缺词/缺匹配发维护提醒，表格读取失败不偷偷回退固定词；只建议正常商品展示、库存和推广检查，不创建订单、不评价、不改库存 |
| 运行守护 | `agent/ensure_lark_event_bridge.ps1`、`agent/run_hidden_watchdog.vbs` | 管理本地进程；只读检查当前 Chrome/CDP 实例 | 每 5 分钟保持消息桥常驻、修复失联 CDP 代理；新 Chrome 实例只主动触发一次 Allow，授权恢复后自动补跑一次整点同步（夜间失败则补跑夜间恢复）；全程隐藏黑色窗口，不修改美团数据 |
| 美团在售 KW 折扣价导出 | `work/meituan_inventory_export.mjs`、`work/inspect_meituan_product_export_fields.mjs` | 美团商品页只读；本地生成 Excel | 导出时设置 `MEITUAN_EXPORT_EXTRA_FIELDS=price,discount_price_view`；折扣价为空才回退原价；多规格分行；非 KW 进入核对清单 |

### 商品折扣价导出规则

- `price` 是原价，`discount_price_view` 是当前折扣价。
- 只保留美团导出中“售中”的规格和 `KW` 开头货号。
- 一个货号多个规格或多个价格时必须分别列出，不能擅自合并价格。
- 折扣价缺失时使用原价，并在核对明细标明价格来源。
- `work/inspect_meituan_product_export_fields.mjs` 只读取导出弹窗字段并关闭弹窗，不创建导出、不改商品。
- 2026-10-21 首次交付文件位于本机 `outputs/meituan_price_export_20261021/`；`outputs/` 不进 Git。

## `agent/` 运行脚本登记

| 文件 | 用途 |
|---|---|
| `agent/AGENTS.md` | `agent/` 子目录的补充维护约束 |
| `agent/check_environment.ps1` | 新电脑或故障时只读检查依赖、路径和配置 |
| `agent/check_meituan_browser.mjs` | 有界检查当前 Chrome 实例与 CDP 代理；以 `DevToolsActivePort` 实例指纹和代理真实连接端口为准，不采信会跨重启残留的全局 Allow 标记；每个新实例未授权时主动连接并只触发一次 Allow；状态仅记录在 `agent/state/cdp_authorization_prompt.json`，不保存 Cookie/令牌；`--watchdog` 供五分钟看门狗短探测，`--mark-catch-up-started`/`--mark-sync-success` 只维护补跑幂等状态 |
| `agent/codex_chat_bridge.py` | 调用 Codex 理解飞书消息、查询数据并输出结构化动作；补货未明确赊账/未付款时默认当天全额付款；同条消息明确补货前成本账数量时输出 `SetCostBookQuantity` 并置于对应补货之前；遇到 429 时持久化全局冷却状态并返回可重试结果，成功调用后自动清除冷却；故障恢复可按原飞书消息ID精准失效旧解释缓存，不清空其他消息 |
| `agent/codex_response_schema.json` | Codex 动作协议的 JSON Schema |
| `agent/configure_hidden_gateway_startup.ps1` | 预览/配置 Hermes Gateway 隐藏启动 |
| `agent/configure_petstar_scheduled_tasks.ps1` | 预览/安装宠速星 Windows 计划任务 |
| `agent/send_daily_traffic_suggestion.ps1` | 每天 10:00 读取库存和近期自然销量，按关键词品类轮换生成一条简洁的引流款运营建议并私聊店主；同一天幂等，不连接美团、不修改经营表 |
| `agent/traffic_suggestion_rules.json` | 引流款关键词、标题匹配/排除词和合规运营动作配置；不包含订单创建、评价或销量干预动作 |
| `agent/update_dashboard_month_selector.ps1` | 幂等维护驾驶舱历史月份下拉和公式；默认保留用户当前选择，跨月只扩充选项；隐藏辅助列保存系统当前月毛利供定时通知使用 |
| `agent/ensure_lark_event_bridge.ps1` | 五分钟看门狗、消息重放、修复孤儿事件消费者，并提前检查 Chrome/CDP；代理死亡时后台重启，当前实例完成 Allow 后自动启动一次隐藏补跑；已有同步运行时不重复启动 |
| `agent/finance_transaction.ps1` | 财务写入互斥、before-image、提交与回滚 |
| `agent/hermes_chat_bridge.py` | 旧 Hermes 对话入口兼容层；新链路优先使用 Codex bridge |
| `agent/intervention_record.ps1` | 读取、匹配和维护干预订单记录 |
| `agent/lark_cli_noexit.ps1` | Lark CLI 包装，保留原退出码且不结束宿主进程 |
| `agent/lark_event_bridge.ps1` | 飞书事件长连接、去重、待确认队列和回执发送；普通成本账数量纠正与同条消息内补货合并预演、一次确认和原子执行；待确认补充未生成动作时不得覆盖原计划，历史零操作空计划会在下条消息进入时自动丢弃；Codex 普通调用或嵌套预览限流时均保留原消息供后台重放，并发送不泄露内部错误的幂等延后提示；所有回执返回值必须被抑制，禁止污染消息处理布尔状态 |
| `agent/order_actual_overrides.ps1` | 保存订单实际商品、配送方式等人工覆盖 |
| `agent/order_item_identity_mappings.json` | 保存店主已确认的“平台无货号规格→当前KW/美团商品ID”严格映射；只有商品名和规格同时匹配且平台货号为空时生效，不保存价格、成本、登录态或密钥 |
| `agent/petstar_cli.py` | 统一命令行入口和参数分发 |
| `agent/query_business_data.ps1` | 只读查询飞书经营数据 |
| `agent/README.md` | Agent 部署、运行、排障说明 |
| `agent/rebuild_cost_snapshots.ps1` | 按订单商品和成本规则重建/增量更新成本快照；逗号分隔的公式范围按连续区域逐一校验，避免 Lark CLI 1.0.98 拒绝非连续范围 |
| `agent/reconcile_pending_gifts.ps1` | 将已确认赠品成本补入相关订单 |
| `agent/record_finance_event.ps1` | 所有经营事件的确定性执行器；补货默认当天全额付款（明确赊账/未付款除外），且只更新补货记录与 SKU 当前成本；`SetCostBookQuantity` 仅纠正补货前成本账数量并保留原成本，和后续补货共用同一次主表读取及原子事务；内部 `sku_ref` 同时校验主表行号和商品ID，任一变化就停止，避免重复货号写错商品；指定 `OFF-` 线下订单的成本修正会回读该单售出商品并重算整单成本/利润，其他商品成本不明确时停止；新增/撤销干预单、指定订单实际履约和退款处置使用 `-Incremental -EligibleOrderNumbers <订单号>`，从订单汇总读取真实日期并只更新相关订单、SKU 与月份；若确认成本已等于主表基准成本和移动平均成本，则不改主表状态、备注或日期，只修目标线下单及其月份；公式校验将逗号分隔区域拆成连续范围，兼容 Lark CLI 1.0.98 |
| `agent/refund_adjustments.ps1` | 退款、退货和成本冲回的持久化规则 |
| `agent/run_hidden_gateway.vbs` | 无窗口启动 Gateway |
| `agent/run_hidden_scheduled_job.vbs` | 无窗口运行计划任务并返回真实退出码 |
| `agent/run_hidden_watchdog.vbs` | 无窗口运行消息桥看门狗 |
| `agent/run_scheduled_job.ps1` | 计划任务统一入口；除同步/日结外，分发每天 10:00 引流款运营建议，并在日结后按月维护驾驶舱月份选项；启动子任务前清除 Hermes/OpenClaw/Lark Channel 工作区路由标记，并固定使用当前 Windows 用户的 `~/.lark-cli` 授权目录，避免后台误读隔离工作区凭据；不复制或保存 OAuth token |
| `agent/authorize_lark_desktop.ps1` | 从普通 Windows 桌面/计划任务上下文发起一次飞书设备授权，并在同一上下文完成轮询和验证；仅在系统误把授权写入隔离注册表时人工运行，临时请求文件只含短期授权链接和 device code，不记录 token，禁止作为常驻任务 |
| `agent/run_sync_and_notify.ps1` | 分阶段同步、事务、审计和飞书通知主编排；每小时轻量同步，00:00 复核补单/近期退款并仅刷新受影响月份；平台退款处理中或识别不清时发送按状态去重的飞书提醒并继续追踪，不触发无关重算；Chrome 新实例未 Allow 时明确提示“实例授权”而非笼统代理故障，成功同步后清除待补跑标记；飞书凭证只读探针成功后再读取 SKU 表头，表头读取受统一重试、运行记录和失败通知保护，电脑离线后重新开机可在后续计划任务自动恢复；适配 Lark CLI 1.0.98，将逗号分隔的公式范围逐个按连续区域校验；成本快照子脚本失败时保留具体错误详情；安全诊断只记录 Windows Lark 凭据注册表是否存在及条目数，不读取或输出 token 内容 |
| `agent/run_weekly_maintenance.ps1` | 每周全历史只读审计；仅审计失败时触发原子化全量重建；不可作为普通同步入口 |
| `agent/runtime_paths.ps1` | 解析 Python、PowerShell、Lark CLI 和 web-access 等本机路径；服务账户取不到 Windows Shell 用户目录时回退到继承的 `USERPROFILE`，仍缺失则在外部读取/写入前停止 |
| `agent/sku_master_schema.ps1` | SKU 主表字段、规范化和安全访问函数 |
| `agent/start_hidden_gateway.ps1` | 隐藏启动 Gateway 的 PowerShell 包装 |
| `agent/sync_daily_ledger.ps1` | 同步月收入、月支出、格式和驾驶舱来源数据；在同一事务内自愈“旧月表有人工配送费但订单汇总为 0”的遗留分叉；公式校验逐个连续区域执行 |
| `agent/sync_new_skus.ps1` | 从平台发现并安全新增 SKU |
| `agent/sync_promotion_expense.ps1` | 读取并登记每日美团推广消费 |
| `agent/sync_sku_master_by_identity.ps1` | 按稳定商品身份合并/校正 SKU 主表 |

## `work/` 工具登记

### 当前维护与只读提取

| 文件 | 用途 |
|---|---|
| `work/audit_finance_integrity.ps1` | 审计订单、成本、月份简账、补单自动字段及经营数据一致性；支持指定月份的日结轻审计和无筛选的每周全历史审计 |
| `work/audit_sku_master.ps1` | 全面审计 SKU 主表字段和成本状态 |
| `work/audit_sku_master_duplicates.ps1` | 检查重复 KW、重复商品和冲突档案 |
| `work/inspect_meituan_product_export_fields.mjs` | 只读查看美团商品导出可选字段 |
| `work/meituan_browser_context.mjs` | 锁定并复用已验证的宠速星 Chrome 店铺上下文；当前绑定实例已在线但没有美团标签页时，直接在该实例中新建店铺页并再次验证店铺身份，不再依赖 `data:` 探针误判资料不可用 |
| `work/meituan_inventory_export.mjs` | 创建并下载美团商品/库存只读导出；支持附加字段 |
| `work/meituan_order_extract.mjs` | 从美团商家页只读提取订单、商品和退款信息；同时兼容普通退款 `refundInfoList` 与美团取退 `refundGoodsInfoList`；整单退货缺少独立金额时以订单顾客实付作为退款额并保留全量退货商品；退款记录保留处理中/已完成/已关闭/无法识别状态，不再过滤掉未完成售后；共享标签页无论停在哪一页，抓取前都会重置到第 1 页 |
| `work/test_meituan_refund_extraction.mjs` | 本地只读验证美团退款状态分类，覆盖申请中、成功、关闭、否定完成和未知文案 |
| `work/test_meituan_browser_recovery.mjs` | 使用临时目录和本地模拟端口验证 Chrome 新实例授权恢复：即使全局 Allow 标记残留，未真实连接的实例仍须判定待授权；真实连接后保留一次待补跑并可幂等领取。测试不访问美团、不写经营数据，临时文件结束即清理 |
| `work/meituan_promotion_extract.mjs` | 从美团推广页只读提取消费 |
| `work/reconcile_manual_delivery_fees.ps1` | 原子迁移/核对人工配送费权威来源 |
| `work/repair_dashboard_offline_formulas.ps1` | 修复驾驶舱线下订单口径并与简账核对 |
| `work/sync_meituan_inventory.ps1` | 把美团商品导出同步到飞书库存相关表 |
| `work/sync_meituan_orders.ps1` | 把美团只读提取结果同步到订单表；跨月区间按自然月拆读后合并，所有片段成功才进入写入；公式校验范围保持连续以兼容 Lark CLI 1.0.98 |

### 建表、初始化和通用维护

| 文件 | 用途 |
|---|---|
| `work/create_finance_workbook.ps1`、`work/create_simple_finance.ps1` | 创建早期/简版财务工作簿；简版驾驶舱经营毛利按“线上与线下收入-商品成本-配送费-平台推广费用”，经营利润再扣除不含推广费的其他经营费用；“计算明细”紧邻“数值”右侧，仅展示经营毛利、经营利润、现金净流入和期末现金的组成，库存货值按（美团库存+待恢复数量）×SKU 当前移动平均成本 |
| `work/update_dashboard_calculation_details.ps1` | 幂等更新现有驾驶舱的经营毛利/经营利润口径，把“计算明细”移动到“数值”右侧，并从当月支出回填月度结算“平台推广费用”；事务化、带公式校验和回读，可在口径被误改时重跑，不修改订单、库存或历史成本 |
| `work/ensure_replenishment_product_name.ps1` | 幂等确保 `补货记录` U 列为“商品名”；读取补货货号/商品 ID 与 `SKU成本主表` 的当前货号、商品 ID、自定义标题和平台标题，写入映射公式并校验回读；工作表仅有 A:T 时在 T 右侧追加 U 列，不移动既有列；事务化，可在列公式被破坏时重跑，不修改补货金额、成本、库存、订单或利润 |
| `work/create_daily_ledger.ps1` | 创建每日经营简账及月份表 |
| `work/fill_finance_formulas.ps1`、`work/write_finance_formulas.ps1` | 填充或重写财务公式 |
| `work/add_gift_feature.ps1` | 建立赠品字段和相关公式 |
| `work/add_sku_expiry_column.ps1` | 增加 SKU 到期日字段 |
| `work/import_local_cost_master.ps1` | 导入本地历史成本资料 |
| `work/initialize_dynamic_costs.ps1` | 初始化移动平均成本和批次相关数据 |
| `work/migrate_product_identity_and_batches.ps1` | 迁移稳定商品身份和成本批次结构 |
| `work/rebuild_meituan_history.ps1` | 明确需要时重建美团历史订单数据，属于重操作 |
| `work/update_intervention_details.ps1` | 更新干预订单明细 |
| `work/finance_guide.xml` | 财务工作簿说明/模板资源 |
| `work/*_meta.example.json` | 新电脑工作簿绑定模板，不含真实 token |

### 专项修复和历史一次性脚本

- `work/repair_order_costs_20261102.ps1`：仅修正订单 `3602371202674777015` 的30g羊奶粉（7元/罐）及订单 `2102365133521804156` 的16g×12猫条（17.64元/盒）成本快照；按完整订单号、商品名和规格唯一定位，默认只预览，`-Apply` 在全局事务内写入指定商品 L:N 并只刷新2026-10/11简账。读取订单、赠品、对应收入与公式；不填货号、不改SKU主表、库存、补货、退款或其他历史订单成本；有退款、未核成本或身份冲突时停止。专项修复，不可盲目重跑。

以下脚本保留用于审计追溯，**不得因文件存在就自动重跑**。执行前必须核对日期、订单、SKU、当前飞书状态，并先预览或备份：

- `apply_*`、`correct_*`、`fix_*`、`merge_*`、`normalize_*`、`repair_*`、`restore_*`：针对某次已知数据问题的专项改动。
- `audit_aug_sep_order_costs.ps1`、`build_cost_audit.py`、`analyze_local_costs.py`：历史成本分析和审计。
- `complete_recovered_confirmation.ps1`：完成特定恢复后的待确认状态。
- `inspect_intervention_sheet.ps1`、`diagnose_meituan_inventory.mjs`：只读诊断工具。
- `apply_missing_replenishments_20261003.ps1`、`apply_confirmed_costs_20260922.ps1`、所有文件名含日期或具体 KW 的脚本：一次性业务修复证据。
- `archive_and_cleanup_codex_backups.ps1`、`finalize_codex_backup_cleanup.ps1`、`migrate_codex_data_offline.ps1`、`run_codex_migration_offline.*`、`verify_codex_migration_offline.*`：Codex 数据迁移/归档工具；涉及文件移动和清理，必须另行明确确认。

逐文件用途如下：

| 文件 | 用途与限制 |
|---|---|
| `work/audit_aug_sep_order_costs.ps1` | 复核 2026 年 8—9 月历史订单成本，只读审计 |
| `work/analyze_local_costs.py`、`work/build_cost_audit.py` | 整理本地成本资料并生成审计中间结果，不是生产同步入口 |
| `work/apply_confirmed_costs_20260922.ps1` | 写入 2026-09-22 已人工确认的一批历史成本 |
| `work/apply_missing_replenishments_20261003.ps1` | 补录截至 2026-10-03 的指定漏记补货 |
| `work/complete_recovered_confirmation.ps1` | 在事务恢复后完成指定待确认项，必须核对 change ID |
| `work/configure_hidden_watchdog_task.ps1` | 旧版隐藏看门狗计划任务配置；新电脑优先使用 `agent/configure_petstar_scheduled_tasks.ps1` |
| `work/correct_kw4025_kw3058_costs_20261009.ps1` | 修正 KW4025、KW3058 的指定成本及目标订单 |
| `work/diagnose_meituan_inventory.mjs` | 只读诊断美团库存页结构并生成本地截图/状态 |
| `work/fix_kw1106_and_dental_costs_20260922.ps1` | 修正 KW1106 和牙膏牙刷历史成本分配 |
| `work/fix_kw2099_duplicates_and_gift_20261005.ps1` | 合并 KW2099 重复档案并修复指定赠品成本 |
| `work/fix_replenishment_date_formats.ps1` | 修复补货表日期显示格式 |
| `work/inspect_intervention_sheet.ps1` | 只读查看干预订单表结构和内容 |
| `work/merge_kw1119_cost_profile.ps1` | 合并 KW1119 的重复/分裂成本档案 |
| `work/merge_pending_sku_kw2131.ps1` | 将待确认 SKU 合并到 KW2131 |
| `work/normalize_gift_costs_20260922.ps1` | 统一指定历史赠品成本口径 |
| `work/repair_actual_receipt_20261008.ps1` | 修复 2026-10-08 指定实际收入记录 |
| `work/repair_duplicate_replenishment_kw2131.ps1` | 撤销/合并 KW2131 重复补货记录 |
| `work/repair_duplicate_sku_kw1113.ps1` | 合并 KW1113 重复 SKU 档案 |
| `work/repair_intervention_mapping.ps1` | 修复订单与干预记录的映射关系 |
| `work/repair_operating_expense_20260922.ps1` | 修复 2026-09-22 指定经营费用记录 |
| `work/repair_replenishment_kw1119_a884ceed.ps1` | 修复 change ID 为 A884CEED 的 KW1119 补货事务 |
| `work/repair_replenishment_production_dates.ps1` | 修复补货批次生产日期 |
| `work/repair_dashboard_and_replenishment_payments_20261025.ps1` | 一次性修复 2026-10-25 驾驶舱指标、库存成本货值公式及 2026 年 10 月缺失的补货付款；事务化回滚，不可盲目重跑 |
| `work/repair_sku_schema_shift_20260915.ps1` | 修复 2026-09-15 SKU 主表列错位事故 |
| `work/restore_lost_delivery_fees_20260914.ps1` | 恢复 2026-09-14 事故中丢失的配送费 |
| `work/archive_and_cleanup_codex_backups.ps1` | 归档并清理迁移后的 Codex 旧备份；具有清理动作，必须确认 |
| `work/finalize_codex_backup_cleanup.ps1` | 完成 Codex 旧备份清理；具有清理动作，必须确认 |
| `work/migrate_codex_data_offline.ps1` | Codex 数据离线迁移的主逻辑 |
| `work/run_codex_migration_offline.ps1`、`work/run_codex_migration_offline.cmd` | 关闭 Codex 后启动离线迁移 |
| `work/verify_codex_migration_offline.ps1`、`work/verify_codex_migration_offline.cmd` | 关闭 Codex 时校验迁移结果，不负责日常经营数据 |
| `work/simple_finance_meta.example.json` | 简版财务工作簿本机绑定模板 |
| `work/daily_ledger_meta.example.json` | 每日经营简账本机绑定模板 |

### 测试脚本

- `work/test_runtime_reliability.ps1`：核心静态契约、语法、路径和安全边界总测试；默认外部写入为 0。
- `work/test_codex_chat_bridge.py`、`work/test_hermes_chat_bridge.py`：消息理解桥测试。
- 其余 `work/test_*.ps1`：事务、工作簿、赠品、保质期、快速同步、SKU schema 等专项回归测试。
- `work/fake_lark_cli_for_transaction_test.ps1`：事务测试使用的假 Lark CLI，不能用于生产。

专项测试逐文件用途：

| 文件 | 验证内容 |
|---|---|
| `work/test_chunked_sheet_reads.ps1` | 飞书大范围读取拆分和完整性 |
| `work/test_expense_preservation.ps1` | 同步时人工支出不会丢失 |
| `work/test_expiry_notification.ps1` | 临期规则和通知 |
| `work/test_fast_sync_policy.ps1` | 无变化、普通新增和风险场景的轻重同步分流 |
| `work/test_finance_transaction.ps1` | 财务事务提交、失败和回滚 |
| `work/test_finance_transaction_storage.ps1` | 事务日志压缩、存储和恢复 |
| `work/test_finance_workbook.ps1` | 财务工作簿结构和核心公式 |
| `work/test_gift_order_formula.ps1` | 赠品成本计入订单利润 |
| `work/test_lark_event_bridge.ps1` | 飞书事件去重、待确认和重放 |
| `work/test_pending_gifts.ps1` | 未知赠品成本保持待确认 |
| `work/test_runtime_reliability.ps1` | 核心运行时契约；同时验证平台无货号规格映射必须严格、持久且不得覆盖平台已有货号 |
| `work/test_replenishment_product_name.ps1` | 补货商品名按商品 ID 优先、货号兜底，自定义标题优先及事务/公式安全性 |
| `work/test_sku_master_schema_safety.ps1` | SKU 主表字段访问和列变化安全性 |
| `work/test_sync_new_skus.ps1` | 新 SKU 发现、重复拦截和写入 |
| `work/test_trial_zero_cost_rule.ps1` | 试吃/尝鲜商品零成本规则 |

## 新增或修改功能时必须登记

每次新增或改变代码、脚本、计划任务、配置约定或用户可见功能，都必须在同一轮完成以下事项：

1. 更新本文件对应功能和脚本说明，写清主入口、读取内容、写入范围、依赖、触发方式和禁止事项。
2. 修改行为时同步更新 `AGENTS.md` 或 `agent/README.md`，不能只改代码。
3. 增加或更新自动化测试；至少运行 `work/test_runtime_reliability.ps1` 和相关专项测试。
4. 输出文件放 `outputs/`，密钥、登录态、二维码、运行状态和工作簿绑定不得提交。
5. 最终交付时询问是否提交；只有用户明确授权后才能 commit 和 push。

## 新电脑恢复完成标准

- 仓库代码与 GitHub 一致，`git status` 没有未知业务代码。
- 飞书 `user-default` 和机器人重新授权，工作簿绑定指向原表。
- Chrome 只绑定“宠速星宠物用品店”，只读预检通过。
- `D:\PetstarData\state` 已从离线备份恢复并正确联接。
- 环境检查、消息桥测试、可靠性测试全部通过。
- 计划任务经人工 `-Apply` 安装，手动跑一次同步且没有真实重复写入。
- P3 新验收：storefront/v2/checkout_p3_live.mjs coupons-deploy 单次构建，禁止盲目重跑；coupons-desk 依赖微信 CLI、CloudBase、原店主确认，仅读写 checkoutP3CouponTrial 私有批次与 checkout_p3_coupon01 模拟券，outputs/checkout_p3_coupon01/ 不入库。禁止接正式数据、支付、核销。
