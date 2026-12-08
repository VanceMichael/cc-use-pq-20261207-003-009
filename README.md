# 航空燃料权益台账

面向合成合作站的离线服务。站点登记计划和磅单，审核员复核证明后释放有据可查的环境权益；客户凭协议提出需求，经办人按站点、月份、来源与余量预留，审核员发放后由财务关账、送达和记录到账。源批次、实际签收和已发权益各有独立量值。本服务管理自建业务台账，实际机场作业和法规结论以主管机构为准。

## 运行

Node.js 22.16 或更新的 22.x 版本，使用仓库锁定的 TypeScript。已准备依赖后执行 `npm run build` 与 `npm start`。服务默认在 127.0.0.1:8080 监听，本地 SQLite 默认 `var/office.sqlite`。可设置 `HOST`、`PORT`、`JOURNAL_PATH` 和 `OPERATOR_FILE`。内置示例账号只用于本机合成数据。自有离线部署使用独立的操作员文件。按 `fixtures/operators.json` 的结构绑定角色、客户或站点。

`npm test` 验证业务边界、失败时的事务完整性和数据库恢复。构建后执行 `npm run acceptance` 会依次在临时数据库中通过 HTTP 走完基础签收、审核、申领、结算、到账、重启回读，以及结转专项验收（原月预约、次月两个不同用途申请、划拨期限内撤销一次，回读两期余量与原结算单）；也可单独执行 `npm run acceptance:carry`。运行依赖本地数据，不连接航空公司、银行或外部注册系统。

## 接口

业务接口用 `Authorization: Bearer <口令>`。`GET /health` 可回读状态和当前台账序号。上述角色仅能在自己的范围内办理或查看。

写接口统一使用 `POST /v1/commands`，请求为 UTF-8 JSON，包含 `name`、`body` 和可选 `expectedVersion`。每次办理带 `Idempotency-Key`。同一身份按相同编号和同一内容请求，返回相同业务回执。新编号按最新事务受理，指定比较版本时，过时则报告冲突。接口按保证约定分开以下业务动作。

| 动作 | 用途 |
|---|---|
| add-station、add-agreement | 登记站点、币种、期限、客户和额度限制 |
| instruct-batch、record-intake | 按站点登记供给及独立磅单 |
| file-certificate、check-certificate、release-batch | 保存来源证明、由审核员签认、发布认定数量 |
| place-demand、reserve-allocation、release-allocation、issue-claim | 登记需求、占用与释放额度、发放凭证 |
| register-carryover、confirm-carryover、reserve-carryover | 登记结转单（明确来源与截止日）、审核员确认划出、把结转量划拨给次月同用途申请 |
| revoke-carryover、expire-carryover | 证据条件不成立时撤销结转确认（未发部分退出占用）、截止日后将未用量过期归零 |
| issue-statement、dispatch-statement、receive-statement | 使用预览中的摘要结清一站一月、记录送达和客户回执 |
| record-payment、reverse-payment | 登记到账分配或引用原到账部分冲回 |

`register-carryover` 的别名动作 `create-carryover`、`carry-over`，`confirm-carryover` 的别名 `check-carryover`，`revoke-carryover` 的别名 `cancel-carryover`，`expire-carryover` 的别名 `zero-carryover`，`reserve-carryover` 的别名 `allocate-carryover` 指向同一办理逻辑。

查询的 JSON 包含 `version` 与 `data`。常用路径如下，所有月使用 `YYYY-MM`。

- `/v1/batches/{id}`、`/v1/demands/{id}`、`/v1/demands/{id}/candidates`、`/v1/claims/{id}` 分别查批次、需求、候选额度和发放证据。
- `/v1/carryovers/{id}` 查结转单、两次决定、结转池占用/已发/剩余和撤销待核差额；`/v1/demands/{id}/carry-candidates` 查某次月申请面对的全部结转候选及用途准入原因；`/v1/carry-board/{station}?month=...` 并排查看次月各不同用途申请的本地来源与结转候选。
- `/v1/stations/{id}?month=...`、`/v1/obligations/{id}?month=...`、`/v1/intake-desk/{id}?month=...` 查实际作业。`/v1/supply-gap/{id}?month=...` 考虑需求间的共用供给，给出可覆盖上限，不据此占用。
- `/v1/receiving-trace/{id}?from=...&through=...` 查实际签收日及同站磅单，可选 `ticket`。
- `/v1/settlement-preview/{station}?month=...` 查可关账明细、待办和摘要。`/v1/statements/{id}`、`/v1/statements/{id}/claim/{claim}`、`/v1/statements/{id}/payment/{customer}` 查回执、费用和到账。
- `/v1/statements/{id}/evidence` 导出财务证据，`/v1/timeline/{batch|demand|claim|statement}/{id}` 分页回读事务证据，可用 `after` 跳到下一页。
- `/v1/cash-book/{station}?month=...`、`/v1/dispatch-board/{station}?from=...&through=...` 和 `/v1/audit/{station}?month=...` 用于跟踪应收及核对账务。

## 跨月结转

月底已获证书批准并发布、但尚未发放的未用量，可由合作合同允许的量接续到后一业务月的**同一用途**。结转是独立的台账对象 `carryover`，全程事件化、可重放，规则如下：

- **明确来源与截止日**：结转单逐行指向原月批次与已复核发布的证书（`lines: [{batch, kg}]`，证书号由台账补全），固定 `sourceMonth`、`targetMonth`（必须是相邻次月）、授权协议与落在目标月内的 `deadline`；登记后不可修改，也没有延期动作。
- **双重许可**：登记与确认时重新核对证书已批准、路线在协议内、强度不超阈值、全部签收日落在协议有效期内，且结转量不超过该批次扣除原月占用与既有结转锁定后的余量。只有证书和约定都许可的未用量能进入次月。
- **划出与原预约**：审核员 `confirm-carryover` 是正式划出决定；确认后该量从原月批次可用余量中锁定（`carryOutKg`），原月新申请不能再用。原月在划出前已确认的预约（allocation）不受影响，仍可由审核员发放为凭证并进入原月账单。
- **次月用途相争**：`reserve-carryover` 只接受目标月需求协议用途等于结转原约定用途的申请，并复核次月协议的路线与强度；不同用途申请在 `/v1/demands/{id}/carry-candidates` 中得到 `carry-purpose-mismatch` 且可得量为 0。`/v1/carry-board/{station}?month=` 并排给出两个候选各自的本地来源余量与结转准入。
- **结转不是新签收**：结转划拨生成的占用与凭证仍引用原月批次/证书，`claim.month` 为次月、`claim.carryover` 指向结转单；证据包的 `sourceBatches` 仍是原月磅单与签收日。
- **撤销与过期**：次月关账前可 `revoke-carryover`（审核员或财务，需填证据不成立原因）。撤销事务会原子释放该结转下所有仍未发的预约，未分配余量一并退出占用；已经发放给客户的凭证原样保留，并在结转单 `differences` 与月度审计 `carryDifferences` 中列为 `pending-verification` 待核差额。截止日后可 `expire-carryover`，未发量记为过期归零。超期后不能再划拨或发放结转凭证。
- **防改写**：原月账单出具后该月指令全部冻结；事后补入的原月批次、磅单、证书无法写入，新增或延展的协议不改变已核对结转单的约定、份额与截止日。
- **账单追溯**：含结转凭证的次月账单证据包导出 `carryovers`（登记、确认、撤销/过期两次决定及待核差额）、原月签收批次和 `sourceStatements`（原月结算单）；`/v1/timeline/carryover/{id}` 可分页回读全部相关事务。审计按跨月口径校验批次量在可用、占用、结转锁定、撤销退出、过期归零与保留凭证之间守恒。

所有数量为整数千克，费用为相应币种的整数分值，强度为合成指标，保留核算方法。办理时点用 UTC，历史业务日为输入的合成日期。签收和暂挂共用采购上限。证书覆盖量只能来自实际签收；通过复核前不可使用。分配时检查签约站点与月份、协议有效日、来源路线、强度上限和剩余量。关账要求不存在尚未发放的占用或未完成审核的签收，客户签收之后才登记到账。部分退回调整应收，已经出具的账单和凭据继续按原编号查阅。SQLite 事务保存命令回执和事件，重开时按连贯序号与摘要重放。
