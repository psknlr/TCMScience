<div align="center">

# TCMScience

**全球首个面向中医药与生物医学科学发现的受治理自主科研智能体**

**康砚澜**<sup>1,†</sup> · **刘瑞琦**<sup>2,†</sup> · **许帅**<sup>3,\*</sup> · **张绪坤**<sup>4,\*</sup> · [**朱正忠**](https://www.sciopen.com/scholar/info?id=1952658822209773569)<sup>5,\*</sup>

[**项目主页**](https://psknlr.github.io/TCMScience/) · [**Studio 工作台**](studio/README.md) · [**Arena 评测**](https://psknlr.github.io/TCMScience/arena/) · [**English**](README.md)

[![CI](https://github.com/psknlr/TCMScience/actions/workflows/ci.yml/badge.svg)](https://github.com/psknlr/TCMScience/actions/workflows/ci.yml)
[![Licensing](https://img.shields.io/badge/licensing-MIT%20%2B%20Noncommercial-2d4a7a.svg)](LICENSE.md)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-2d4a7a.svg)](https://www.python.org/downloads/)
![Kernel](https://img.shields.io/badge/kernel-PSH%200.6.0-9a6428.svg)

</div>

<details>
<summary><strong>作者单位与贡献说明</strong></summary>

† 同等贡献　\* 共同通讯作者

1. 医学哲学与未来人工智能研究所（IMPF-AI）
2. 复旦大学上海医学院
3. 上海自然尔然中医药基金会
4. 香港大学李嘉诚医学院
5. 福耀科技大学

</details>

TCMScience 帮助研究者从一条科学结论追溯到原始数据和研究设计。模型提出分析方案，独立的内核检查执行权限和证据能支持的结论。例如，分子对接分数可以支持**机制假说**。如果仅凭这一分数声称存在临床疗效，系统会拦下这条结论并说明原因。

[快速开始](#快速开始) · [架构](#架构) · [研究案例](#研究案例) · [评测](#评测) · [引用](#引用) · [使用许可](#使用许可)

## 快速开始

在仓库根目录使用 Python 3.11 或更高版本运行离线示例。示例使用随包提供的中医药语料，无需安装依赖或配置 API 密钥。

```bash
python BioScience-Harness/examples/run_skills.py
```

四个 Skill 会生成五份结果。最后一行应显示 `5/5 artifacts passed the publication gate`。例如，输入含义不明确的“姜”时，示例会同时列出生姜和干姜。

[安装指南](INSTALL.md) · [使用说明](USAGE.md) · [Studio 配置](studio/README.md)

<details>
<summary><strong>安装开发依赖与运行 Python 示例</strong></summary>

在仓库根目录执行以下命令。`[test]` 会安装 PSH 测试所需的 Hypothesis。

```bash
pip install -e "PSH-Harness[test]"          # 可信内核
pip install -e "BioScience-Harness[dev]"    # 能力平面 + 治理层
```

```python
from bioagent.skills.p0 import assess_tcm_safety
from bioagent.contracts import validate_artifact

artifact = assess_tcm_safety("甘草", co_administered=["甘遂"])   # 十八反
verdict = validate_artifact(artifact)
print(artifact.composite_version_string)   # 运行时 · Skill · 数据源 · 基准
print(verdict.publishable, verdict.codes)
```

</details>

<details>
<summary><strong>命令行示例与测试</strong></summary>

安装后在仓库根目录按需运行各示例。请根据所选流程准备输入文件和可选依赖。

```bash
# 列出并运行 Skill
python -m bioagent.cli skills \
  --dir BioScience-Harness/skills/tcm
python -m bioagent.cli skill normalize-tcm-entities --arg names=姜,白芍 \
  --dir BioScience-Harness/skills/tcm

# 葛根芩连汤案例（原始文件取自各数据源的下载页）
python BioScience-Harness/scripts/build_source_snapshots.py gold --network \
  --raw RAW \
  --out SNAP \
  --ledger SNAP/audit/snapshots.jsonl
python BioScience-Harness/scripts/fetch_opentargets.py MONDO_0005148 \
  --raw RAW
python BioScience-Harness/scripts/build_source_snapshots.py opentargets \
  --file RAW/opentargets_MONDO_0005148.json \
  --out SNAP \
  --ledger SNAP/audit/snapshots.jsonl
python BioScience-Harness/scripts/fetch_pubchem.py --composition SNAP/composition.json \
  --raw RAW
python BioScience-Harness/scripts/build_source_snapshots.py pubchem \
  --file RAW/pubchem_bioassay.json.gz \
  --raw RAW \
  --out SNAP \
  --ledger SNAP/audit/snapshots.jsonl
python BioScience-Harness/scripts/run_network_pharmacology.py --snapshots SNAP \
  --ledger SNAP/audit/snapshots.jsonl --out RUN
python BioScience-Harness/scripts/run_network_pharmacology.py --snapshots SNAP \
  --ledger SNAP/audit/snapshots.jsonl \
  --out RUN/screening \
  --hits screening

# 治理消融，以及在已知答案的世界上运行推理引擎
python BioScience-Harness/scripts/run_governance_ablation.py --out RUN/ablation
python BioScience-Harness/scripts/run_inquiry.py --planted all --out RUN/inquiry

# 比较方案的离线自检（docs/comparison.md）
python BioScience-Harness/scripts/run_comparison.py selftest --out RUN/comparison-selftest

# 三个端到端案例；接入 MCP 服务器前先审查它
python BioScience-Harness/scripts/run_end_to_end_cases.py --out RUN/cases
python -m bioagent.mcp review DRAFT.yaml

# 从 FASTQ 到差异表达报告的 RNA-seq 流程（docs/analysis-pipelines.md）
python -m bioagent.cli rnaseq --samples samples.csv --transcripts tx.fa \
  --annotation genes.gtf --out results/
# ……或从计数矩阵和样本表出发（计数矩阵模式；它也能在 Studio 的浏览器中运行）
python -m bioagent.cli rnaseq --counts counts.tsv --samples samples.tsv \
  --out results/
```

在各组件的目录下分别运行测试。

```bash
(cd PSH-Harness && PYTHONPATH=src python -m pytest -q)
(cd BioScience-Harness && PYTHONPATH=src:../PSH-Harness/src python -m pytest -q -m unit)
```

</details>

### Studio

[Studio 工作台](studio/README.md) 通过 Pyodide 和 WebAssembly 在浏览器里运行工具。大规模数据和原生引擎需要连接本机 Runner。当前选择[远程计算](studio/docs/REMOTE_COMPUTE.md)会返回 `remote_not_configured`。

| 任务 | 浏览器支持范围 |
|---|---|
| [网络药理学](studio/docs/BROWSER_JOBS.md) | 从项目文件构建数据快照并运行分析。 |
| [RNA-seq 与单细胞](studio/docs/BROWSER_JOBS.md#31-rna-seq-and-single-cell-from-count-tables) | 从计数表开始。FASTQ、10x HDF5 和 `.h5ad` 文件需要 Runner。 |
| [ADMET](studio/docs/BROWSER_JOBS.md#32-admet) | 构建 22 个终点模型并从 SMILES 预测。SDF 文件或超过 20,000 个分子需要 Runner。 |
| [分子对接](studio/docs/BROWSER_JOBS.md#33-docking-from-prepared-structures) | 使用已准备好的 PDBQT 结构。原始结构预处理在 Runner 上完成。 |

<details>
<summary><strong>浏览器验证结果、硬件支持与输入限制</strong></summary>

**浏览器与本机。** Studio CI 第 120 次运行比对了浏览器与 CPython 的输出。7 个序列工具的内核对照 Python 参考实现跑 374 个一致性用例。覆盖范围见[兼容矩阵](studio/docs/compat/summary.md)。[原生引擎测试](docs/analysis-pipelines.md#what-is-verified-where)使用小型 CPU 测试样例。

**硬件与网络。** [WebGPU](studio/docs/BROWSER_COMPUTE.md) 仅在软件适配器上验证过，WebNN 只检测可用性。实体 GPU 与 NPU 的加速效果仍待验证。[连接器检查](studio/docs/compat/connectors.md)涵盖模拟请求与真实上游调用，经已部署网关的验证仍待完成。

**浏览器任务。** 以下检查比对浏览器与本机的部分输出。表中各任务链接列出了测试数据、输入限制及容差。

- **网络药理学。** 浏览器导入 17 个文件（418 MB）。五张表、溯源记录、局限说明及报告与本机导出一致，运行清单的执行信息有差异。这次独立比对涉及 370 个实测人类靶点，与下文案例分属两次运行。
- **组学。** 参考任务得到相同的 90 个基因，细胞聚类和类型一致。数值按容差比对，UMAP 单独检查布局结构。超过 6,000 个细胞、单细胞矩阵超过 6,600 万个元素或批量测序计数矩阵超过 1,000 万个元素时需要 Runner。
- **ADMET。** TDC 比对中，浏览器无法精确标准化的 202 个分子从两端的 81,809 个分子中同步剔除。16,353 个预测值中，36 个相差浮点数末位的一个单位。
- **分子对接。** 3PTB 样例中，两端的重新评分能量一致。搜索结果按随机种子 1–8 的最佳得分中位数比对，允许的绝对差为 0.10 kcal/mol。

</details>

## 架构

[PSH 可信内核](PSH-Harness)检查研究计划，经统一网关调用工具，在发布前核验结果。[BioScience-Harness](BioScience-Harness) 提供 117 个公共数据源、446 个带类型的操作、152 个原生工具。每份结果都能通过审计记录追溯到带内容哈希的数据快照。

[![架构图展示治理规则、PSH 可信内核和网关连接的工具](docs/assets/overview.svg)](docs/assets/overview.svg)

<details>
<summary><strong>科学编译器、研究规划与数据来源</strong></summary>

- [科学编译器](PSH-Harness/docs/V6_SCIENTIFIC_COMPILER.md)在执行前检查研究设计、预注册关系和人群范围，71 个诊断码各附修正建议。
- [psh.scientist](PSH-Harness/src/psh/scientist) 记录假说、研究方案和观察结果。推理引擎比较竞争解释，选择下一步分析。
- 能力目录涵盖 117 个已验证的公共数据源（446 个带类型的操作）、12 个领域的 152 个原生工具，以及药材炮制、方剂配伍等中医药知识。Studio 的[研究路线](studio/docs/ROUTES.md)列出证据类型、可用数据源与替代来源，每次调用单独核验权限。
- 治理层将 Skill 清单编译为内核程序，校验数据契约，并在注册表中锁定审核过的版本。Skill、数据源和评测赛季分别管理版本。

</details>

<details>
<summary><strong>证据治理与主张类型矩阵</strong></summary>

[图表生成脚本](docs/assets/make_figures.py)直接读取内核的 `psh.workflow.compiler._SUPPORTS` 表。模型可能提出超出证据范围的主张，以下检查会指出具体问题。

[![研究设计与可支持的主张。六类预测性设计只能支持机制假说。](docs/assets/licensing.svg)](docs/assets/licensing.svg)

1. **编译时。** 某个 Skill 的步骤支撑不了它声明的主张类型，就被拒绝（`EVIDENCE103`）。
2. **主张检查时。** 引用的每一条证据都必须能支撑该主张类型，按最弱一环判定（`CLM005`）。
3. **发布前。** 只有当主张路径上的每条边都存在于已校验的快照中，才能发布；同时记录这条路径最多能支撑哪一类主张，以及为什么只能停在这里。

</details>

<details>
<summary><strong>仓库结构</strong></summary>

```text
TCMScience/
├── PSH-Harness/                  可信内核：权限 · 出口 · 隔离 · 发布 · 工作流 IR
├── BioScience-Harness/
│   ├── src/bioagent/
│   │   ├── sources/              数据源卡片 · 解析器 · 快照 · 账本 · 发布检查
│   │   ├── analysis/             基于已校验快照的网络药理学
│   │   ├── research/             研究循环、通路推理、人工世界
│   │   ├── contracts/            证据 · 主张 · 产物 · 质量校验
│   │   ├── skills/               清单加载 · 编译 · 四个 P0 Skill
│   │   ├── updates/ benchmarks/  注册表、scout、评测框架、治理消融
│   │   └── tcm/                  有类型的中医药知识 + 种子语料
│   ├── skills/tcm/               skill.yaml + SKILL.md
│   ├── benchmarks/ablation/      CI 据以检查回退的消融结果
│   └── registry/                 锁定文件与发布记录
├── studio/                       网页工作台与本机 Runner
├── arena/web/                    只读评测站点
├── site/                         项目主页
└── docs/                         架构决策、图及其生成脚本
```

</details>

### 科研流程

<details>
<summary><strong>中医药 Skill 与证据检查</strong></summary>

- `normalize-tcm-entities` 遇到歧义名称时列出全部候选。
- `retrieve-tcm-evidence` 区分缺少记录和阴性发现，未评估的偏倚保留为 `NOT_ASSESSED`。
- `assess-tcm-safety` 按药对检查十八反。缺少记录时，安全性保持未知。
- `analyze-tcm-network-pharmacology` 使用有限的种子语料，分开记录预测靶点和实测靶点，只能提出机制假说。
- `tcm.network-pharmacology` 使用经核验的快照和统计对照运行本文案例，完整记录数据来源。

</details>

<details>
<summary><strong>分析流程与临床决策支持</strong></summary>

[分析流程](docs/analysis-pipelines.md)记录参数、工具版本和输入文件摘要。封装这些流程的 Skill 需要人工审核后才能正式发布。

- `bioagent rnaseq` 从 FASTQ 或计数矩阵生成差异表达报告，并记录研究设计。
- `bioagent scrna` 完成质控、聚类、注释和伪 bulk 分析，比较不同条件时以样本为重复单位。
- `bioagent fold` 记录结构预测及置信度，远程预测需要显式设置 `--allow-remote`。
- `bioagent dock` 在对构象排序前先做再对接检验，打分属于计算估计值。
- `bioagent admet` 为每个终点报告留出集误差和适用域。

[临床决策支持](docs/tcm-clinic.md)从结构化四诊记录开始。`bioagent clinic assess` 先检查危险信号，再起草辨证结果和处方，供执业中医师审核。`bioagent clinic sign` 记录医师决定。出现停止级问题时无法接受草案，阻断级问题需记录处理理由。

</details>

<details>
<summary><strong>工具接入、权限与许可</strong></summary>

[三个端到端案例](docs/end-to-end-cases.md)分别展示如何从计数数据提出通路主张、从文献提取结论、从化合物构建假说。

- [MCP 传输层](docs/mcp-transport.md)锁定已审查的描述和参数格式。[操作代理](docs/operation-governance.md)检查并记录每次外部调用。调用被拒或缺少记录时阻止发布（`ART118`）。
- [实现绑定](docs/provider-bindings-and-licences.md)明确经核验的代码版本和各项资产的许可证。使用项目本身时还须遵守 TCMScience 的许可条款。
- [组学后端](docs/omics-backends.md)包括 PyDESeq2、Scanpy、harmonypy、GSEApy 和 scVI。报告注明实际运行版本，所选后端缺失时停止运行。
- [PaperQA2](docs/literature-evidence.md)将主张关联到可识别研究设计的原文段落。[证据类型评测](docs/evidence-typing-accuracy.md)使用 478 篇开放获取摘要。
- [工具提供方](docs/tool-providers.md)包括 BioMCP、Open Targets 及需显式开启的 ToolUniverse（`BIOAGENT_TOOLUNIVERSE=1`）。
- [ToolsAgent](docs/compute-tasks.md#deployed) 只调用已审查的函数。[计算任务](docs/compute-tasks.md)记录长任务的提交、查询、收取与取消，重启后可继续跟踪待处理任务。

</details>

<details>
<summary><strong>数据来源、使用条款与下载</strong></summary>

每个数据源都有一张卡片，写明许可和访问方式。联网默认开启，但每个新主机都要经人工批准后才会访问；Skill 只能缩小自己可用的数据源，不能扩大。

| 数据源 | 提供 | 许可 |
|---|---|---|
| NPASS 2.0 · CMAUP 2.0 | 组成、实测活性 | 未声明：网站未发布任何条款，因此拒绝商业用途 |
| LOTUS（冻结导出） | 组成 | CC BY 4.0 |
| BindingDB | 实测结合 | CC BY 3.0（来自 ChEMBL 的记录：CC BY-SA 3.0） |
| PubChem BioAssay | 筛选结果，含阴性 | NCBI 数据政策 |
| STRING v12 | 蛋白关联 | CC BY 4.0 |
| UniProt（人类，已审阅） | Swiss-Prot 主号，用于映射 PubChem 的基因号 | CC BY 4.0 |
| Reactome | 通路成员 | CC0 |
| Open Targets 26.09 | 靶点—疾病关联 | CC0 |

Runner 获取已登记的大文件，保留文件前会校验压缩包。2026 年 10 月的传输测试中，17 个文件有 14 个通过已审核的大小或校验和核对，另有 3 个标记为 `UNVERIFIED`。

</details>

## 研究案例

**为什么葛根芩连汤的显著富集通路从 66 条变成了 0 条？**

`tcm.network-pharmacology` 分析识别出 1,792 个成分。391 个人类蛋白有实测效价，其中 237 个达到 ≤ 10 µM 的阈值。改变参照蛋白集合后，同时通过 BH 校正和度匹配零分布检验的 Reactome 通路数随之变化。

| 参照集合（蛋白数） | 检验通路 | 显著通路 |
|---|---:|---:|
| 全部注释蛋白（12,155） | 1,684 | **66** |
| 实测蛋白（391） | 959 | **0** |

以碳酸酐酶相关通路为例，12 个蛋白都被检测过，其中 11 个命中。仅与实测蛋白比较，可以控制检测覆盖范围的影响。但由于实测蛋白中有 61% 被记为命中，这一比较的统计效能也有限。

纳入 PubChem 的阴性检测结果后，细胞色素 P450 相关信号提示可进一步研究中药与药物的潜在相互作用。这项分析未检验临床疗效。

表中数字来自[案例研究记录](BioScience-Harness/docs/THIRD_PARTY_DB_CONNECTOR_SPEC.md)。[持续集成检查](docs/validation.md)会对照快照核验九个导出文件，表中具体数值尚未纳入回归测试。

<details>
<summary><strong>数据来源、敏感性分析与映射更正</strong></summary>

用受治理的 `tcm.network-pharmacology` Skill（不是有限种子语料 Skill）在公开数据上对这首方剂（按《伤寒论》记载：葛根、黄芩、黄连、甘草）做了完整分析。数据来源：组成用 NPASS、CMAUP、LOTUS；活性用整理的实测效价和 PubChem BioAssay；生物学用 Reactome、STRING；适应症用 Open Targets。四味药的标志成分（葛根素、黄芩苷、小檗碱、甘草酸）在三个组成数据源中全部找到。

**纳入阴性结果后，信号落在药物代谢酶上。** PubChem BioAssay 提供 143,679 条检测结果，涉及 1,029 个人类蛋白（10,696 条有活性，132,983 条无活性）。在测过 ≥ 20 个成分的 472 个蛋白上（51,304 次检测，6.5% 有活性），有 9 条通路通过检验（10,000 次置换，q = 0.008–0.026）。

其中 6 条是由细胞色素 P450 承载的药物代谢通路（外源物代谢、EET/DHET 与 16-20-HETE 合成、类 maresin SPM 合成、阿司匹林 ADME、CYP2E1 反应），其中 5 条在 ≥ 10、20、50 三个阈值下都通过。信号来自 Tox21、qHTS 等统一检测面板：**CYP1A2**（205 个成分中 136 个有活性）、**CYP2C19**（204 中 91）、**CYP2C9**（206 中 78）、**CYP2D6**（204 中 75）和 **CYP3A4**（224 中 70）。这是**中药—药物相互作用信号**，不是作用机制的证据。

核受体转录通路也通过了（22 个核受体，16.9% 的检测有活性）：ESR1 的活性以激动模式为主（黄酮与异黄酮，符合植物雌激素的性质），AR、PPARG、THRB 的活性则主要来自拮抗模式的报告基因检测，易受细胞毒性和荧光素酶抑制干扰。碳酸酐酶通路在较低阈值下通过，但依据的是少量按阳性挑选的文献检测（121 次检测中 116 次有活性），阈值 ≥ 50 时消失。

*2026-09-30 更正*：此前这里的数字把 PubChem 四分之三的基因号映射到了其他数据源都不用的 UniProt 号，CYP3A4 等蛋白因此在检验中悄悄消失（见[复核文档](BioScience-Harness/docs/REVIEW_2026-09-30_THIRD_PARTY_DATA.md) §7）。

**与疾病的重叠取决于「疾病基因」怎么定义。** 实测靶点与 2 型糖尿病基因（Open Targets 26.09）：

| 疾病基因集 | 重叠 | 倍数 | p |
|---|---:|---:|---:|
| 人类遗传关联，分数 ≥ 0.5（默认） | 9 | 0.97 | 0.59 |
| 文献共现，分数 ≥ 0.5 | 57 | 5.26 | 5.2 × 10⁻²⁶ |

用文献定义得到的富集是循环论证：成分—靶点数据和文本挖掘研究的是同一批热门蛋白。所以流程默认使用遗传证据，选用文献时会给出警告。完整方法、敏感性分析与局限见[设计规范](BioScience-Harness/docs/THIRD_PARTY_DB_CONNECTOR_SPEC.md)。

</details>

## 评测

### 治理值不值得？

[消融实验](docs/governance-ablation.md)以 10 份正确输出为基础，每次注入一种已知错误，共构造 26 类、121 份错误样本。各配置使用相同样本。

| 配置 | 放行的错误（95% 置信区间） | 误拒的正确输出 |
|---|---:|---:|
| 无治理 | 121/121 · 100%（97–100%） | 0/10 |
| 仅领域层 | 57/121 · 47%（38–56%） | 0/10 |
| 仅内核 | 7/121 · 6%（3–11%） | 0/10 |
| **完整治理** | **0/121 · 0%（0–3%）** | **0/10** |

检查规则和测试样本由同一团队设计。表中结果用于回归测试。估计实际研究中的错误率，还需要由独立评审者标注真实输出。

<details>
<summary><strong>逐项关闭检查后的错误分布</strong></summary>

| 关掉的闸门 | 多放行 | 是哪些错误 |
|---|---:|---|
| 输出闸门 | 42 | 方向反转、正文偏离结构化主张、剂量错读 10 倍、捏造引用、错引条文 |
| 证据摄入时的签名复核 | 10 | 10 条被篡改的记录，其中包括一条《伤寒论》条文 |
| 主张契约 | 6 | 同一试验被算成两项（两例）、正文里的近名药、把体外结果说成人体浓度下成立、在没有测量安全性的试验上声称「未见不良反应」「无毒」 |
| 发布路径检查 | 1 | 借来的作用方向 |
| 许可检查 | 0 | 没有其他闸门拦不住的 |

两轮修订后，放行的错误从 19 个降至 10 个，再降至 0 个。检查涵盖引文准确性、人群和结局范围，以及将制附子证据套用于生附子等中医药特有问题。`CLM015–CLM019` 包含对未测量结局的检查，要求将其标为未知。

</details>

### 下一步该查什么

[推理引擎](docs/inquiry.md)选择单位成本下预期信息增益最大的分析。在三个答案已知的模拟场景中，引擎区分了方剂活性、检测覆盖和化合物的非特异性活性。它在真实研究问题上的表现仍待验证。

<details>
<summary><strong>模拟结果与 Studio 的竞争解释检验</strong></summary>

| 模拟信号来源 | 发布的机制主张 | 分析运行次数 |
|---|---:|---:|
| 方剂活性 | 1 条假说 | 45/67 |
| 检测覆盖 | 0 | 14/67 |
| 非特异性活性 | 0 | 45/67 |

以全部 Reactome 注释为背景时，各解释都预测会出现富集，预期信息增益只有 0.06 比特。改用实测蛋白作为背景时为 0.43 比特。

- **模型提出：** 竞争解释、显式的「以上皆非」兜底项，以及每个解释对每个分析结果的预测。所有预测在任何分析运行之前封存。
- **内核挑选并更新：** 挑选单位成本期望信息量最大的分析，只用封存的预测更新信念。分析的研究设计许可不了某个解释的主张类型时，这个解释的概率保持不动，例如对接结果改变不了对疗效的信念。
- **接受条件：** 领先解释必须对每个存活的对手通过严格检验，并且完成重复。被某个结果否定的对手，这一否定同样须被重复，对照的是它为重复检验封存的预测；未能支持领先者的重复都会列出。结论强度由许可表封顶，而不是由后验概率决定。审计轨迹可以重放出同样的信念。

在 Studio 对话中，智能体通过核心工具 `research_inquiry` 使用同一引擎（[文档](docs/inquiry.md#in-the-studio-chat)）。它可以从八套竞争解释模板之一开始，涵盖中医药研究常问的问题：通路信号、复方与主要成分、联合用药、体内暴露、疗效、安全信号、药材–药物相互作用、靶点结合；也可以自己提出竞争解释。

运行时按项目保存每个探究，预测保持封存。有工具能算出检验结果时，由运行时根据数据判定结果；智能体自报的结果必须注明证据，并单独计数。接受的门槛只能提高，不能降低。智能体可以请引擎选出最多四项同时运行的分析（按它们合起来提供的信息挑选）；每个结论都说明，封存的预测把握降低时它是否仍然成立。

</details>

### TCMScience Arena 评测平台

[公开评测平台](https://psknlr.github.io/TCMScience/arena/)展示六个赛道、八项评分维度的演示结果。[站点](arena/web)只展示预先计算的分数，评测用例与标准答案单独保管。独立基准验证仍待完成。

<details>
<summary><strong>月度 Skill 审核与发布</strong></summary>

```mermaid
flowchart TD
    T["本地 Skill 目录"] --> A["审核并为候选项评分"]
    A --> R["上传候选报告"]
    R --> H{"人工审核"}
    H -->|批准| S["更新稳定注册表"]
    S --> L["锁定内容哈希"]
    H -->|推迟或拒绝| C["保留为候选项"]
```

月度巡检按八项淘汰规则审核本地文件，采用百分制评分。报告记录已声明的外部来源，尚未实现自动抓取。上线需要人工签署 `PromotionDecision`，评测赛季保持冻结。

架构决策：[0001](docs/adr/0001-three-registry-separation.md) 注册表分离 ·
[0002](docs/adr/0002-independent-version-axes.md) 独立版本轴 ·
[0003](docs/adr/0003-skill-yaml-compilation-contract.md) `skill.yaml` 是编译契约 ·
[0004](docs/adr/0004-arena-read-only-static-first.md) Arena 只读。

</details>

<details>
<summary><strong>相关工作与对比方案</strong></summary>

[ToolUniverse](https://github.com/mims-harvard/ToolUniverse) 覆盖多类工具与数据集，[Biomni](https://doi.org/10.1126/science.adz4351) 结合检索、规划与代码执行。[DeepEvidence](https://doi.org/10.1038/s42256-026-01266-0) 探索证据图，[BioMedAgent](https://doi.org/10.1038/s41551-026-01634-6) 评估数据分析任务，[BioDiscoveryAgent](https://proceedings.iclr.cc/paper_files/paper/2025/hash/4252dc94531833029000f85dc5fac792-Abstract-Conference.html) 研究闭环实验设计。

参考 [BiomniBench](https://doi.org/10.64898/2026.05.12.724604) 对运行框架影响的研究，TCMScience 的[对比方案](docs/comparison.md)固定模型、工具与任务，采用相同预算、盲法评审和独立单元统计。目前尚无模型实测结果。

</details>

## 验证与局限

[验证报告](docs/validation.md)分别记录通过、失败、阻断、跳过、未验证和不适用的检查项。[2026 年 10 月验收报告](docs/release-qualification-2026-10.md)列出各项验收依据。[待验证项目](docs/validation.md#not-verified-here-and-why)包括依赖特定运行环境的测试。

**隔离边界。** 进程内组件共享运行环境。内置沙箱后端是占位实现，实际隔离需要容器或操作系统沙箱。出口代理只约束遵循代理设置的客户端，审计链可以发现篡改。通用提示注入防护与认证级去标识化尚未得到验证。

<details>
<summary><strong>验证命令与测试环境</strong></summary>

```bash
tcmstudio validate --out reports/
bioagent validate data --out reports/ --live
bioagent validate benchmark --out reports/ --live
bioagent validate summary reports/
```

- Boltz-2、Chai-1、ProteinMPNN 和 OpenMM 各只在 CPU 上用一个小复合物或小蛋白运行过，这只说明适配器能读懂这些版本的输出，不验证任何模型。本地 ESMFold 没有运行（8.4 GB 权重超出本机内存），GPU 与容器上也都没有运行过。
- PaperQA2 的合成只用本机小模型（经 llama.cpp 运行的 Qwen2.5-1.5B）跑过，没有用服务商的模型跑过：这里没有 API 密钥。
- MCP 传输层已在进程内经 HTTPS 连上远程服务器（DeepWiki），但还没有从 PSH 的隔离子进程经内核出口代理连接过。

</details>

## 引用

*论文撰写中。*

```bibtex
@software{kang2026tcmscience,
  title  = {TCMScience: A Governed Autonomous Research Agent for Traditional Chinese Medicine},
  author = {Kang, Yanlan and Liu, Ruiqi and Xu, Shuai and Zhang, Xukun and Chu, William Cheng-Chung},
  year   = {2026},
  url    = {https://github.com/psknlr/TCMScience},
  note   = {Research software}
}
```

## 使用许可

Studio、项目网站与公开 Arena 的项目自有材料适用 [TCMScience 非商用协议 1.0](LICENSE.md)。**商用须事先取得书面授权。**

[PSH-Harness](PSH-Harness/LICENSE) 与 [BioScience-Harness](BioScience-Harness/LICENSE) 适用各自的 MIT 许可证。既有授权与第三方条款继续有效。
