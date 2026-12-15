"use client";

import { AiSparkIcon } from "@/components/icons/ai-spark-icon";
import type {
  TableBlueprint,
  TableBuilderAnswer,
  TableBuilderIssue,
  TableBuilderResult,
  TablePlan,
  TableEmployeePreset,
} from "@crm/contracts";
import { DeleteOutlined, TableOutlined } from "@ant-design/icons";
import { Alert, Button, Modal } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PreviewChoices } from "@/components/forms/preview-choices";
import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import type { ObjectDraft } from "@/features/objects/object-types";
import {
  builderApi,
  builderError,
  type BuilderApi,
  type DraftResult,
} from "./builder-api";
import { TABLE_BUILDER_EXAMPLES } from "./builder-examples";
import { EmployeePresets } from "./employee-presets";
import { DraftGroup } from "./draft-group";
import { TableDiff } from "./table-diff";
import { Issues, TableEditor } from "./table-editor";
import styles from "./table-builder.module.css";

type Question = Extract<TableBuilderResult, { kind: "question" }>;

export function TableBuilder({
  tenantCode,
  draft,
  api = builderApi,
}: {
  tenantCode: string;
  draft?: ObjectDraft;
  api?: BuilderApi;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  function refreshObjects() {
    void queryClient.invalidateQueries({
      queryKey: ["workspace", tenantCode, "object-definitions"],
    });
    router.refresh();
  }
  const base = `/workspace/${tenantCode}/settings/objects`;
  const target = draft
    ? { objectId: draft.object.id, expectedVersion: draft.object.version }
    : undefined;
  const [description, setDescription] = useState("");
  const [answers, setAnswers] = useState<TableBuilderAnswer[]>([]);
  const [question, setQuestion] = useState<Question>();
  const [other, setOther] = useState<string>();
  const [blueprint, setBlueprint] = useState<TableBlueprint>();
  const [issues, setIssues] = useState<TableBuilderIssue[]>([]);
  const [presetOverrides, setPresetOverrides] = useState<
    Record<string, TableEmployeePreset>
  >({});
  const employeePresets = Object.fromEntries(
    (blueprint?.tables ?? []).map((t) => [
      t.id,
      Object.hasOwn(presetOverrides, t.id) ? presetOverrides[t.id] : "CLOSED",
    ]),
  );
  const opensAccess = Object.values(employeePresets).some(
    (preset) => preset !== "CLOSED",
  );
  const [batchChoices, setBatchChoices] = useState<
    {
      table: TablePlan;
      omitted: TableBlueprint["omitted"];
    }[]
  >([]);
  const [selected, setSelected] = useState("");
  const table =
    blueprint?.tables.find((t) => t.id === selected) ?? blueprint?.tables[0];
  const [instruction, setInstruction] = useState("");
  const [candidate, setCandidate] = useState<{
    table: TablePlan;
    omitted: TableBlueprint["omitted"];
    assumptions: string[];
    issues: TableBuilderIssue[];
  }>();
  const [result, setResult] = useState<DraftResult>();
  const [error, setError] = useState("");
  const [operation, setOperation] = useState<"generating" | "saving" | null>(
    null,
  );
  const busy = operation !== null;
  const [checking, setChecking] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [regenerate, setRegenerate] = useState(false);
  const request = useRef(0);
  const working = useRef(false);
  const generation = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dirty = !result && Boolean(description.trim() || blueprint);
  useEffect(() => {
    if (!dirty) return;
    function leave(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = "";
    }
    function navigate(e: MouseEvent) {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      )
        return;
      const link =
        e.target instanceof Element
          ? e.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (
        !link ||
        link.target === "_blank" ||
        link.href === window.location.href
      )
        return;
      if (!window.confirm("离开后将丢弃本页未确认的方案。继续离开？")) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", leave);
    document.addEventListener("click", navigate, true);
    return () => {
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("click", navigate, true);
    };
  }, [dirty]);
  useEffect(
    () => () => {
      generation.current?.abort();
      clearTimeout(timer.current);
      request.current++;
    },
    [],
  );
  async function run(
    action: () => Promise<void>,
    controller?: AbortController,
  ) {
    if (working.current) return;
    working.current = true;
    setOperation(controller ? "generating" : "saving");
    setError("");
    try {
      await action();
    } catch (e) {
      if (!controller?.signal.aborted) setError(builderError(e));
    } finally {
      if (!controller?.signal.aborted) {
        generation.current = null;
        working.current = false;
        setOperation(null);
      }
    }
  }
  function runGeneration(action: (signal: AbortSignal) => Promise<void>) {
    if (working.current) return;
    const controller = new AbortController();
    generation.current = controller;
    return run(() => action(controller.signal), controller);
  }
  function cancelGeneration() {
    generation.current?.abort();
    generation.current = null;
    working.current = false;
    setOperation(null);
  }
  function generate(nextAnswers: TableBuilderAnswer[]) {
    void runGeneration(async (signal) => {
      const next = await api.preview(
        tenantCode,
        {
          description,
          answers: nextAnswers,
          target,
        },
        signal,
      );
      if (signal.aborted) return;
      setAnswers(nextAnswers);
      setOther(undefined);
      if (next.kind === "question") {
        setQuestion(next);
        return;
      }
      setBlueprint(next.blueprint);
      setIssues(next.issues);
      setQuestion(undefined);
      setSelected(next.blueprint.tables[0]?.id ?? "");
      setPresetOverrides({});
      setBatchChoices(
        next.blueprint.tables.length > 6
          ? next.blueprint.tables.map((table) => ({ table, omitted: [] }))
          : [],
      );
      setCandidate(undefined);
      setNeedsCheck(false);
      setInstruction("");
    });
  }
  function answer(choiceId: string, otherText?: string) {
    if (question)
      generate([
        ...answers,
        { key: question.key, choiceId, ...(otherText ? { otherText } : {}) },
      ]);
  }
  function edit(value: TableBlueprint) {
    const sequence = ++request.current;
    clearTimeout(timer.current);
    setBlueprint(value);
    setNeedsCheck(true);
    setChecking(true);
    setCandidate(undefined);
    setError("");
    timer.current = setTimeout(async () => {
      try {
        const next = await api.validate(tenantCode, {
          blueprint: value,
          target,
        });
        if (request.current !== sequence) return;
        setBlueprint(next.blueprint);
        setIssues(next.issues);
        setNeedsCheck(false);
      } catch (e) {
        if (request.current === sequence) setError(builderError(e));
      } finally {
        if (request.current === sequence) setChecking(false);
      }
    }, 220);
  }
  function updateTable(next: TablePlan) {
    if (blueprint)
      edit({
        ...blueprint,
        tables: blueprint.tables.map((t) => (t.id === next.id ? next : t)),
      });
  }
  function toggleTable(t: TablePlan, included: boolean) {
    if (!blueprint) return;
    if (!included) {
      const omitted = blueprint.omitted.filter((o) => o.tableId === t.id);
      setBatchChoices((choices) =>
        choices.map((c) => (c.table.id === t.id ? { table: t, omitted } : c)),
      );
      edit({
        ...blueprint,
        tables: blueprint.tables.filter((x) => x.id !== t.id),
        omitted: blueprint.omitted.filter((o) => o.tableId !== t.id),
      });
      return;
    }
    const tables = batchChoices.flatMap((choice) =>
      choice.table.id === t.id
        ? [t]
        : blueprint.tables.filter((x) => x.id === choice.table.id),
    );
    const restored = batchChoices.find((choice) => choice.table.id === t.id)!;
    edit({
      ...blueprint,
      tables,
      omitted: [...blueprint.omitted, ...restored.omitted],
    });
  }
  const blocked =
    busy ||
    needsCheck ||
    issues.some((i) => i.blocking) ||
    !!candidate ||
    !!question ||
    !blueprint?.tables.length;
  const manual = draft ? base + "/" + draft.object.id : base + "/new";
  return (
    // Same 1040px column as the other company-admin pages, so the shell
    // keeps one left edge; the plan fits without the editor width.
    <Page width="settings">
      <div className={styles.builder}>
        <PageHeader
          title={draft ? "用 AI 补充字段" : "AI 建表"}
          breadcrumb={<Link href={base}>业务表</Link>}
          description={
            draft
              ? `为「${draft.object.name}」建议新字段，确认后写入草稿。`
              : !blueprint && !question && !result
                ? "描述业务和员工权限，预览方案后创建草稿，再检查并发布"
                : undefined
          }
          extra={
            !result && (
              <Link href={manual} className={styles.manualLink}>
                {draft ? "返回设计器" : "手动建表"}
              </Link>
            )
          }
        />
        {result ? (
          <DraftGroup
            tenantCode={tenantCode}
            result={result}
            api={api}
            names={new Map(blueprint?.tables.map((t) => [t.code, t.name]))}
            onPublished={refreshObjects}
          />
        ) : (
          <>
            {operation === "generating" && (
              <div className={styles.generating}>
                <AiSparkIcon aria-hidden className={styles.aiMark} />
                <span role="status">正在生成方案，通常需要半分钟左右</span>
                <Button size="small" onClick={cancelGeneration}>
                  取消生成
                </Button>
              </div>
            )}
            <fieldset disabled={busy} className={styles.canvas}>
              <section
                className={styles.composer}
                data-stage={!blueprint && !question ? "input" : undefined}
              >
                <label
                  htmlFor="builder-description"
                  className={
                    !blueprint && !question ? styles.srOnly : undefined
                  }
                >
                  业务描述
                </label>
                <textarea
                  id="builder-description"
                  rows={blueprint ? 2 : 6}
                  value={description}
                  placeholder={
                    draft
                      ? "例如：增加客户的来源渠道、预算和技术顾问"
                      : `例如：${TABLE_BUILDER_EXAMPLES[0].description}`
                  }
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setQuestion(undefined);
                    setAnswers([]);
                    setOther(undefined);
                  }}
                />
                {!blueprint && !question && (
                  <div className={styles.actions}>
                    {!draft && (
                      <div className={styles.examples} aria-label="示例描述">
                        {TABLE_BUILDER_EXAMPLES.map(
                          ({ label, description: text }) => (
                            <button
                              key={label}
                              type="button"
                              title={text}
                              onClick={() => setDescription(text)}
                            >
                              {label}
                            </button>
                          ),
                        )}
                      </div>
                    )}
                    <Button
                      type="primary"
                      loading={busy}
                      disabled={!description.trim()}
                      icon={<AiSparkIcon aria-hidden />}
                      onClick={() => generate(answers)}
                    >
                      生成预览
                    </Button>
                  </div>
                )}
                {question && (
                  <div>
                    <PreviewChoices
                      prompt={question.prompt}
                      options={question.options.map((o) => ({
                        ...o,
                        value: o.id,
                      }))}
                      onSelect={(id) =>
                        id === "other" ? setOther("") : answer(id)
                      }
                    />
                    {other !== undefined && (
                      <div className={styles.row}>
                        <label>
                          其他回答
                          <input
                            value={other}
                            maxLength={200}
                            onChange={(e) => setOther(e.target.value)}
                          />
                        </label>
                        <Button
                          disabled={!other.trim()}
                          onClick={() => answer("other", other.trim())}
                        >
                          继续生成
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </section>
              {error && (
                <Alert
                  type="error"
                  showIcon
                  title={error}
                  action={
                    needsCheck && blueprint && !checking ? (
                      <Button onClick={() => edit(blueprint)}>重新校验</Button>
                    ) : undefined
                  }
                />
              )}
              {blueprint && (
                <>
                  <div className={styles.grid}>
                    <nav aria-label="方案中的业务表" className={styles.side}>
                      <h2>
                        {draft ? "目标业务表" : "方案中的表"}{" "}
                        <span>{blueprint.tables.length}</span>
                      </h2>
                      {(batchChoices.length
                        ? batchChoices.map(
                            ({ table: choice }) =>
                              blueprint.tables.find(
                                (t) => t.id === choice.id,
                              ) ?? choice,
                          )
                        : blueprint.tables
                      ).map((t) => (
                        <div
                          className={styles.tab}
                          key={t.id}
                          data-active={table?.id === t.id}
                        >
                          <button
                            type="button"
                            disabled={
                              !blueprint.tables.some((x) => x.id === t.id)
                            }
                            aria-current={
                              table?.id === t.id ? "true" : undefined
                            }
                            onClick={() => {
                              setSelected(t.id);
                              setCandidate(undefined);
                              setInstruction("");
                            }}
                          >
                            <TableOutlined aria-hidden />
                            <span>
                              <strong>{t.name || "未命名表"}</strong>
                              <TableIssueCount
                                fields={t.fields.length}
                                issues={issues.filter(
                                  (i) => i.tableId === t.id,
                                )}
                              />
                            </span>
                          </button>
                          {batchChoices.length > 0 && (
                            <input
                              type="checkbox"
                              aria-label={`本次创建 ${t.name}`}
                              checked={blueprint.tables.some(
                                (x) => x.id === t.id,
                              )}
                              onChange={(e) => toggleTable(t, e.target.checked)}
                            />
                          )}
                          {!draft && !batchChoices.length && (
                            <Button
                              type="text"
                              aria-label={`移除表 ${t.name}`}
                              icon={<DeleteOutlined />}
                              onClick={() => toggleTable(t, false)}
                            />
                          )}
                        </div>
                      ))}
                    </nav>
                    <div className={styles.detail} key={table?.id}>
                      {table && (
                        <>
                          <TableEditor
                            table={table}
                            target={draft}
                            issues={issues.filter(
                              (i) => i.tableId === table.id,
                            )}
                            onChange={updateTable}
                          />
                          <section className={styles.section}>
                            <h2>调整这张表</h2>
                            <label>
                              调整说明
                              <textarea
                                rows={2}
                                value={instruction}
                                onChange={(e) => setInstruction(e.target.value)}
                              />
                            </label>
                            <Button
                              disabled={
                                !instruction.trim() || needsCheck || !!candidate
                              }
                              onClick={() =>
                                void runGeneration(async (signal) => {
                                  const next = await api.refine(
                                    tenantCode,
                                    {
                                      blueprint,
                                      tableId: table.id,
                                      description: instruction,
                                      target,
                                    },
                                    signal,
                                  );
                                  if (signal.aborted) return;
                                  const proposed = next.blueprint.tables.find(
                                    (t) => t.id === table.id,
                                  );
                                  if (!proposed)
                                    throw new Error("未返回选中表的调整方案");
                                  setCandidate({
                                    table: proposed,
                                    omitted: next.blueprint.omitted,
                                    assumptions: next.blueprint.assumptions,
                                    issues: next.issues.filter(
                                      (i) =>
                                        !i.tableId || i.tableId === table.id,
                                    ),
                                  });
                                })
                              }
                            >
                              按说明调整
                            </Button>
                            {candidate && (
                              <>
                                <TableDiff
                                  before={table}
                                  after={candidate.table}
                                />
                                <Issues items={candidate.issues} />
                                {candidate.omitted
                                  .filter(
                                    (o) =>
                                      !blueprint.omitted.some(
                                        (old) =>
                                          old.request === o.request &&
                                          old.reason === o.reason,
                                      ),
                                  )
                                  .map((o, n) => (
                                    <p key={n}>
                                      未采纳 · {o.request} · {o.reason}{" "}
                                      {o.alternative}
                                    </p>
                                  ))}
                                <div className={styles.actions}>
                                  <Button
                                    onClick={() => setCandidate(undefined)}
                                  >
                                    放弃调整
                                  </Button>
                                  <Button
                                    type="primary"
                                    onClick={() => {
                                      edit({
                                        ...blueprint,
                                        omitted: candidate.omitted,
                                        assumptions: candidate.assumptions,
                                        tables: blueprint.tables.map((t) =>
                                          t.id === candidate.table.id
                                            ? candidate.table
                                            : t,
                                        ),
                                      });
                                      setInstruction("");
                                    }}
                                  >
                                    采用调整
                                  </Button>
                                </div>
                              </>
                            )}
                          </section>
                        </>
                      )}
                    </div>
                  </div>
                  <Issues
                    items={issues.filter(
                      (i) =>
                        (i.blocking ||
                          i.code !== "EMPLOYEE_ACCESS_UNCONFIGURED") &&
                        (!i.tableId ||
                          !blueprint.tables.some((t) => t.id === i.tableId)),
                    )}
                  />
                  {blueprint.assumptions.length > 0 && (
                    <details className={styles.section}>
                      <summary>
                        方案假设（{blueprint.assumptions.length}）
                      </summary>
                      <ul>
                        {blueprint.assumptions.map((a, n) => (
                          <li key={n}>{a}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {!draft && blueprint.tables.length > 0 && (
                    <EmployeePresets
                      tables={blueprint.tables}
                      selections={employeePresets}
                      batchTables={blueprint.tables.filter(
                        (t) =>
                          !Object.hasOwn(presetOverrides, t.id) &&
                          t.employeeIntent.every(
                            (intent) => intent.recommendation === "CREATE_OWN",
                          ),
                      )}
                      onSelect={(ids, preset) =>
                        setPresetOverrides((values) => ({
                          ...values,
                          ...Object.fromEntries(ids.map((id) => [id, preset])),
                        }))
                      }
                    />
                  )}
                  <footer className={styles.footer}>
                    <details>
                      <summary>
                        已内置／未采纳（{blueprint.omitted.length}）
                      </summary>
                      {blueprint.omitted.length ? (
                        <ul>
                          {blueprint.omitted.map((o, n) => {
                            const owner = blueprint.tables.find(
                              (t) => t.id === o.tableId,
                            );
                            const manual = o.manualField;
                            const added =
                              manual &&
                              owner?.fields.some((f) => f.id === manual.id);
                            return (
                              <li key={n}>
                                <details>
                                  <summary>{o.request}</summary>
                                  <p>{o.reason}</p>
                                  {o.alternative && <p>{o.alternative}</p>}
                                  {owner && manual && (
                                    <p>
                                      {owner.name} · {manual.label}{" "}
                                      <Button
                                        size="small"
                                        disabled={
                                          !!added ||
                                          owner.fields.length >= 40 ||
                                          !!candidate
                                        }
                                        onClick={() => {
                                          updateTable({
                                            ...owner,
                                            fields: [...owner.fields, manual],
                                          });
                                          setSelected(owner.id);
                                          setInstruction("");
                                        }}
                                      >
                                        {added
                                          ? "已添加手填字段"
                                          : "作为手填字段添加"}
                                      </Button>
                                    </p>
                                  )}
                                </details>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p>没有未采纳项</p>
                      )}
                    </details>
                    <div className={styles.row}>
                      <span role="status">
                        {checking
                          ? "正在校验…"
                          : needsCheck
                            ? "等待重新校验"
                            : blockingSummary(issues, blueprint?.tables)}
                      </span>
                      {!draft &&
                        !blocked &&
                        Object.values(employeePresets).includes("CLOSED") && (
                          <a
                            className={styles.accessLink}
                            href="#employee-presets"
                          >
                            整组暂不能发布，检查员工权限
                          </a>
                        )}
                      <Button
                        disabled={!description.trim() || checking}
                        onClick={() => setRegenerate(true)}
                      >
                        整组重新生成
                      </Button>
                      <Button
                        type="primary"
                        disabled={blocked}
                        onClick={() => {
                          if (!blocked)
                            void run(async () => {
                              setResult(
                                await api.confirm(tenantCode, {
                                  blueprint,
                                  target,
                                  ...(!draft && { employeePresets }),
                                }),
                              );
                              refreshObjects();
                            });
                        }}
                      >
                        {draft
                          ? `确认追加 ${table?.fields.length ?? 0} 个字段`
                          : opensAccess
                            ? `确认员工权限并创建 ${blueprint.tables.length} 张草稿`
                            : `确认创建 ${blueprint.tables.length} 张草稿`}
                      </Button>
                    </div>
                  </footer>
                </>
              )}
            </fieldset>
            <Modal
              title="重新生成整个方案？"
              open={regenerate}
              onCancel={() => setRegenerate(false)}
              okText="重新生成"
              cancelText="保留方案"
              onOk={() => {
                setRegenerate(false);
                generate(answers);
              }}
            >
              生成成功后将替换当前表和字段，包括手动调整的内容。
            </Modal>
          </>
        )}
      </div>
    </Page>
  );
}

/** "4 个字段 · 1 项需修正": a table that blocks creation says so in the list. */
function TableIssueCount({
  fields,
  issues,
}: {
  fields: number;
  issues: TableBuilderIssue[];
}) {
  const blocking = issues.filter((i) => i.blocking).length;
  return (
    <small>
      {fields} 个字段 ·{" "}
      {blocking ? (
        <span className={styles.blockingCount}>{blocking} 项需修正</span>
      ) : (
        `${issues.length} 项提示`
      )}
    </small>
  );
}

/** Footer status: how many fixes are left, and in which tables. */
function blockingSummary(
  issues: TableBuilderIssue[],
  tables: { id: string; name: string }[] = [],
) {
  const blocking = issues.filter((i) => i.blocking);
  if (!blocking.length) return "";
  const names = [
    ...new Set(
      blocking.map(
        (i) => tables.find((t) => t.id === i.tableId)?.name || "方案",
      ),
    ),
  ];
  return `还有 ${blocking.length} 项需修正：${names.join("、")}`;
}
