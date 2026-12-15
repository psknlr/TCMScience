<div align="center">

# TCMScience

**The first governed autonomous research agent for Traditional Chinese Medicine**

**Yanlan&nbsp;Kang**<sup>1,†</sup> · **Ruiqi&nbsp;Liu**<sup>2,†</sup> · **Shuai&nbsp;Xu**<sup>3,\*</sup> · **Xukun&nbsp;Zhang**<sup>4,\*</sup> · [**William&nbsp;Cheng-Chung&nbsp;Chu**](https://www.sciopen.com/scholar/info?id=1952658822209773569)<sup>5,\*</sup>

[**Project page**](https://psknlr.github.io/TCMScience/) · [**Studio**](studio/README.md) · [**Arena**](https://psknlr.github.io/TCMScience/arena/) · [**简体中文**](README.zh-CN.md)

[![CI](https://github.com/psknlr/TCMScience/actions/workflows/ci.yml/badge.svg)](https://github.com/psknlr/TCMScience/actions/workflows/ci.yml)
[![Licensing](https://img.shields.io/badge/licensing-MIT%20%2B%20Noncommercial-2d4a7a.svg)](LICENSE.md)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-2d4a7a.svg)](https://www.python.org/downloads/)
![Kernel](https://img.shields.io/badge/kernel-PSH%200.6.0-9a6428.svg)

</div>

<details>
<summary><strong>Author affiliations and contributions</strong></summary>

† Equal contribution  ·  \* Co-corresponding authors

1. Institute of Medical Philosophy &amp; Future AI (IMPF-AI)
2. Shanghai Medical College, Fudan University
3. Shanghai Ziranerran Traditional Chinese Medicine Foundation
4. Li Ka Shing Faculty of Medicine, The University of Hong Kong
5. Fuyao University of Science and Technology

</details>

TCMScience helps researchers trace a scientific claim to the data and study design behind it. The model proposes an analysis. The kernel checks execution permissions and the evidence for each claim. For example, a docking score can support a **mechanism hypothesis**. A claim of clinical efficacy based on that score fails the check.

[Quick start](#quick-start) · [Architecture](#architecture) · [Case study](#case-study) · [Evaluation](#evaluation) · [Citation](#citation) · [License](#license)

## Quick start

Run the offline demo from the repository root with Python 3.11 or later. It uses the bundled TCM corpus and requires no installation or API key.

```bash
python BioScience-Harness/examples/run_skills.py
```

The four skills produce five artifacts. The expected last line is `5/5 artifacts passed the publication gate`. For the ambiguous name 姜, the demo returns both 生姜 and 干姜.

[Installation](INSTALL.md) · [Usage guide](USAGE.md) · [Studio setup](studio/README.md)

<details>
<summary><strong>Install the libraries and run a Python example</strong></summary>

Run these commands from the repository root. The `[test]` extra installs Hypothesis for the PSH test suite.

```bash
pip install -e "PSH-Harness[test]"          # trusted kernel
pip install -e "BioScience-Harness[dev]"    # capability plane + governance layer
```

```python
from bioagent.skills.p0 import assess_tcm_safety
from bioagent.contracts import validate_artifact

artifact = assess_tcm_safety("甘草", co_administered=["甘遂"])   # 十八反
verdict = validate_artifact(artifact)
print(artifact.composite_version_string)   # runtime · skill · sources · benchmark
print(verdict.publishable, verdict.codes)
```

</details>

<details>
<summary><strong>Command-line examples and tests</strong></summary>

Run each example from the repository root after installation. Supply the required data files and optional dependencies for the pipeline you choose.

```bash
# list and run skills
python -m bioagent.cli skills \
  --dir BioScience-Harness/skills/tcm
python -m bioagent.cli skill normalize-tcm-entities --arg names=姜,白芍 \
  --dir BioScience-Harness/skills/tcm

# the 葛根芩连汤 case study (raw files from the providers' download pages)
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

# the governance ablation, and the inquiry on worlds with a known answer
python BioScience-Harness/scripts/run_governance_ablation.py --out RUN/ablation
python BioScience-Harness/scripts/run_inquiry.py --planted all --out RUN/inquiry

# Offline comparison self-test (docs/comparison.md)
python BioScience-Harness/scripts/run_comparison.py selftest --out RUN/comparison-selftest

# the three end-to-end cases, and reviewing an MCP server before admitting it
python BioScience-Harness/scripts/run_end_to_end_cases.py --out RUN/cases
python -m bioagent.mcp review DRAFT.yaml

# RNA-seq from FASTQ to a differential-expression report (docs/analysis-pipelines.md)
python -m bioagent.cli rnaseq --samples samples.csv --transcripts tx.fa \
  --annotation genes.gtf --out results/
# ... or from a count matrix and a sample table (the count-matrix mode; it also runs in Studio's browser)
python -m bioagent.cli rnaseq --counts counts.tsv --samples samples.tsv \
  --out results/
```

Run each test suite in its own directory.

```bash
(cd PSH-Harness && PYTHONPATH=src python -m pytest -q)
(cd BioScience-Harness && PYTHONPATH=src:../PSH-Harness/src python -m pytest -q -m unit)
```

</details>

### Studio

[Studio](studio/README.md) runs tools in the browser using Pyodide and WebAssembly. Connect the local Runner for larger inputs and native engines. Selecting [remote compute](studio/docs/REMOTE_COMPUTE.md) currently returns `remote_not_configured`.

| Task | Browser support |
|---|---|
| [Network pharmacology](studio/docs/BROWSER_JOBS.md) | Build snapshots and run analyses from project files. |
| [RNA-seq and single-cell](studio/docs/BROWSER_JOBS.md#31-rna-seq-and-single-cell-from-count-tables) | Start from count tables. Use the Runner for FASTQ, 10x HDF5 or `.h5ad`. |
| [ADMET](studio/docs/BROWSER_JOBS.md#32-admet) | Build 22 endpoint models and predict from SMILES. Use the Runner for SDF or over 20,000 molecules. |
| [Docking](studio/docs/BROWSER_JOBS.md#33-docking-from-prepared-structures) | Use prepared PDBQT structures. Prepare raw structures on the Runner. |

<details>
<summary><strong>Browser tests, hardware support and input limits</strong></summary>

**Browser and Runner.** Studio CI compared browser outputs with CPython in run 120. The JavaScript and WebAssembly kernels for 7 sequence tools have 374 parity cases against the Python reference. The [compatibility matrix](studio/docs/compat/summary.md) records coverage. The [native pipeline tests](docs/analysis-pipelines.md#what-is-verified-where) use small CPU fixtures.

**Hardware and network.** [WebGPU](studio/docs/BROWSER_COMPUTE.md) has only been tested with a software adapter. WebNN detects availability. Hardware GPU and NPU acceleration remain unverified. [Connector checks](studio/docs/compat/connectors.md) cover simulated requests and live upstream calls. Verification through the deployed gateway is pending.

**Browser jobs.** The specifications in the table link to the fixtures, input limits and tolerances used for these comparisons.

- **Network pharmacology.** The browser run imported 17 files (418 MB). Its five tables, provenance, limitations and report matched the native exports. The run manifest differed in the execution block. This check covered 370 measured human targets in a separate run from the case study below.
- **Omics.** The reference jobs identified the same 90 genes and the same clusters and cell types. Numerical outputs use a tolerance. The comparison checks UMAP structure separately. Use the Runner above 6,000 cells, 66 million single-cell matrix entries or 10 million bulk counts.
- **ADMET.** In the TDC comparison, 202 of 81,809 molecules were excluded from both runs because the browser could not standardize them exactly. Of 16,353 predictions, 36 differed by one unit in the last place.
- **Docking.** On 3PTB, the browser and native runs reproduced the same rescored energies. The search comparison uses a tolerance of 0.10 kcal/mol for the absolute difference in median best scores across seeds 1–8.

</details>

## Architecture

The [PSH kernel](PSH-Harness) checks the plan, routes calls through a single gateway and verifies outputs before release. [BioScience-Harness](BioScience-Harness) provides 117 public sources, 446 typed operations and 152 native tools. Each result points to a content-hashed data snapshot in the audit trail.

[![Architecture showing governance rules, the PSH kernel and the tools behind the gateway](docs/assets/overview.svg)](docs/assets/overview.svg)

<details>
<summary><strong>Compiler, research planning and data sources</strong></summary>

- The [scientific compiler](PSH-Harness/docs/V6_SCIENTIFIC_COMPILER.md) checks study design, preregistration, and population scope before execution. Its 71 diagnostics include suggested remedies.
- [psh.scientist](PSH-Harness/src/psh/scientist) records hypotheses, protocols and observations. The inquiry engine compares explanations and chooses the next analysis.
- The capability registry covers 117 verified public sources with 446 typed operations, 152 native tools in 12 domains, and TCM concepts including herb processing and formula roles. Studio's [research routes](studio/docs/ROUTES.md) list evidence types, available sources and alternatives. Each call requires its own permissions.
- The governance layer compiles skill manifests into kernel programs, validates data contracts and pins reviewed versions in the registry. Skills, sources and benchmark seasons have independent versions.

</details>

<details>
<summary><strong>Evidence governance and the claim matrix</strong></summary>

The [figure generator](docs/assets/make_figures.py) reads the kernel's `psh.workflow.compiler._SUPPORTS` table. A proposed claim may exceed the evidence. The checks below identify where and why it fails.

[![Study designs and the claims they support. All six predictive designs support only a mechanism hypothesis.](docs/assets/licensing.svg)](docs/assets/licensing.svg)

1. **At compile time.** A skill whose steps cannot license its declared claim kind is rejected (`EVIDENCE103`).
2. **At the claim.** Each cited item must license the claim kind, weakest link first (`CLM005`).
3. **At release.** A claim leaves only if every edge on its path exists in a verified snapshot. The strongest kind that path supports is recorded, together with the reason the claim stops there.

</details>

<details>
<summary><strong>Repository layout</strong></summary>

```text
TCMScience/
├── PSH-Harness/                  trusted kernel: authority · egress · quarantine · release · workflow IR
├── BioScience-Harness/
│   ├── src/bioagent/
│   │   ├── sources/              source cards · parsers · snapshots · ledger · release check
│   │   ├── analysis/             network pharmacology on verified snapshots
│   │   ├── research/             the research loop, the pathway inquiry, planted worlds
│   │   ├── contracts/            evidence · claim · artifact · quality validators
│   │   ├── skills/               manifest loader · compiler · four P0 skills
│   │   ├── updates/ benchmarks/  registry, scout, benchmark harness, governance ablation
│   │   └── tcm/                  typed TCM knowledge + seed corpus
│   ├── skills/tcm/               skill.yaml + SKILL.md
│   ├── benchmarks/ablation/      the committed ablation results CI checks against
│   └── registry/                 lockfiles and release records
├── studio/                       web workbench and local Runner
├── arena/web/                    the read-only evaluation site
├── site/                         this project's page
└── docs/                         ADRs, figures and their generator
```

</details>

### Scientific workflows

<details>
<summary><strong>TCM skills and evidence checks</strong></summary>

- `normalize-tcm-entities` returns all candidates for ambiguous terms.
- `retrieve-tcm-evidence` keeps unassessed bias as `NOT_ASSESSED` and distinguishes missing records from negative findings.
- `assess-tcm-safety` checks 十八反 at the herb-pair level. A missing record leaves safety unknown.
- `analyze-tcm-network-pharmacology` uses a limited seed corpus. It separates predicted and measured targets and can report only a mechanism hypothesis.
- `tcm.network-pharmacology` runs the case study with verified snapshots, statistical controls and full provenance.

</details>

<details>
<summary><strong>Analysis pipelines and clinical decision support</strong></summary>

The [analysis pipelines](docs/analysis-pipelines.md) record parameters, tool versions and input digests. Their skill wrappers require human promotion before release.

- `bioagent rnaseq` accepts FASTQ or a count matrix and reports differential expression with the study design attached.
- `bioagent scrna` performs quality control, clustering, annotation and pseudobulk analysis. Condition comparisons use samples as replicates.
- `bioagent fold` records structure predictions and confidence. Remote prediction requires `--allow-remote`.
- `bioagent dock` checks redocking before ranking poses. The scores are computational estimates.
- `bioagent admet` reports each endpoint's held-out error and applicability domain.

[Clinical decision support](docs/tcm-clinic.md) starts from a structured 四诊 record. `bioagent clinic assess` checks red flags before drafting a syndrome assessment and prescription for a licensed practitioner. `bioagent clinic sign` records the practitioner's decision. Stop conditions prevent acceptance, and blocking issues require a recorded reason.

</details>

<details>
<summary><strong>Tool integrations, permissions and licensing</strong></summary>

The [three end-to-end cases](docs/end-to-end-cases.md) connect counts to pathway claims, literature to claims, and a compound to a hypothesis.

- [MCP transport](docs/mcp-transport.md) pins reviewed descriptions and schemas. The [operation broker](docs/operation-governance.md) checks each external call and records the result. Missing or refused calls block publication (`ART118`).
- [Implementation bindings](docs/provider-bindings-and-licences.md) specify the reviewed code version and the license for each asset. This check is separate from the TCMScience project license.
- [Omics backends](docs/omics-backends.md) include PyDESeq2, Scanpy, harmonypy, GSEApy and scVI. The report records which version ran. A missing backend stops the run.
- [PaperQA2](docs/literature-evidence.md) links claims to passages with an identifiable study design. The [typing evaluation](docs/evidence-typing-accuracy.md) uses 478 open-access abstracts.
- [Tool providers](docs/tool-providers.md) include BioMCP, Open Targets and opt-in ToolUniverse (`BIOAGENT_TOOLUNIVERSE=1`).
- [ToolsAgent](docs/compute-tasks.md#deployed) calls use reviewed functions. [Compute tasks](docs/compute-tasks.md) track submission, polling, collection and cancellation for long jobs. Unfinished work stays pending after a restart.

</details>

<details>
<summary><strong>Data sources, usage terms and downloads</strong></summary>

Every source has a card stating its licence and access path. Web access is on by default, but each new host is reached only after a person approves it, and a skill can narrow its sources but never widen them.

| Source | Provides | Licence |
|---|---|---|
| NPASS 2.0 · CMAUP 2.0 | composition, measured activity | not stated: their sites publish no terms, so commercial use is refused |
| LOTUS (frozen export) | composition | CC BY 4.0 |
| BindingDB | measured binding | CC BY 3.0 (records from ChEMBL: CC BY-SA 3.0) |
| PubChem BioAssay | screening results, inactives included | NCBI data policy |
| STRING v12 | protein associations | CC BY 4.0 |
| UniProt (reviewed human) | Swiss-Prot primary accessions, for mapping PubChem's gene ids | CC BY 4.0 |
| Reactome | pathway membership | CC0 |
| Open Targets 26.09 | target–disease associations | CC0 |

The Runner checks registered bulk downloads and verifies the archive before storing it. The October 2026 transfer test verified 14 of 17 files against a reviewed size or checksum, with three marked `UNVERIFIED`.

</details>

## Case study

**How many pathways are enriched for 葛根芩连汤?**

The `tcm.network-pharmacology` analysis identified 1,792 constituents. Of the 391 human proteins with a potency measurement, 237 met the ≤ 10 µM threshold. Changing the reference set changed how many Reactome pathways passed both the BH correction and a degree-matched null test.

| Set (proteins) | Tested | Significant |
|---|---:|---:|
| All annotated (12,155) | 1,684 | **66** |
| Assayed (391) | 959 | **0** |

All 12 proteins in the carbonic anhydrase pathway had been assayed. Eleven were hits. Restricting the comparison to assayed proteins accounts for that coverage, but leaves little statistical power because 61% of those proteins were hits.

Including inactive PubChem assays revealed a cytochrome P450 signal relevant to potential herb–drug interactions. Clinical efficacy remains untested by this analysis.

These figures come from the [documented case study](BioScience-Harness/docs/THIRD_PARTY_DB_CONNECTOR_SPEC.md). [Continuous integration](docs/validation.md) checks the nine exports against the snapshots. It does not check the numerical results in this table.

<details>
<summary><strong>Data sources, sensitivity analyses and the mapping correction</strong></summary>

The formula (葛根, 黄芩, 黄连, 甘草 as recorded in the *Shanghan Lun*) was analysed end to end with the governed `tcm.network-pharmacology` skill (not the limited seed-corpus skill) on public data: NPASS, CMAUP and LOTUS for composition; curated potency measurements and PubChem BioAssay for activity; Reactome and STRING for biology; Open Targets for the indication. The marker compounds of all four herbs (puerarin, baicalin, berberine, glycyrrhizic acid) were recovered in all three composition sources.

**With inactive results included, the signal is drug-metabolising enzymes.** PubChem BioAssay contributes 143,679 results on 1,029 human proteins (10,696 active, 132,983 inactive). On the 472 proteins tested against ≥ 20 constituents (51,304 tests, 6.5 % active), nine pathways pass (10,000 permutations, q = 0.008–0.026).

Six are drug-metabolism pathways carried by cytochrome P450s (xenobiotics, EET/DHET and 16-20-HETE synthesis, maresin-like SPM biosynthesis, aspirin ADME, CYP2E1 reactions), five of which pass at every threshold (≥ 10, 20 and 50 constituents). They are driven by uniform Tox21 and qHTS panels: **CYP1A2** (136 of 205 constituents active), **CYP2C19** (91/204), **CYP2C9** (78/206), **CYP2D6** (75/204) and **CYP3A4** (70/224). This is a **herb–drug interaction signal**, not evidence for a mechanism of action.

The nuclear-receptor transcription pathway also passes (22 receptors, 16.9 % of tests active): ESR1 activity is mostly agonist-mode (flavonoids and isoflavones, as expected of phytoestrogens), while the AR, PPARG and THRB actives come mostly from antagonist-mode reporter assays, which cytotoxicity and luciferase inhibition confound. Carbonic-anhydrase pathways pass at the lower thresholds but rest on small literature sets chosen for their actives (116 of 121 tests active), and they vanish at ≥ 50.

*Corrected 2026-09-30:* earlier figures here mapped three quarters of PubChem's gene ids to UniProt accessions that no other source uses. That silently removed CYP3A4, among others, from the test ([review](BioScience-Harness/docs/REVIEW_2026-09-30_THIRD_PARTY_DATA.md), §7).

**The disease overlap depends on how the disease is defined.** Measured targets against type 2 diabetes genes (Open Targets 26.09):

| Disease gene set | Overlap | Fold | p |
|---|---:|---:|---:|
| Human genetic association, score ≥ 0.5 (default) | 9 | 0.97 | 0.59 |
| Literature co-mention, score ≥ 0.5 | 57 | 5.26 | 5.2 × 10⁻²⁶ |

The literature-defined enrichment is circular, because compound–target data and text mining study the same well-known proteins. The pipeline therefore defaults to genetic evidence and warns whenever literature is chosen. Full methods, sensitivity analyses and limitations are in the [design spec](BioScience-Harness/docs/THIRD_PARTY_DB_CONNECTOR_SPEC.md).

</details>

## Evaluation

### Is the governance worth it?

The [ablation study](docs/governance-ablation.md) used ten valid outputs and introduced one error at a time to create 121 variants across 26 error classes. Each configuration evaluated the same set.

| Checks | Errors released (95% CI) | Valid outputs blocked |
|---|---:|---:|
| none | 121/121 · 100 % (97–100 %) | 0/10 |
| domain layer only | 57/121 · 47 % (38–56 %) | 0/10 |
| kernel only | 7/121 · 6 % (3–11 %) | 0/10 |
| **full stack** | **0/121 · 0 % (0–3 %)** | **0/10** |

The gate authors designed these cases. The results measure regression performance on those cases. Estimating error rates in routine research requires independent review of real outputs.

<details>
<summary><strong>What changes when individual checks are disabled</strong></summary>

| Gate switched off | Further errors released | Which |
|---|---:|---|
| output gate | 42 | inverted directions, drift in the text from the structured claim, the ×10 dose, invented citations, misquoted passages |
| ingest signature check | 10 | the ten tampered records, a 伤寒论 passage among them |
| claim contract | 6 | one trial counted as two (twice), a near-name herb in the text, a bench result placed at human exposure, "no adverse reactions" and 无毒 over trials that measured neither |
| release check | 1 | a borrowed direction |
| licensing | 0 | nothing the others do not also catch |

Two rounds of fixes reduced the number of errors released from 19 to 10 and then to 0. The checks cover citation accuracy, population and outcome scope, and TCM-specific errors such as applying evidence for processed 附子 to the raw herb. Codes `CLM015–CLM019` include a check that keeps an unmeasured outcome unknown.

</details>

### Deciding what to find out next

The [inquiry engine](docs/inquiry.md) selects the analysis with the most expected information per unit cost. In three simulations with known answers, it distinguished a formula's activity from assay coverage and nonspecific chemical activity. Its performance on real research questions is still unverified.

<details>
<summary><strong>Simulation results and how Studio compares explanations</strong></summary>

| Simulated cause | Mechanism claims | Analyses run |
|---|---:|---:|
| Formula activity | 1 hypothesis | 45/67 |
| Assay coverage | 0 | 14/67 |
| Nonspecific activity | 0 | 45/67 |

With all Reactome proteins as the background, every explanation predicted enrichment. This test carried 0.06 bits of expected information, compared with 0.43 bits for the assayed background.

- The model proposes rival explanations, an explicit catch-all, and what each explanation predicts every analysis will show. The predictions are sealed before anything runs.
- The kernel picks the analysis with the most expected information per unit of cost, and updates belief by the sealed predictions alone. It holds fixed any explanation whose claim kind the analysis's design cannot license: a docking run cannot move belief in efficacy.
- The leader is accepted only after a replicated severe test against every live rival. A rival refuted by one outcome must have that refutation replicated too, against the prediction it seals for the replicate, and every replication that went the other way is reported. The conclusion is capped by the licensing table, not by the posterior. The trail replays to the same belief.

In the Studio chat the agent runs the same engine through the core tool `research_inquiry` ([docs](docs/inquiry.md#in-the-studio-chat)). It can start from one of eight scaffolds of rival explanations for questions TCM research asks often: a pathway signal, formula against constituent, a combination, exposure, efficacy, a safety signal, a herb–drug interaction and target engagement.

It can also bring rivals of its own. The runtime keeps each inquiry per project with its predictions sealed. Where a tool computes a test's result, the runtime classifies the outcome from the data. An outcome the agent reports must cite its evidence and is counted apart. The bar for acceptance can be raised, never lowered. The agent can ask for up to four analyses to run at once, chosen by what they tell together, and every conclusion says whether it holds when the sealed predictions are made less sure.

</details>

### TCMScience Arena

The [public Arena](https://psknlr.github.io/TCMScience/arena/) shows demonstration runs across six tracks and eight scoring dimensions. The [site](arena/web) displays precomputed scores. The benchmark cases and reference answers are withheld. Independent benchmarking is pending.

<details>
<summary><strong>Monthly skill review and promotion</strong></summary>

```mermaid
flowchart TD
    T["Local skill directories"] --> A["Audit and score candidates"]
    A --> R["Upload candidate report"]
    R --> H{"Human review"}
    H -->|Approve| S["Update stable registry"]
    S --> L["Pin content hashes"]
    H -->|Defer or reject| C["Keep as candidate"]
```

The monthly scout checks local files against eight rejection rules and scores candidates out of 100. It records declared external sources without fetching them. Promotion requires a signed `PromotionDecision`. The benchmark season stays frozen.

Architecture decisions: [0001](docs/adr/0001-three-registry-separation.md) registry separation ·
[0002](docs/adr/0002-independent-version-axes.md) independent version axes ·
[0003](docs/adr/0003-skill-yaml-compilation-contract.md) `skill.yaml` as the compilation contract ·
[0004](docs/adr/0004-arena-read-only-static-first.md) a read-only Arena.

</details>

<details>
<summary><strong>Related work and comparison protocol</strong></summary>

[ToolUniverse](https://github.com/mims-harvard/ToolUniverse) covers a broad range of tools and datasets. [Biomni](https://doi.org/10.1126/science.adz4351) combines retrieval, planning and code execution. [DeepEvidence](https://doi.org/10.1038/s42256-026-01266-0) explores evidence graphs, [BioMedAgent](https://doi.org/10.1038/s41551-026-01634-6) evaluates data analysis tasks and [BioDiscoveryAgent](https://proceedings.iclr.cc/paper_files/paper/2025/hash/4252dc94531833029000f85dc5fac792-Abstract-Conference.html) studies closed-loop experimental design.

[BiomniBench](https://doi.org/10.64898/2026.05.12.724604) motivates comparing research workflows while holding the model, tools and tasks fixed. TCMScience's [comparison protocol](docs/comparison.md) specifies matched budgets, blinded review and independent scoring units. Results from a model run are still pending.

</details>

## Validation and limitations

[Validation reports](docs/validation.md) distinguish passed, failed, blocked, skipped, unverified and inapplicable checks. The [October 2026 qualification report](docs/release-qualification-2026-10.md) lists the evidence for each acceptance criterion. [Outstanding checks](docs/validation.md#not-verified-here-and-why) include tests that depend on the execution environment.

**Isolation.** In-process components share an execution environment. The bundled sandbox backend is a placeholder. Use a container or OS sandbox for isolation. The egress proxy covers cooperating clients, and the audit chain can detect tampering. General protection against prompt injection and certified de-identification are outside the verified scope.

<details>
<summary><strong>Validation commands and test environments</strong></summary>

```bash
tcmstudio validate --out reports/
bioagent validate data --out reports/ --live
bioagent validate benchmark --out reports/ --live
bioagent validate summary reports/
```

- Boltz-2, Chai-1, ProteinMPNN and OpenMM have run on a CPU with one small complex or protein each, which shows the adapters read what these versions write; it validates none of the models. Local ESMFold has not run (its 8.4 GB of weights exceeded the memory here), nor has anything on a GPU or in a container.
- PaperQA2's synthesis has run with a small model on this machine (Qwen2.5-1.5B through llama.cpp), not with a provider's model: there is no API key here.
- The MCP transport has reached a remote server over HTTPS (DeepWiki) in process, but not from PSH's isolated child through the kernel's egress proxy.

</details>

## Citation

*Paper in preparation.*

```bibtex
@software{kang2026tcmscience,
  title  = {TCMScience: A Governed Autonomous Research Agent for Traditional Chinese Medicine},
  author = {Kang, Yanlan and Liu, Ruiqi and Xu, Shuai and Zhang, Xukun and Chu, William Cheng-Chung},
  year   = {2026},
  url    = {https://github.com/psknlr/TCMScience},
  note   = {Research software}
}
```

## License

Studio, the project website and public Arena materials are covered by the [TCMScience Noncommercial License 1.0](LICENSE.md) to the extent specified there. **Commercial use of covered material requires prior written permission.**

[PSH-Harness](PSH-Harness/LICENSE) and [BioScience-Harness](BioScience-Harness/LICENSE) use the MIT License. Earlier grants and third-party terms continue to apply.
